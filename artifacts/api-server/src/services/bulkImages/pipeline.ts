/**
 * Bulk Image Matcher — background processing of a batch.
 *
 * Two automatic stages, each a small worker loop inside the API server:
 *   match   uploaded  → matching → suggested | unmatched   (services/bulkImages/match.ts)
 *   clean   confirmed → cleaning → cleaned                 (services/pixian.ts)
 *
 * The database is the queue: an item is claimed by a conditional update on
 * its status, so two server processes (or a double click) can't process the
 * same item twice, and nothing is lost if the server restarts or the admin
 * closes the page. Opening the batch again calls processBatch(), which
 * first returns items stuck in "matching"/"cleaning" for too long to the
 * start of that stage, then carries on.
 *
 * Cost controls (all env-configurable):
 *   BULK_MATCH_CONCURRENCY      parallel matches across the server    (2)
 *   BULK_CLEAN_CONCURRENCY      parallel Pixian calls across the server (2)
 *   BULK_MATCH_DAILY_LIMIT      matches per rolling 24 h, all batches (1500)
 *   BULK_CLEAN_DAILY_LIMIT      Pixian clean-ups per rolling 24 h     (1000)
 *   BULK_PIXIAN_MAX_PER_ITEM    Pixian calls one photo may use        (4)
 *   BULK_AUTO_CROP              crop to the main pin before Pixian    (true)
 *   BULK_MIN_PIN_PX             smallest pin, in source pixels, that is
 *                               cleaned without "Use anyway"          (480; 0 = off)
 * A photo is only cleaned after a match is confirmed, and its cleaned result
 * is kept: changing the match later reuses it instead of calling Pixian again.
 *
 * Photos taken on a pin board show neighbouring pins, and Pixian keeps
 * everything that looks like foreground. So before cleaning, the photo is
 * cropped to the main pin: the box the describe step found (no extra AI
 * call), or a box the admin drew (a "cropped-N.jpg" original, which is
 * then used as-is).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { parseHint, type BulkMatchResult, type MatchHint, type PinBox } from "./match";
import { addBatchTokens, batchSets } from "./batchStats";
import { CALLS_PER_MATCH, reserveAiCalls, type Reservation } from "./aiBudget";
import { logRetry, withRetry, type RetryOptions } from "./retry";

export const BUCKET = "bulk-image-matcher";
const STALE_CLAIM_MS = 10 * 60_000;

export interface PipelineDeps {
  db: SupabaseClient;
  /** Match one photo; `sets` are searched first (the batch's set hints); `hint` is the photo's source hint. */
  match: (photo: Buffer, ctx?: { sets?: string[]; original?: Buffer; hint?: MatchHint }) => Promise<BulkMatchResult>;
  /** Reserve a match's AI calls in the daily budget (default: migration 087's bulk_reserve_ai_calls). */
  reserve?: (calls: number) => Promise<Reservation>;
  clean: (photo: Buffer) => Promise<Buffer>;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Retry timing for temporary Storage/database errors (tests pass a no-wait sleep). */
  retry?: RetryOptions;
}

function envInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = Number(env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

// ── Concurrency limiter (shared by every batch in this process) ──────────────

class Limiter {
  private running = 0;
  private waiting: Array<() => void> = [];
  constructor(private readonly size: () => number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.size()) await new Promise<void>((r) => this.waiting.push(r));
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      this.waiting.shift()?.();
    }
  }
}

/** Reserve AI calls through the injected budget, or migration 087's function. */
export function reserveFor(deps: Pick<PipelineDeps, "db" | "reserve" | "env">, calls: number): Promise<Reservation> {
  return deps.reserve ? deps.reserve(calls) : reserveAiCalls(deps.db, calls, deps.env ?? process.env);
}

/** Run one match inside the shared match concurrency limit (BULK_MATCH_CONCURRENCY). */
export function inMatchSlot<T>(fn: () => Promise<T>): Promise<T> {
  return limiters.match.run(fn);
}

const limiters = {
  match: new Limiter(() => envInt(process.env, "BULK_MATCH_CONCURRENCY", 2)),
  clean: new Limiter(() => envInt(process.env, "BULK_CLEAN_CONCURRENCY", 2)),
};

/** Stage loops running in this process, keyed `${stage}:${batchId}`. */
const active = new Map<string, Promise<void>>();
/** Why a stage stopped early (e.g. daily limit), shown on the dashboard. */
const paused = new Map<string, string>();

export function pausedReasons(batchId: string): { match?: string; clean?: string } {
  return {
    match: paused.get(`match:${batchId}`),
    clean: paused.get(`clean:${batchId}`),
  };
}

export function isRunning(batchId: string): { match: boolean; clean: boolean } {
  return { match: active.has(`match:${batchId}`), clean: active.has(`clean:${batchId}`) };
}

// ── Storage helpers ──────────────────────────────────────────────────────────

export async function download(db: SupabaseClient, path: string, retry: RetryOptions = {}): Promise<Buffer> {
  // Storage's connection pool runs out under load ("Too many connections"): retry, it's free.
  return withRetry(async () => {
    const { data, error } = await db.storage.from(BUCKET).download(path);
    if (error || !data) throw new Error(`Could not read ${path}: ${error?.message ?? "missing"}`);
    return Buffer.from(await data.arrayBuffer());
  }, { onRetry: logRetry("download"), ...retry });
}

/** Smaller copy for the vision model: enough detail to identify, fewer tokens (the board scanner's 1280 px). */
export async function forMatching(original: Buffer): Promise<Buffer> {
  return sharp(original).resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 85 }).toBuffer();
}

/**
 * Crop to a box given as fractions of the (EXIF-rotated) image, widened by
 * `margin` of the box size on each side so a slightly tight box never cuts
 * the pin. Pixian then trims to the pin itself.
 */
export async function cropToBox(photo: Buffer, box: PinBox, margin = 0.08): Promise<Buffer> {
  // Stored originals are already EXIF-rotated and stripped (routes/bulk-images.ts).
  const { width = 0, height = 0 } = await sharp(photo).metadata();
  if (!width || !height) return photo;
  const [l, t, r, b] = box;
  const mx = (r - l) * margin;
  const my = (b - t) * margin;
  const left = Math.max(0, Math.floor((l - mx) * width));
  const top = Math.max(0, Math.floor((t - my) * height));
  const right = Math.min(width, Math.ceil((r + mx) * width));
  const bottom = Math.min(height, Math.ceil((b + my) * height));
  if (right - left < 32 || bottom - top < 32) return photo;
  return sharp(photo).extract({ left, top, width: right - left, height: bottom - top }).jpeg({ quality: 92 }).toBuffer();
}

export const isManualCrop = (path: string) => /\/cropped-\d+\.jpg$/.test(path);

// ── Size gate: photos too small to publish sharply ───────────────────────────

/**
 * How many pixels across the pin is drawn in a published photo: Pixian's
 * fixed 1200 px square with a 12% margin on each side (services/pixian.ts).
 */
export const PUBLISHED_PIN_PX = Math.round(1200 / 1.24);
export const DEFAULT_MIN_PIN_PX = 480;
/** Start of the error a too-small photo fails with (the admin's Problems list groups on it). */
export const SMALL_PHOTO_ERROR = "Photo too small";

/** The smallest pin (long side, source pixels) cleaned without "Use anyway". 0 turns the check off. */
export function minPinPx(env: NodeJS.ProcessEnv): number {
  const raw = env.BULK_MIN_PIN_PX;
  if (raw === undefined || raw.trim() === "") return DEFAULT_MIN_PIN_PX;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_MIN_PIN_PX;
}

/**
 * The pin's long side in the photo's own pixels: the describe step's box
 * when there is one, else the whole photo (an admin's crop is the pin).
 */
export function pinPixels(width: number, height: number, box?: PinBox | null): number {
  if (!box) return Math.max(width, height);
  const [l, t, r, b] = box;
  return Math.round(Math.max((r - l) * width, (b - t) * height));
}

/**
 * Why a photo is too small to publish, or null. Small eBay photos (often
 * 500-1000 px, with the pin a fraction of that) are enlarged to fill the
 * published square and look soft; this stops them before Pixian.
 */
export function smallPhotoMessage(pinPx: number, minPx: number): string | null {
  if (!minPx || !pinPx || pinPx >= minPx) return null;
  const factor = (PUBLISHED_PIN_PX / pinPx).toFixed(1);
  return `${SMALL_PHOTO_ERROR}: the pin is about ${pinPx} px across, so publishing would enlarge it ${factor}× and it would look soft. ` +
    `Find a sharper photo, or choose "Use anyway".`;
}

// ── Stage: match ─────────────────────────────────────────────────────────────

async function countSince(db: SupabaseClient, column: string, sinceMs: number): Promise<number> {
  const { count, error } = await db.from("bulk_image_items")
    .select("id", { count: "exact", head: true })
    .gte(column, new Date(sinceMs).toISOString());
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/**
 * A catalogue photo URL that counts as "already has a photo" for seller
 * imports. Hotlinked eBay images (the old dry-run fallback) don't: they are
 * temporary and carry no permission record, so a seller photo may replace them.
 */
export function isApprovedCatalogueImage(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return !/(^|\.)ebayimg\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

export async function matchItem(
  item: { id: string; original_path: string; match_attempts: number; description?: unknown },
  deps: PipelineDeps,
  sets: string[] = [],
  /** Adds this photo's token use, so the stage can save one total per page. */
  tokens?: { input: number; output: number },
): Promise<"suggested" | "unmatched" | "failed" | "skipped" | { limited: string }> {
  const now = deps.now ?? Date.now;
  const { data: claimed } = await deps.db.from("bulk_image_items")
    .update({
      status: "matching",
      matching_started_at: new Date(now()).toISOString(),
      match_attempts: item.match_attempts + 1,
      error: null,
      failed_stage: null,
    })
    .eq("id", item.id).eq("status", "uploaded")
    .select("id").maybeSingle();
  if (!claimed) return "skipped"; // someone else has it

  // The daily AI budget (migration 087): counts every match, re-matches included.
  const budget = await reserveFor(deps, CALLS_PER_MATCH);
  if (!budget.allowed) {
    await deps.db.from("bulk_image_items")
      .update({ status: "uploaded", match_attempts: item.match_attempts })
      .eq("id", item.id).eq("status", "matching");
    return { limited: budget.reason };
  }

  try {
    const original = await download(deps.db, item.original_path);
    const photo = await forMatching(original);
    // A source hint (seller import) is kept in description.hint, so re-matching uses it again.
    const hint = parseHint((item.description as { hint?: unknown } | null | undefined)?.hint);
    const result = await deps.match(photo, { ...(sets.length ? { sets } : {}), original, ...(hint ? { hint } : {}) });
    // The picture check couldn't run (reference lookup or downloads failed, or
    // the comparison call errored): that's temporary, and an unchecked guess
    // must not reach Review looking like a normal result. Problems → Retry
    // matches it again. ("none_found" is permanent and reviewed as usual.)
    if (result.problemKind === "lookup" || result.problemKind === "download" || result.problemKind === "compare") {
      throw new Error(`Picture check couldn't run, retry later: ${result.problem ?? result.problemKind}`);
    }
    const top = result.candidates[0];
    // Seller imports only: a confident match to a pin that already has a
    // catalogue photo is set aside (skipped, can be reopened), never replaced.
    const setAside = !!hint?.skipIfPinHasImage && result.band === "confident" && isApprovedCatalogueImage(top?.imageUrl);
    const status = setAside
      ? "skipped"
      : result.band === "none" || result.candidates.length === 0 ? "unmatched" : "suggested";
    // The admin's crop box (adminCrop.ts) is kept too: the editor reopens on it.
    const adminCrop = (item.description as { adminCrop?: unknown } | null | undefined)?.adminCrop;
    const { error } = await deps.db.from("bulk_image_items").update({
      status,
      candidates: result.candidates,
      description: hint || adminCrop
        ? { ...result.description, ...(hint ? { hint } : {}), ...(adminCrop ? { adminCrop } : {}) }
        : result.description,
      ...(setAside ? { review_notes: `Set aside: ${top!.pinhuntId} already has a catalogue photo.` } : {}),
      top_confidence: result.topConfidence,
      match_band: result.band,
      match_verified: result.verified,
      matched_at: new Date(now()).toISOString(),
    }).eq("id", item.id).eq("status", "matching");
    if (error) throw new Error(error.message);
    if (tokens) {
      tokens.input += result.inputTokens ?? 0;
      tokens.output += result.outputTokens ?? 0;
    }
    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[bulk-images] match failed for ${item.id}:`, message);
    await deps.db.from("bulk_image_items").update({
      status: "failed",
      failed_stage: "match",
      error: message.slice(0, 500),
      // Counts against the daily limit: the AI calls were probably made.
      matched_at: new Date(now()).toISOString(),
    }).eq("id", item.id).eq("status", "matching");
    return "failed";
  }
}

// ── Stage: clean (Pixian) ────────────────────────────────────────────────────

export async function cleanItem(
  item: {
    id: string; batch_id: string; original_path: string; cleaned_path: string | null; pixian_calls: number;
    description?: { box?: PinBox; allowSmallPhoto?: boolean } | null;
  },
  deps: PipelineDeps,
): Promise<"cleaned" | "failed" | "skipped"> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const { data: claimed } = await deps.db.from("bulk_image_items")
    .update({ status: "cleaning", cleaning_started_at: new Date(now()).toISOString(), error: null, failed_stage: null })
    .eq("id", item.id).eq("status", "confirmed")
    .select("id").maybeSingle();
  if (!claimed) return "skipped";

  const fail = async (message: string, pixianCalls = item.pixian_calls) => {
    await deps.db.from("bulk_image_items").update({
      status: "failed", failed_stage: "clean", error: message.slice(0, 500), pixian_calls: pixianCalls,
    }).eq("id", item.id).eq("status", "cleaning");
    return "failed" as const;
  };

  // Already cleaned (e.g. the match was changed after cleaning): no new call.
  if (item.cleaned_path) {
    await deps.db.from("bulk_image_items")
      .update({ status: "cleaned", cleaned_at: new Date(now()).toISOString() })
      .eq("id", item.id).eq("status", "cleaning");
    return "cleaned";
  }

  const maxCalls = envInt(env, "BULK_PIXIAN_MAX_PER_ITEM", 4);
  if (item.pixian_calls >= maxCalls) {
    return fail(`Pixian retry limit reached (${maxCalls} clean-ups for this photo).`);
  }

  let calls = item.pixian_calls;
  try {
    let original = await download(deps.db, item.original_path, deps.retry);
    const box = item.description?.box;
    // Too small to publish well? Checked before Pixian, so it costs no credit.
    if (!item.description?.allowSmallPhoto) {
      const { width = 0, height = 0 } = await sharp(original).metadata();
      const small = smallPhotoMessage(pinPixels(width, height, isManualCrop(item.original_path) ? null : box), minPinPx(env));
      if (small) return fail(small);
    }
    if (box && !isManualCrop(item.original_path) && (env.BULK_AUTO_CROP ?? "true").toLowerCase() !== "false") {
      original = await cropToBox(original, box);
    }
    calls++; // a timed-out call may still be charged, so count it before it returns
    const cleaned = await deps.clean(original);
    const cleanedPath = `${item.batch_id}/${item.id}/cleaned-${calls}.jpg`;
    // Storage and database writes are retried on temporary errors; the paid Pixian call above never is.
    await withRetry(async () => {
      const { error: upErr } = await deps.db.storage.from(BUCKET)
        .upload(cleanedPath, cleaned, { contentType: "image/jpeg", upsert: true });
      if (upErr) throw new Error(`Could not store cleaned photo: ${upErr.message}`);
    }, { onRetry: logRetry("store cleaned photo"), ...deps.retry });
    const { createHash } = await import("node:crypto");
    const sha = createHash("sha256").update(cleaned).digest("hex");
    let undone = false;
    await withRetry(async () => {
      const { data, error } = await deps.db.from("bulk_image_items").update({
        status: "cleaned",
        cleaned_path: cleanedPath,
        cleaned_sha256: sha,
        pixian_calls: calls,
        cleaned_at: new Date(now()).toISOString(),
      }).eq("id", item.id).eq("status", "cleaning").select("id");
      if (error) throw new Error(error.message);
      undone = !(data ?? []).length;
    }, { onRetry: logRetry("save clean-up"), ...deps.retry });
    if (undone) {
      // The Yes was undone while Pixian ran (services/bulkImages/unconfirm.ts): keep the
      // paid-for file, so confirming the photo again needs no second call. Status stays.
      await withRetry(async () => {
        const { error } = await deps.db.from("bulk_image_items").update({
          cleaned_path: cleanedPath, cleaned_sha256: sha, pixian_calls: calls, cleaned_at: new Date(now()).toISOString(),
        }).eq("id", item.id).is("cleaned_path", null);
        if (error) throw new Error(error.message);
      }, { onRetry: logRetry("keep undone clean-up"), ...deps.retry });
      return "skipped";
    }
    return "cleaned";
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[bulk-images] clean failed for ${item.id}:`, message);
    return fail(message, calls);
  }
}

// ── Stage loops ──────────────────────────────────────────────────────────────

type Stage = "match" | "clean";

const STAGE = {
  match: {
    from: "uploaded",
    select: "id, original_path, match_attempts, description",
    limitEnv: "BULK_MATCH_DAILY_LIMIT",
    limitDefault: 1500,
    countColumn: "matched_at",
    limitMessage: "Daily matching limit reached — remaining photos will be matched later.",
  },
  clean: {
    from: "confirmed",
    select: "id, batch_id, original_path, cleaned_path, pixian_calls, description",
    limitEnv: "BULK_CLEAN_DAILY_LIMIT",
    limitDefault: 1000,
    countColumn: "cleaning_started_at",
    limitMessage: "Daily Pixian clean-up limit reached — confirmed photos will be cleaned later.",
  },
} as const;

async function runStage(stage: Stage, batchId: string, deps: PipelineDeps): Promise<void> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const cfg = STAGE[stage];
  const key = `${stage}:${batchId}`;
  paused.delete(key);
  const limit = envInt(env, cfg.limitEnv, cfg.limitDefault);
  const pageSize = 10;

  for (;;) {
    const used = await countSince(deps.db, cfg.countColumn, now() - 24 * 3600_000);
    const room = limit - used;
    if (room <= 0) {
      paused.set(key, cfg.limitMessage);
      return;
    }
    const { data, error } = await deps.db.from("bulk_image_items")
      .select(cfg.select)
      .eq("batch_id", batchId).eq("status", cfg.from)
      .order("created_at", { ascending: true })
      .limit(Math.min(pageSize, room));
    if (error) throw new Error(error.message);
    const items = (data ?? []) as unknown as Array<Record<string, unknown>>;
    if (items.length === 0) return;

    // The batch's sets, read per page so a set learned meanwhile is used straight away.
    const sets = stage === "match" ? await batchSets(deps.db, batchId).catch(() => []) : [];
    const tokens = { input: 0, output: 0 };
    type Outcome = Awaited<ReturnType<typeof matchItem>> | Awaited<ReturnType<typeof cleanItem>>;
    const results = await Promise.all(items.map((item) => limiters[stage].run<Outcome>(() =>
      stage === "match"
        ? matchItem(item as Parameters<typeof matchItem>[0], deps, sets, tokens)
        : cleanItem(item as Parameters<typeof cleanItem>[0], deps))));
    if (stage === "match") {
      // One save per page; only this stage run writes the key (one run per batch).
      await addBatchTokens(deps.db, batchId, tokens).catch((err) => console.warn("[bulk-images] token total not saved:", err instanceof Error ? err.message : err));
    }
    const limited = results.find((r): r is { limited: string } => typeof r === "object" && r !== null && "limited" in r);
    if (limited) {
      paused.set(key, limited.limited);
      return;
    }
    // Everything on this page was taken by another process: stop rather than spin.
    if (results.every((r) => r === "skipped")) return;
  }
}

function startStage(stage: Stage, batchId: string, deps: PipelineDeps): Promise<void> {
  const key = `${stage}:${batchId}`;
  const existing = active.get(key);
  if (existing) return existing;
  const run = runStage(stage, batchId, deps)
    .catch((err) => {
      console.error(`[bulk-images] ${stage} loop for batch ${batchId} stopped:`, err);
      paused.set(key, `Stopped after an error: ${err instanceof Error ? err.message : String(err)}`);
    })
    .finally(() => active.delete(key));
  active.set(key, run);
  return run;
}

/** Return items abandoned mid-step (server restart) to the start of that step. */
export async function releaseStaleClaims(batchId: string, deps: PipelineDeps): Promise<void> {
  const now = deps.now ?? Date.now;
  const cutoff = new Date(now() - STALE_CLAIM_MS).toISOString();
  if (!active.has(`match:${batchId}`)) {
    await deps.db.from("bulk_image_items").update({ status: "uploaded" })
      .eq("batch_id", batchId).eq("status", "matching").lt("matching_started_at", cutoff);
  }
  if (!active.has(`clean:${batchId}`)) {
    await deps.db.from("bulk_image_items").update({ status: "confirmed" })
      .eq("batch_id", batchId).eq("status", "cleaning").lt("cleaning_started_at", cutoff);
  }
}

/**
 * Make sure both stages are working through this batch. Returns at once;
 * the work continues in the background. Safe to call as often as you like.
 */
export async function processBatch(batchId: string, deps: PipelineDeps, stages: Stage[] = ["match", "clean"]) {
  await releaseStaleClaims(batchId, deps);
  const runs = stages.map((s) => startStage(s, batchId, deps));
  return { done: Promise.all(runs) };
}
