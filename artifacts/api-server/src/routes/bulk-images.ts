/**
 * Admin Bulk Image Matcher (App Creator only, staging first).
 *
 * Upload a batch of individual pin photos → automatic catalogue match
 * suggestions → one-click confirmation → Pixian clean-up → preview →
 * publish as the pin's catalogue image. Screen: app/admin/bulk-images/*.
 * Migration 076. Processing: services/bulkImages/*.
 *
 * Off unless BULK_IMAGE_MATCHER_ENABLED=true (every route 404s otherwise),
 * so the feature can't reach production by accident.
 *
 * Batches
 *   POST /admin/bulk-images/batches                 create (with permission record)
 *   GET  /admin/bulk-images/batches                 list with counts
 *   GET  /admin/bulk-images/batches/:id             dashboard + items
 *   POST /admin/bulk-images/batches/:id/items       upload one photo
 *   POST /admin/bulk-images/batches/:id/sets        { sets: [..] } searched first; re-matches undecided photos
 *   POST /admin/bulk-images/batches/:id/accuracy    re-match confirmed photos, report right first / top 5
 *   POST /admin/bulk-images/batches/:id/process     resume background work
 *   POST /admin/bulk-images/batches/:id/retry-failed
 *   POST /admin/bulk-images/batches/:id/stop-matching   skip photos still waiting to be matched (no more AI calls)
 *   GET  /admin/bulk-images/batches/:id/drafts      draft pins for no-match photos (services/bulkImages/drafts.ts)
 *   POST /admin/bulk-images/batches/:id/drafts      make drafts for no-match photos with a listing
 *   POST /admin/bulk-images/drafts/:pinhuntId/approve | use-existing { pinhuntId } | reject
 *   POST /admin/bulk-images/batches/:id/auto-confirm { apply?, onlyIds? }  99% matches the seller's listing agrees with (services/bulkImages/autoConfirm.ts)
 * Seller photos (read only)
 *   GET  /admin/bulk-images/seller-photos/sellers   sellers with photo counts by status
 *   GET  /admin/bulk-images/seller-photos           ?seller=&status=&check=&main=1&q=&offset=  one page
 * Items
 *   GET  /admin/bulk-images/items/:id               review detail
 *   GET  /admin/bulk-images/items/:id/picks         look-alikes (picture index) + sets to browse
 *   POST /admin/bulk-images/items/:id/confirm       { pinhuntId, method }
 *   POST /admin/bulk-images/items/:id/skip | flag | reopen   { notes? }
 *   POST /admin/bulk-images/items/:id/unconfirm     undo a Yes: back to be checked, until published (services/bulkImages/unconfirm.ts)
 *   POST /admin/bulk-images/batches/:id/unconfirm   { itemIds } the same for several photos of one batch
 *   POST /admin/bulk-images/items/:id/reclean       reject the Pixian result, clean again
 *   POST /admin/bulk-images/items/:id/erase         { strokes } paint over leftovers on the cleaned photo (or { restore: true })
 *   POST /admin/bulk-images/items/:id/crop          { box, on: "source" } crop the first upload to the pin, then clean again
 *   POST /admin/bulk-images/items/:id/retry         retry the failed stage only; { allowSmall: true } = "Use anyway" for a too-small photo
 *   POST /admin/bulk-images/items/:id/rematch       match an undecided photo again from the start
 *   POST /admin/bulk-images/items/:id/publish       { replaceExisting? }
 * Published photos (services/bulkImages/publishedPhotos.ts)
 *   GET  /admin/bulk-images/published?filter=flagged|all&offset=   photos pins still show, with problem flags
 *   GET  /admin/bulk-images/published?filter=all&countOnly=1        just { total }, no page (home tile, Live photos chip)
 *   POST /admin/bulk-images/items/:id/take-down     { reason } pin goes back to its earlier photo or none
 *   (crop accepts a published photo: cleaned again, the pin keeps the old one until it is published)
 * eBay, to check by seller (#1062; services/bulkImages/additionsReview.ts)
 *   GET  /admin/bulk-images/review/sellers          per-seller counts and sample photos (seller null = no seller)
 *   GET  /admin/bulk-images/review/photos           ?state=&seller=|noSeller=1&offset=  one page, with photoUrl
 *   GET  /admin/bulk-images/review/waiting          ?seller=|noSeller=1  confirmed seller photos not published yet (first 100)
 *   POST /admin/bulk-images/review/photos/confirm-many  { itemIds } keep up to 100 seller photos
 * Search
 *   GET  /admin/bulk-images/search?q=&set=&offset=  manual catalogue search; with set, browse it 30 at a time
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import { isAiConfigured } from "@workspace/integrations-openai-ai-server";
import {
  createSupabasePinRepository,
  createSupabaseUserRepository,
  type CataloguePin,
  type PinRepository,
} from "@workspace/pin-repository";
import { pixianConfigured } from "../services/pixian";
import { BUCKET, SMALL_PHOTO_ERROR, cropToBox, download, forMatching, isManualCrop, isRunning, pausedReasons, processBatch, type PipelineDeps } from "../services/bulkImages/pipeline";
import { parseBox } from "../services/bulkImages/match";
import { cropFromSource, parseRotate, parseShape, sameCropBox, savedAdminCrop, sourceBoxFor, sourcePathFor, startingBox, withAdminCrop } from "../services/bulkImages/adminCrop";
import { eraseStrokes, parseStrokes } from "../services/bulkImages/erase";
import { keepPainted, NothingKeptError, parseKeepStrokes } from "../services/bulkImages/keep";
import { addBack, alignToCleaned, AlignError, MIN_ALIGN_SCORE, photoBehind } from "../services/bulkImages/addBack";
import { publishItem, PublishBlockedError } from "../services/bulkImages/publish";
import { unconfirmItems } from "../services/bulkImages/unconfirm";
import { publishProgress, recordPublished, startPublishAll } from "../services/bulkImages/publishQueue";
import { createPipelineDeps } from "../services/bulkImages/deps";
import { countPublishedPhotos, listPublishedPhotos, TakeDownError, takeDownPhoto } from "../services/bulkImages/publishedPhotos";
import {
  confirmPhoto, confirmPhotos, confirmPin, loadPhotoQueue, loadPinQueue, MAX_KEEP_MANY, pagePhotos, pagePins, parseItemIds, photoCounts, pinCounts,
  removePhoto, removePin, REVIEW_STATES, ReviewError, sellerSummaries, undoDecision, type ReviewState,
} from "../services/bulkImages/additionsReview";
import { idQueryFor, mergeById, pinAndPopPageUrl, pinhuntIdsFor } from "../services/pinAndPopIdSearch";

/** Pixian's free test mode returns watermarked results: fine for staging trials, never for production images. */
const pixianTestMode = () => (process.env.PIXIAN_TEST_MODE ?? "").toLowerCase() === "true";

import { lookalikePins } from "../services/pictureIndex/search";
import { pictureIndexConfigured } from "../services/pictureIndex/vertex";
import { batchSets, cleanSetList, learnBatchSet, readStats, rematchUndecided, SetInputError, updateBatchStats } from "../services/bulkImages/batchStats";
import { cleanDraftEdits, draftFromListing, newPinhuntId, type DraftListing } from "../services/bulkImages/drafts";
import { ambiguousTopN, autoConfirmTarget, MAX_ONLY_IDS, parseOnlyIds, pickAutoConfirm, autoConfirmVerdict, type AutoConfirmListing } from "../services/bulkImages/autoConfirm";
import { AUTOMATION_PAUSED_CODE, AUTOMATION_PAUSED_MESSAGE, bulkAutomationPaused } from "../services/bulkImages/automation";
import { ACCURACY_COOLDOWN_MS, ANSWERED_STATUSES, batchAccuracyRunning, MAX_CHECKED, startBatchAccuracyCheck } from "../services/bulkImages/accuracy";
import { cleanQuery, listSellerPhotos, listSellers, parseCheck, parseStatus } from "../services/bulkImages/sellerPhotos";
import { listPublishedToday } from "../services/bulkImages/publishedToday";

const router: IRouter = Router();

// ── Feature flag + App Creator auth ──────────────────────────────────────────

export function bulkImagesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BULK_IMAGE_MATCHER_ENABLED === "true";
}

interface AdminRequest extends Request {
  adminId?: string;
}

let anonClient: SupabaseClient | null = null;
let serviceClient: SupabaseClient | null = null;
function getAnonClient(): SupabaseClient {
  anonClient ??= createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);
  return anonClient;
}
function getServiceClient(): SupabaseClient {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set for the bulk image matcher.");
  }
  serviceClient ??= createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return serviceClient;
}
function getPinRepo(): PinRepository {
  // Service role: candidate searches use the bounded search (migration 102).
  return createSupabasePinRepository(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { boundedSearch: true });
}

async function guard(req: AdminRequest, res: Response, next: NextFunction) {
  if (!bulkImagesEnabled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing Authorization header" });
    return;
  }
  try {
    const { data: { user }, error } = await getAnonClient().auth.getUser(auth.slice(7));
    if (error || !user) { res.status(401).json({ error: "Invalid token" }); return; }
    const { data: profile } = await getServiceClient()
      .from("profiles").select("is_app_creator").eq("id", user.id).single();
    if (!profile?.is_app_creator) { res.status(403).json({ error: "App Creator access required" }); return; }
    req.adminId = user.id;
    next();
  } catch {
    res.status(500).json({ error: "Auth check failed" });
  }
}

/** 409 when bulk confirming/publishing is paused (services/bulkImages/automation.ts). Returns true if it refused. */
function refusePaused(res: Response): boolean {
  if (!bulkAutomationPaused()) return false;
  res.status(409).json({ error: AUTOMATION_PAUSED_MESSAGE, code: AUTOMATION_PAUSED_CODE });
  return true;
}

const fail = (res: Response, err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error("[bulk-images]", msg);
  res.status(500).json({ error: msg });
};

// ── Pipeline wiring ──────────────────────────────────────────────────────────


/** pinhunt id → pins.id (UUID) for a handful of pins. */
async function pinUuids(db: SupabaseClient, pinhuntIds: string[]): Promise<Map<string, string>> {
  if (pinhuntIds.length === 0) return new Map();
  const { data, error } = await db.from("pins").select("id, pinhunt_id").in("pinhunt_id", pinhuntIds);
  if (error) throw new Error(error.message);
  return new Map((data ?? []).map((r: { id: string; pinhunt_id: string }) => [r.pinhunt_id, r.id]));
}

/**
 * Admin-only Pin & Pop references (migration 042) keyed by pinhunt id.
 * Never stored by this feature and never returned by a collector route.
 */
async function pinAndPopRefs(pinhuntIds: string[]) {
  const db = getServiceClient();
  const uuids = await pinUuids(db, pinhuntIds);
  const userRepo = createSupabaseUserRepository(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
  const byUuid = await userRepo.getPinAndPopReferences([...uuids.values()]);
  const out: Record<string, { externalId?: string; pageUrl?: string; imageUrl?: string }> = {};
  for (const [pinhuntId, uuid] of uuids) if (byUuid[uuid]) out[pinhuntId] = byUuid[uuid];
  return out;
}

function pipelineDeps(): PipelineDeps {
  return createPipelineDeps({ db: getServiceClient(), repository: getPinRepo() });
}

/** Start/resume background work, if the upstream services are configured. */
async function kick(batchId: string, stages: Array<"match" | "clean"> = ["match", "clean"]) {
  const allowed = stages.filter((s) => (s === "match" ? isAiConfigured() : pixianConfigured()));
  if (allowed.length === 0) return;
  await processBatch(batchId, pipelineDeps(), allowed);
}

// ── Shapes ───────────────────────────────────────────────────────────────────

const ITEM_LIST_COLUMNS =
  "id, status, failed_stage, error, original_filename, original_path, cleaned_path, top_confidence, match_band, " +
  "match_verified, matched_pinhunt_id, candidates, pixian_calls, published_image_url, width, height, created_at, updated_at, " +
  // The Matching view shows how long each photo has been matching.
  "matching_started_at";

export const COUNT_KEYS = [
  "uploaded", "matching", "suggested", "unmatched", "flagged", "skipped",
  "confirmed", "cleaning", "cleaned", "published", "failed",
] as const;

export function summarise(statuses: Array<{ status: string; failed_stage?: string | null }>) {
  const counts: Record<string, number> = Object.fromEntries(COUNT_KEYS.map((k) => [k, 0]));
  const failedByStage: Record<string, number> = { match: 0, clean: 0, publish: 0 };
  for (const s of statuses) {
    counts[s.status] = (counts[s.status] ?? 0) + 1;
    if (s.status === "failed" && s.failed_stage) failedByStage[s.failed_stage]++;
  }
  return {
    total: statuses.length,
    counts,
    failedByStage,
    // Dashboard groups.
    awaitingMatching: counts.uploaded + counts.matching,
    awaitingReview: counts.suggested + counts.unmatched + counts.flagged,
    confirmed: counts.confirmed + counts.cleaning + counts.cleaned + counts.published,
    cleaned: counts.cleaned + counts.published,
    awaitingPublish: counts.cleaned,
    published: counts.published,
    problems: counts.failed + counts.skipped + counts.unmatched,
  };
}

async function signed(db: SupabaseClient, paths: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(paths.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const { data, error } = await db.storage.from(BUCKET).createSignedUrls(unique, 3600);
  if (error) throw new Error(error.message);
  const out = new Map<string, string>();
  for (const d of data ?? []) if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
  return out;
}

// ── Batches ──────────────────────────────────────────────────────────────────

/** Wait between hand changes to a batch's sets (each re-matches its undecided photos). */
export const SETS_COOLDOWN_MS = 60_000;

const PERMISSION_BASES = ["own_photos", "written_permission", "licence", "other"];

router.post("/admin/bulk-images/batches", guard, async (req: AdminRequest, res) => {
  try {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const title = typeof b.title === "string" ? b.title.trim() : "";
    const supplierName = typeof b.supplierName === "string" ? b.supplierName.trim() : "";
    const permissionBasis = String(b.permissionBasis ?? "");
    if (!title || title.length > 120) { res.status(400).json({ error: "A batch title is required." }); return; }
    if (!supplierName) { res.status(400).json({ error: "Record who supplied the photos." }); return; }
    if (!PERMISSION_BASES.includes(permissionBasis)) {
      res.status(400).json({ error: "Choose the permission basis for these photos." });
      return;
    }
    let sets: string[];
    try { sets = cleanSetList(b.sets); } catch (e) {
      if (e instanceof SetInputError) { res.status(400).json({ error: e.message }); return; }
      throw e;
    }
    const { data, error } = await getServiceClient().from("bulk_image_batches").insert({
      title,
      created_by: req.adminId,
      supplier_name: supplierName.slice(0, 200),
      permission_basis: permissionBasis,
      licence: typeof b.licence === "string" && b.licence.trim() ? b.licence.trim().slice(0, 500) : null,
      permission_public_display: b.permissionPublicDisplay === true,
      permission_notes: typeof b.permissionNotes === "string" && b.permissionNotes.trim() ? b.permissionNotes.trim().slice(0, 2000) : null,
      permission_recorded_by: req.adminId,
      // Optional: the set(s) these photos come from, searched first (migration 086).
      ...(sets.length ? { stats: { setHints: sets } } : {}),
    }).select("*").single();
    if (error) throw new Error(error.message);
    res.status(201).json({ batch: data });
  } catch (err) { fail(res, err); }
});

router.get("/admin/bulk-images/batches", guard, async (_req, res) => {
  try {
    const db = getServiceClient();
    const { data: batches, error } = await db.from("bulk_image_batches")
      .select("*").eq("status", "open").order("created_at", { ascending: false }).limit(50);
    if (error) throw new Error(error.message);
    const ids = (batches ?? []).map((b: { id: string }) => b.id);
    const { data: items, error: itemsErr } = ids.length
      ? await db.from("bulk_image_items").select("batch_id, status, failed_stage").in("batch_id", ids).limit(50_000)
      : { data: [], error: null };
    if (itemsErr) throw new Error(itemsErr.message);
    const byBatch = new Map<string, Array<{ status: string; failed_stage: string | null }>>();
    for (const it of (items ?? []) as Array<{ batch_id: string; status: string; failed_stage: string | null }>) {
      if (!byBatch.has(it.batch_id)) byBatch.set(it.batch_id, []);
      byBatch.get(it.batch_id)!.push(it);
    }
    res.json({
      batches: (batches ?? []).map((b: { id: string }) => ({ ...b, summary: summarise(byBatch.get(b.id) ?? []) })),
    });
  } catch (err) { fail(res, err); }
});

async function loadBatch(id: string) {
  const { data, error } = await getServiceClient().from("bulk_image_batches").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as null | {
    id: string; status: string; permission_public_display: boolean; permission_recorded_at: string;
  };
}

router.get("/admin/bulk-images/batches/:id", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    const { data, error } = await db.from("bulk_image_items")
      .select(ITEM_LIST_COLUMNS).eq("batch_id", batch.id).order("created_at", { ascending: true }).limit(5000);
    if (error) throw new Error(error.message);
    const items = (data ?? []) as unknown as Array<Record<string, unknown> & {
      original_path: string; cleaned_path: string | null; status: string; failed_stage: string | null;
    }>;
    const urls = await signed(db, items.flatMap((i) => [i.original_path, i.cleaned_path ?? ""]));
    // Titles for pins chosen by manual search (not in the stored candidates).
    const missing = [...new Set(items.filter((i) => {
      const id = i.matched_pinhunt_id as string | null;
      return id && !((i.candidates as Array<{ pinhuntId: string }> | null) ?? []).some((c) => c.pinhuntId === id);
    }).map((i) => i.matched_pinhunt_id as string))];
    const titles = new Map<string, string>();
    if (missing.length) {
      const { data: rows } = await db.from("pins").select("pinhunt_id, title").in("pinhunt_id", missing);
      for (const r of (rows ?? []) as Array<{ pinhunt_id: string; title: string }>) titles.set(r.pinhunt_id, r.title);
    }
    // Reference thumbnails for the confident suggestions, for the "Confirm all confident" grid (one lookup).
    const confidentTops = items.filter((i) => i.status === "suggested" && i.match_band === "confident")
      .map((i) => ((i.candidates as Array<{ pinhuntId: string; imageUrl?: string | null }> | null) ?? [])[0]?.pinhuntId).filter(Boolean) as string[];
    const topRefs = confidentTops.length ? await pinAndPopRefs(confidentTops).catch(() => ({} as Awaited<ReturnType<typeof pinAndPopRefs>>)) : {};
    res.json({
      batch,
      summary: summarise(items),
      running: isRunning(batch.id),
      accuracyRunning: batchAccuracyRunning(batch.id),
      paused: pausedReasons(batch.id),
      services: { matching: isAiConfigured(), pixian: pixianConfigured(), pixianTestMode: pixianTestMode(), bulkAutomationPaused: bulkAutomationPaused() },
      publishing: publishProgress(batch.id),
      items: items.map(({ original_path, cleaned_path, candidates, ...rest }) => {
        const list = (Array.isArray(candidates) ? candidates : []) as Array<{ pinhuntId: string; title: string }>;
        const top = list[0];
        const matched = rest.matched_pinhunt_id ? list.find((c) => c.pinhuntId === rest.matched_pinhunt_id) : undefined;
        return {
          ...rest,
          originalUrl: urls.get(original_path) ?? null,
          cleanedUrl: cleaned_path ? urls.get(cleaned_path) ?? null : null,
          topCandidate: top ? {
            pinhuntId: top.pinhuntId, title: top.title,
            imageUrl: (top as { imageUrl?: string | null }).imageUrl ?? (topRefs as Record<string, { imageUrl?: string }>)[top.pinhuntId]?.imageUrl ?? null,
          } : null,
          matchedTitle: matched?.title ?? (rest.matched_pinhunt_id ? titles.get(rest.matched_pinhunt_id as string) ?? null : null),
        };
      }),
    });
  } catch (err) { fail(res, err); }
});

const MAX_IMAGE_BASE64_CHARS = 14_000_000; // ~10MB photo

/**
 * The batch an identical photo file was uploaded to before, if any. Matching
 * and cleaning a photo costs AI and Pixian calls, so the same file dropped
 * into a new batch is skipped. Only byte-identical files are caught: a
 * re-saved, cropped or retaken photo is new.
 */
export async function findEarlierUpload(db: SupabaseClient, sha: string): Promise<{ id: string; title: string | null } | null> {
  const { data, error } = await db.from("bulk_image_items")
    .select("batch_id, bulk_image_batches(title)")
    .eq("original_sha256", sha)
    .order("created_at", { ascending: true })
    .limit(1);
  if (error) throw new Error(error.message);
  const row = (data ?? [])[0] as { batch_id: string; bulk_image_batches?: { title?: string | null } | Array<{ title?: string | null }> | null } | undefined;
  if (!row) return null;
  const b = Array.isArray(row.bulk_image_batches) ? row.bulk_image_batches[0] : row.bulk_image_batches;
  return { id: row.batch_id, title: b?.title ?? null };
}

router.post("/admin/bulk-images/batches/:id/items", guard, async (req: AdminRequest, res) => {
  try {
    const db = getServiceClient();
    const batch = await loadBatch(String(req.params.id));
    if (!batch || batch.status !== "open") { res.status(404).json({ error: "Batch not found" }); return; }
    const { imageBase64, filename, sourceSha256 } = (req.body ?? {}) as {
      imageBase64?: string; filename?: string; sourceSha256?: string;
    };
    if (!imageBase64) { res.status(400).json({ error: "imageBase64 is required" }); return; }
    if (imageBase64.length > MAX_IMAGE_BASE64_CHARS) { res.status(413).json({ error: "Photo is too large (max ~10MB)." }); return; }

    const maxItems = Number(process.env.BULK_MAX_BATCH_ITEMS) > 0 ? Number(process.env.BULK_MAX_BATCH_ITEMS) : 1000;
    const { count } = await db.from("bulk_image_items").select("id", { count: "exact", head: true }).eq("batch_id", batch.id);
    if ((count ?? 0) >= maxItems) {
      res.status(409).json({ error: `A batch holds at most ${maxItems} photos — start a new batch.` });
      return;
    }

    const raw = Buffer.from(imageBase64, "base64");
    // The client hashes the file as picked (before its own resizing), so
    // dropping the same files again after an interruption is recognised.
    const sha = typeof sourceSha256 === "string" && /^[0-9a-f]{64}$/.test(sourceSha256)
      ? sourceSha256
      : createHash("sha256").update(raw).digest("hex");
    const { data: dupe } = await db.from("bulk_image_items")
      .select("id, status").eq("batch_id", batch.id).eq("original_sha256", sha).maybeSingle();
    if (dupe) { res.json({ item: dupe, duplicate: true }); return; }
    // The same file in an earlier batch: not matched (or cleaned) twice.
    const earlier = await findEarlierUpload(db, sha);
    if (earlier) { res.json({ duplicate: true, earlierBatch: earlier }); return; }

    // Normalise: honour EXIF orientation, strip metadata (incl. GPS), cap size, JPEG.
    let normalised: { data: Buffer; info: { width: number; height: number } };
    try {
      normalised = await sharp(raw).rotate()
        .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
    } catch {
      res.status(400).json({ error: "That file isn't a readable image (JPEG, PNG or WebP)." });
      return;
    }

    const id = randomUUID();
    const originalPath = `${batch.id}/${id}/original.jpg`;
    const { error: upErr } = await db.storage.from(BUCKET)
      .upload(originalPath, normalised.data, { contentType: "image/jpeg", upsert: false });
    if (upErr) throw new Error(`Could not store photo: ${upErr.message}`);

    const { data: item, error } = await db.from("bulk_image_items").insert({
      id,
      batch_id: batch.id,
      created_by: req.adminId,
      original_filename: typeof filename === "string" ? filename.slice(0, 255) : null,
      original_path: originalPath,
      original_sha256: sha,
      width: normalised.info.width,
      height: normalised.info.height,
    }).select("id, status").single();
    if (error) {
      await db.storage.from(BUCKET).remove([originalPath]);
      // Two uploads of the same photo at once: the unique index catches the second.
      if (/duplicate key|unique/i.test(error.message)) { res.json({ duplicate: true }); return; }
      throw new Error(error.message);
    }
    void kick(batch.id, ["match"]).catch((e) => console.error("[bulk-images] kick failed:", e));
    res.status(201).json({ item });
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/batches/:id/sets", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    let sets: string[];
    try { sets = cleanSetList((req.body ?? {}).sets); } catch (e) {
      if (e instanceof SetInputError) { res.status(400).json({ error: e.message }); return; }
      throw e;
    }
    const stats = readStats((batch as { stats?: unknown }).stats);
    const before = stats.setHints ?? [];
    const changed = sets.join("\n").toLowerCase() !== before.join("\n").toLowerCase();
    // A change re-matches the batch's undecided photos (AI calls): at most once a minute.
    if (changed && stats.setsChangedAt && Date.now() - Date.parse(stats.setsChangedAt) < SETS_COOLDOWN_MS) {
      res.status(429).json({ error: "The sets were changed less than a minute ago. Wait a moment before changing them again." });
      return;
    }
    if (!changed) { res.json({ sets: before, rematching: 0 }); return; }
    await updateBatchStats(db, batch.id, () => ({ setHints: sets, setsChangedAt: new Date().toISOString() }));
    // Photos not decided yet are matched again with the new sets first.
    const rematching = changed && (req.body ?? {}).rematch !== false ? await rematchUndecided(db, batch.id) : 0;
    if (rematching > 0) void kick(batch.id, ["match"]).catch(() => {});
    res.json({ sets, rematching });
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/batches/:id/accuracy", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    if (!isAiConfigured()) { res.status(503).json({ error: "Pin recognition (OpenAI) isn't configured on this server." }); return; }
    const { count, error } = await db.from("bulk_image_items").select("id", { count: "exact", head: true })
      .eq("batch_id", batch.id).in("status", [...ANSWERED_STATUSES]);
    if (error) throw new Error(error.message);
    if (!count) { res.status(400).json({ error: "Confirm some photos first: the check compares matching with your answers." }); return; }
    const last = readStats((batch as { stats?: unknown }).stats).accuracy?.at ?? null;
    const started = startBatchAccuracyCheck(batch.id, { db, match: pipelineDeps().match }, last);
    if (started === "running_here") { res.status(202).json({ started: false, running: true }); return; }
    if (started === "running_elsewhere") {
      res.status(409).json({ error: "Another batch's accuracy check is running. Try again when it has finished." });
      return;
    }
    if (started === "cooldown") {
      res.status(429).json({ error: `This batch was checked less than ${ACCURACY_COOLDOWN_MS / 60_000} minutes ago. Try again a little later.` });
      return;
    }
    res.status(202).json({ started: true, checking: Math.min(count, MAX_CHECKED) });
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/batches/:id/process", guard, async (req, res) => {
  try {
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    await kick(batch.id);
    res.json({ running: isRunning(batch.id), services: { matching: isAiConfigured(), pixian: pixianConfigured() } });
  } catch (err) { fail(res, err); }
});

/**
 * Stop matching a batch: photos still waiting to be matched are skipped, so
 * no more AI calls are spent on them. A photo being matched right now
 * finishes. A stopped photo can be brought back one at a time (reopen, then
 * "Match again").
 */
router.post("/admin/bulk-images/batches/:id/stop-matching", guard, async (req, res) => {
  try {
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    const { data, error } = await getServiceClient().from("bulk_image_items")
      .update({ status: "skipped", review_notes: "Matching stopped before this photo was matched." })
      .eq("batch_id", batch.id).eq("status", "uploaded")
      .select("id");
    if (error) throw new Error(error.message);
    res.json({ stopped: (data ?? []).length });
  } catch (err) { fail(res, err); }
});

/** Where a failed item goes back to, so only that stage runs again. */
export const RETRY_TO: Record<string, string> = { match: "uploaded", clean: "confirmed", publish: "cleaned" };

router.post("/admin/bulk-images/batches/:id/retry-failed", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    let retried = 0;
    for (const [stage, to] of Object.entries(RETRY_TO)) {
      const { data, error } = await db.from("bulk_image_items")
        .update({ status: to, failed_stage: null, error: null })
        .eq("batch_id", batch.id).eq("status", "failed").eq("failed_stage", stage).select("id");
      if (error) throw new Error(error.message);
      retried += data?.length ?? 0;
    }
    await kick(batch.id);
    res.json({ retried });
  } catch (err) { fail(res, err); }
});

// ── Items ────────────────────────────────────────────────────────────────────

async function loadItem(id: string) {
  const { data, error } = await getServiceClient().from("bulk_image_items").select("*").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data as null | (Record<string, unknown> & {
    id: string; batch_id: string; status: string; failed_stage: string | null;
    original_path: string; cleaned_path: string | null; cleaned_sha256: string | null;
    matched_pinhunt_id: string | null; candidates: Array<{ pinhuntId: string }>;
  });
}

router.get("/admin/bulk-images/items/:id", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    const sourcePath = sourcePathFor(item);
    const urls = await signed(db, [item.original_path, item.cleaned_path ?? "", sourcePath]);
    const listing = await sellerListing(db, item.id).catch(() => null);
    const hint = (item.description as { hint?: { candidates?: string[] } } | null)?.hint;
    const scores = new Map(((listing?.catalogue_candidates ?? []) as Array<{ pinhuntId?: string; score?: number }>)
      .filter((c) => c.pinhuntId).map((c) => [c.pinhuntId!, c.score ?? null]));
    const listingIds = (hint?.candidates?.length ? hint.candidates : [...scores.keys()]).slice(0, 8);
    const ids = [...new Set([...(item.candidates ?? []).map((c) => c.pinhuntId), item.matched_pinhunt_id, ...listingIds].filter(Boolean))] as string[];
    const refs = await pinAndPopRefs(ids).catch(() => ({} as Awaited<ReturnType<typeof pinAndPopRefs>>));
    // Year, LE size and origin for every pin on the card (not stored with the match).
    const pinRows = new Map((await getPinRepo().getPinsByIds(ids).catch(() => [] as CataloguePin[])).map((p) => [p.id, pickRow(p)]));
    const enrich = <T extends { pinhuntId: string }>(c: T) => {
      const p = pinRows.get(c.pinhuntId);
      return p ? { ...c, releaseYear: p.releaseYear, limitedEditionSize: p.limitedEditionSize, origin: p.origin } : c;
    };
    let matchedPin: CataloguePin | null = null;
    if (item.matched_pinhunt_id) matchedPin = await getPinRepo().getPinByPinhuntId(item.matched_pinhunt_id).catch(() => null);
    const { original_path, cleaned_path, ...rest } = item;
    res.json({
      item: {
        ...rest,
        candidates: ((rest.candidates as Array<{ pinhuntId: string }> | undefined) ?? []).map(enrich),
        originalUrl: urls.get(original_path) ?? null,
        cleanedUrl: cleaned_path ? urls.get(cleaned_path) ?? null : null,
      },
      // The crop editor: the first upload, with the box to start from (null: the whole photo);
      // saved: that box is the admin's crop already, so saving it unchanged does nothing.
      crop: {
        sourceUrl: urls.get(sourcePath) ?? null,
        box: startingBox(item),
        saved: !!savedAdminCrop(item.description) && isManualCrop(item.original_path),
        // The saved turn, in degrees clockwise (0: not turned); the box is on the turned photo.
        rotate: savedAdminCrop(item.description)?.rotate ?? 0,
        shape: savedAdminCrop(item.description)?.shape ?? "box",
      },
      // The eraser: this cleaned photo has been erased on, and can go back to how it was cleaned.
      erased: typeof (item.description as { eraseBase?: unknown } | null)?.eraseBase === "string",
      // The photo shows several pins (a set or group shot): never one pin's photo. Skip it (splitting is coming).
      multiPin: ((item.description as { pinCount?: number } | null)?.pinCount ?? 1) > 1
        || /\b(?:pin\s+set|boxed\s+set|set\s+of\s+\d+|\d+\s*(?:x\s*)?pins|mystery\s+set|complete\s+set|lot|bundle)\b/i
          .test(String((item.description as { hint?: { title?: string } } | null)?.hint?.title ?? "")),
      // Authorised seller imports: what the listing said, and the catalogue pins it pointed to.
      listing: listing && {
        source: listing.source, externalId: listing.external_id, url: listing.listing_url, title: listing.title,
        itemSpecifics: listing.item_specifics ?? {}, photoPosition: listing.photoPosition,
        read: {
          pinName: listing.pin_name ?? null, characters: listing.characters ?? [], franchise: listing.franchise ?? null,
          year: listing.release_year ?? null, editionType: listing.edition_type ?? null, editionSize: listing.edition_size ?? null,
          location: listing.release_location ?? null, series: listing.series ?? null, set: listing.set_name ?? null,
        },
        check: listing.catalogue_check ?? null,
        candidates: listingIds.map((id) => pinRows.get(id)).filter(Boolean).map((p) => ({ ...p!, score: scores.get(p!.pinhuntId) ?? null })),
      },
      // Admin-only reference imagery (never shown to collectors).
      pinAndPop: refs,
      matchedPin: matchedPin && {
        pinhuntId: matchedPin.id, title: matchedPin.title, collection: matchedPin.collection,
        imageUrl: matchedPin.imageUrl ?? null,
      },
    });
  } catch (err) { fail(res, err); }
});

const REVIEWABLE = ["suggested", "unmatched", "flagged", "skipped", "cleaned", "confirmed", "failed"];

/**
 * The 409 body for a photo that can't be decided now. A photo waiting to be
 * matched (again) gets code "rematching": a Yes elsewhere in its batch taught
 * the batch a set and sent it back to be matched, so a list loaded earlier
 * still shows it. The review screens drop it quietly; it comes back once matched.
 */
export function notReviewable(status: string, what: string): { error: string; code?: string } {
  if (status === "uploaded" || status === "matching") {
    return { error: "This photo is being matched again after an earlier Yes. It comes back with fresh suggestions in a minute or two.", code: "rematching" };
  }
  return { error: `This photo is ${status} ${what}.` };
}

// ── Draft pins for no-match photos ──────────────────────────────────────────

const DRAFT_LISTING_COLUMNS = "title, listing_url, pin_name, characters, franchise, release_year, edition_type, edition_size, release_location, series, set_name, catalogue_check";
const MAX_DRAFTS_PER_CALL = 200;

/** The seller listing behind each photo id (photos without one are left out). */
async function listingsFor(db: SupabaseClient, itemIds: string[]): Promise<Map<string, DraftListing>> {
  const out = new Map<string, DraftListing>();
  for (let i = 0; i < itemIds.length; i += 100) {
    const { data: photos } = await db.from("seller_photos").select("bulk_item_id, item_id").in("bulk_item_id", itemIds.slice(i, i + 100));
    const byListing = new Map<string, string[]>();
    for (const p of (photos ?? []) as Array<{ bulk_item_id: string; item_id: string }>) {
      byListing.set(p.item_id, [...(byListing.get(p.item_id) ?? []), p.bulk_item_id]);
    }
    if (!byListing.size) continue;
    const { data: rows } = await db.from("seller_items").select(`id, ${DRAFT_LISTING_COLUMNS}`).in("id", [...byListing.keys()]);
    for (const r of (rows ?? []) as Array<DraftListing & { id: string }>) for (const itemId of byListing.get(r.id) ?? []) out.set(itemId, r);
  }
  return out;
}

/** Draft pins (pending_review) made from these photos: photo id → PinHunt id. */
async function draftsFor(db: SupabaseClient, itemIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < itemIds.length; i += 100) {
    const { data, error } = await db.from("pins").select("pinhunt_id, external_identifiers")
      .eq("status", "pending_review").in("external_identifiers->>bulkImageItemId", itemIds.slice(i, i + 100));
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as Array<{ pinhunt_id: string; external_identifiers: { bulkImageItemId?: string } | null }>) {
      if (r.external_identifiers?.bulkImageItemId) out.set(r.external_identifiers.bulkImageItemId, r.pinhunt_id);
    }
  }
  return out;
}

async function unmatchedItems(db: SupabaseClient, batchId: string) {
  const { data, error } = await db.from("bulk_image_items").select("id, original_path, original_filename, description")
    .eq("batch_id", batchId).eq("status", "unmatched").order("created_at", { ascending: true }).limit(5000);
  if (error) throw new Error(error.message);
  // A photo of several pins (a set or group shot) never becomes one new pin.
  return ((data ?? []) as Array<{ id: string; original_path: string; original_filename: string | null; description: { pinCount?: number } | null }>)
    .filter((r) => (r.description?.pinCount ?? 1) <= 1);
}

/** A draft pin made by the matcher, or null (not pending, or not from a photo). */
async function loadDraft(pinhuntId: string) {
  const pin = await getPinRepo().getPinByPinhuntId(pinhuntId);
  const itemId = pin?.externalIdentifiers?.bulkImageItemId;
  if (!pin || pin.status !== "pending_review" || !itemId) return null;
  return { pin, itemId };
}

/** Confirm a no-match photo to a pin (the confirm route's write, for drafts). */
async function confirmPhotoTo(db: SupabaseClient, itemId: string, pinhuntId: string, adminId: string | undefined) {
  const item = await loadItem(itemId);
  if (!item) throw Object.assign(new Error("The photo for this draft is gone."), { status: 404 });
  if (!REVIEWABLE.includes(item.status)) throw Object.assign(new Error(`This photo is ${item.status} and can't be confirmed right now.`), { status: 409 });
  const nextStatus = item.cleaned_path ? "cleaned" : "confirmed";
  const { error } = await db.from("bulk_image_items").update({
    status: nextStatus, failed_stage: null, error: null, matched_pinhunt_id: pinhuntId, match_method: "manual_search",
    confirmed_by: adminId, confirmed_at: new Date().toISOString(),
  }).eq("id", item.id).eq("status", item.status);
  if (error) throw new Error(error.message);
  if (nextStatus === "confirmed") void kick(item.batch_id, ["clean"]).catch(() => {});
}

const failWith = (res: Response, err: unknown) => {
  const status = (err as { status?: number })?.status;
  if (status) { res.status(status).json({ error: (err as Error).message }); return; }
  fail(res, err);
};

/** Drafts sent with their similar catalogue pins; the rest get them on the next request. */
const DRAFTS_WITH_SIMILAR = 3;

router.get("/admin/bulk-images/batches/:id/drafts", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    const items = await unmatchedItems(db, batch.id);
    const ids = items.map((i) => i.id);
    const [drafts, listings] = await Promise.all([draftsFor(db, ids), listingsFor(db, ids)]);
    const canDraft = items.filter((i) => !drafts.has(i.id) && draftFromListing(i.id, "PHUK-00000000", listings.get(i.id) ?? null)).length;
    const withDraft = items.filter((i) => drafts.has(i.id));
    const pins = new Map((await getPinRepo().getPinsByIds([...drafts.values()])).map((p) => [p.id, p]));
    const urls = await signed(db, withDraft.map((i) => i.original_path));
    // Similar catalogue pins (a name search each) only for the next few drafts:
    // the screen shows one at a time and asks again as it moves on.
    const similarFor = async (pin: CataloguePin) => {
      const similar = (await getPinRepo().searchPins(pin.title).catch(() => [] as CataloguePin[]))
        .filter((p) => p.id !== pin.id && p.status !== "pending_review").slice(0, 6).map(pickRow);
      const refs = await pinAndPopRefs(similar.map((p) => p.pinhuntId)).catch(() => ({} as Awaited<ReturnType<typeof pinAndPopRefs>>));
      return similar.map((p) => ({ ...p, imageUrl: p.imageUrl ?? (refs as Record<string, { imageUrl?: string }>)[p.pinhuntId]?.imageUrl ?? null }));
    };
    const rows = withDraft.map((it) => ({ it, pin: pins.get(drafts.get(it.id)!) })).filter((r): r is { it: typeof r.it; pin: CataloguePin } => !!r.pin);
    const similar = await Promise.all(rows.slice(0, DRAFTS_WITH_SIMILAR).map((r) => similarFor(r.pin)));
    const out = rows.map(({ it, pin }, i) => {
      const l = listings.get(it.id) ?? null;
      return {
        itemId: it.id, photoUrl: urls.get(it.original_path) ?? null, filename: it.original_filename,
        listing: l && { title: l.title, url: l.listing_url },
        pin: { ...pickRow(pin), characters: pin.characters },
        similar: i < DRAFTS_WITH_SIMILAR ? similar[i] : null,
      };
    });
    res.json({ drafts: out, canDraft, unmatched: items.length });
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/batches/:id/drafts", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    const items = await unmatchedItems(db, batch.id);
    const ids = items.map((i) => i.id);
    const [drafts, listings] = await Promise.all([draftsFor(db, ids), listingsFor(db, ids)]);
    let made = 0;
    let failed = 0;
    for (const it of items) {
      if (made >= MAX_DRAFTS_PER_CALL) break;
      if (drafts.has(it.id)) continue;
      // A fresh id that no catalogue pin has.
      let pinhuntId = newPinhuntId();
      for (let tries = 0; tries < 5 && await getPinRepo().getPinByPinhuntId(pinhuntId); tries++) pinhuntId = newPinhuntId();
      const input = draftFromListing(it.id, pinhuntId, listings.get(it.id) ?? null);
      if (!input) continue;
      try {
        await getPinRepo().createPin(input);
        made++;
      } catch (e) {
        failed++;
        console.warn("[bulk-images] draft not made:", e instanceof Error ? e.message : e);
      }
    }
    res.json({ made, failed });
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/drafts/:pinhuntId/approve", guard, async (req: AdminRequest, res) => {
  try {
    const draft = await loadDraft(String(req.params.pinhuntId));
    if (!draft) { res.status(404).json({ error: "That draft isn't waiting for review." }); return; }
    const edits = cleanDraftEdits(req.body);
    const { releaseYear, limitedEditionSize, ...rest } = edits;
    await getPinRepo().updatePin(draft.pin.id, {
      ...rest,
      ...(releaseYear != null ? { releaseYear } : {}),
      ...(limitedEditionSize != null ? { limitedEditionSize } : {}),
      status: "active",
      verificationStatus: "verified",
    });
    await confirmPhotoTo(getServiceClient(), draft.itemId, draft.pin.id, req.adminId);
    res.json({ pinhuntId: draft.pin.id, status: "approved" });
  } catch (err) { failWith(res, err); }
});

router.post("/admin/bulk-images/drafts/:pinhuntId/use-existing", guard, async (req: AdminRequest, res) => {
  try {
    const draft = await loadDraft(String(req.params.pinhuntId));
    if (!draft) { res.status(404).json({ error: "That draft isn't waiting for review." }); return; }
    const target = String((req.body ?? {}).pinhuntId ?? "");
    const pin = target && target !== draft.pin.id ? await getPinRepo().getPinByPinhuntId(target) : null;
    if (!pin) { res.status(404).json({ error: "We couldn't find that pin." }); return; }
    await confirmPhotoTo(getServiceClient(), draft.itemId, pin.id, req.adminId);
    await getPinRepo().deletePin(draft.pin.id);
    res.json({ pinhuntId: pin.id, status: "confirmed" });
  } catch (err) { failWith(res, err); }
});

router.post("/admin/bulk-images/drafts/:pinhuntId/reject", guard, async (_req, res) => {
  try {
    const draft = await loadDraft(String(_req.params.pinhuntId));
    if (!draft) { res.status(404).json({ error: "That draft isn't waiting for review." }); return; }
    await getPinRepo().deletePin(draft.pin.id);
    const { error } = await getServiceClient().from("bulk_image_items").update({ status: "skipped" })
      .eq("id", draft.itemId).eq("status", "unmatched");
    if (error) throw new Error(error.message);
    res.json({ status: "rejected" });
  } catch (err) { failWith(res, err); }
});

/**
 * Auto-confirm: the batch's suggested photos whose 99% photo match the
 * seller's listing agrees with (autoConfirm.ts). Without `apply` it only
 * counts; with it, it confirms them as the admin who pressed it, noting why.
 */
router.post("/admin/bulk-images/batches/:id/auto-confirm", guard, async (req: AdminRequest, res) => {
  try {
    // Counting what would be confirmed still works while paused; applying doesn't.
    const apply = (req.body ?? {}).apply === true;
    const onlyIds = parseOnlyIds((req.body ?? {}).onlyIds);
    if (onlyIds === "invalid") { res.status(400).json({ error: `onlyIds must be a list of up to ${MAX_ONLY_IDS} photo ids` }); return; }
    if (apply && refusePaused(res)) return;
    const db = getServiceClient();
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    const { data, error } = await db.from("bulk_image_items")
      .select("id, status, match_band, match_verified, top_confidence, candidates, description, cleaned_path")
      .eq("batch_id", batch.id).eq("status", "suggested").limit(5000);
    if (error) throw new Error(error.message);
    type Row = { id: string; status: string; match_band: string | null; match_verified: boolean | null; top_confidence: number | null; candidates: Array<{ pinhuntId: string }> | null; description: { pinCount?: number; hint?: { candidates?: string[] } } | null; cleaned_path: string | null };
    const rows = ((data ?? []) as unknown as Row[]).map((r) => ({ ...r, pinCount: r.description?.pinCount ?? null, hintCandidates: r.description?.hint?.candidates ?? null }));
    const strong = rows.filter((r) => autoConfirmTarget(r));
    // The listing behind each photo, and the pins they'd be confirmed to.
    const listings = new Map<string, AutoConfirmListing>();
    if (strong.length) {
      for (let i = 0; i < strong.length; i += 100) {
        const ids = strong.slice(i, i + 100).map((r) => r.id);
        const { data: photos } = await db.from("seller_photos").select("bulk_item_id, item_id").in("bulk_item_id", ids);
        const byItem = new Map(((photos ?? []) as Array<{ bulk_item_id: string; item_id: string }>).map((p) => [p.item_id, p.bulk_item_id]));
        if (!byItem.size) continue;
        const { data: items } = await db.from("seller_items")
          .select("id, release_year, edition_size, catalogue_check, catalogue_candidates").in("id", [...byItem.keys()]);
        for (const it of (items ?? []) as Array<AutoConfirmListing & { id: string }>) listings.set(byItem.get(it.id)!, it);
      }
    }
    const pins = new Map((await getPinRepo().getPinsByIds([...new Set(strong.map((r) => autoConfirmTarget(r)!))]).catch(() => [] as CataloguePin[])).map((p) => [p.id, p]));
    const reasons: Record<string, number> = {};
    const ready: Array<{ row: Row; pinhuntId: string; via: "listing_top" | "ambiguous_top_n" }> = [];
    for (const r of rows) {
      const top = autoConfirmTarget(r);
      const v = autoConfirmVerdict(r, listings.get(r.id) ?? null, top ? pins.get(top) ?? null : null);
      if (v.ok) ready.push({ row: r, pinhuntId: v.pinhuntId, via: v.via });
      else reasons[v.reason] = (reasons[v.reason] ?? 0) + 1;
    }
    let confirmed = 0;
    if (apply) {
      // onlyIds: the photos the admin was shown; ones matched since wait for the next check.
      for (const { row, pinhuntId, via } of pickAutoConfirm(ready, onlyIds)) {
        const nextStatus = row.cleaned_path ? "cleaned" : "confirmed";
        const { data: done, error: upErr } = await db.from("bulk_image_items").update({
          status: nextStatus, failed_stage: null, error: null,
          matched_pinhunt_id: pinhuntId, match_method: "suggested_top",
          confirmed_by: req.adminId, confirmed_at: new Date().toISOString(),
          // [ambiguous_top_n] marks photos let through only by the vague-title rule, so they can be found and re-checked.
          review_notes: via === "ambiguous_top_n"
            ? `Auto-confirmed [ambiguous_top_n]: photo match 99% or more, checked against a reference picture, and the pin is in the vague seller listing's top ${ambiguousTopN()}.`
            : "Auto-confirmed: photo match 99% or more, checked against a reference picture, and the seller's listing points to the same pin.",
        }).eq("id", row.id).eq("status", "suggested").select("id");
        if (upErr) throw new Error(upErr.message);
        confirmed += (done ?? []).length;
      }
      if (confirmed) void kick(batch.id, ["clean"]).catch(() => {});
    }
    res.json({ eligible: ready.length, eligibleIds: ready.map((r) => r.row.id), confirmed, reasons, suggested: rows.length, viaVagueTitle: ready.filter((r) => r.via === "ambiguous_top_n").length });
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/items/:id/confirm", guard, async (req: AdminRequest, res) => {
  try {
    const db = getServiceClient();
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    if (!REVIEWABLE.includes(item.status)) {
      res.status(409).json(notReviewable(item.status, "and can't be confirmed right now"));
      return;
    }
    const { pinhuntId, method } = (req.body ?? {}) as { pinhuntId?: string; method?: string };
    if (!pinhuntId || typeof pinhuntId !== "string") { res.status(400).json({ error: "pinhuntId is required" }); return; }
    const pin = await getPinRepo().getPinByPinhuntId(pinhuntId);
    if (!pin) { res.status(404).json({ error: "We couldn't find that pin." }); return; }
    const out = await confirmOne(db, item, pinhuntId, pin.collection, method, req.adminId!);
    if (out.nextStatus === "confirmed") void kick(item.batch_id, ["clean"]).catch(() => {});
    if (out.rematching > 0) void kick(item.batch_id, ["match"]).catch(() => {});
    res.json({ status: out.nextStatus, matchMethod: out.matchMethod, set: out.set, rematching: out.rematching });
  } catch (err) { fail(res, err); }
});

/** Confirm one reviewable photo as a pin (one photo, or "Confirm all confident"). */
async function confirmOne(
  db: SupabaseClient,
  item: { id: string; batch_id: string; status: string; cleaned_path: string | null; candidates: Array<{ pinhuntId: string }> },
  pinhuntId: string,
  collection: string,
  method: string | undefined,
  adminId: string,
) {
  const inCandidates = (item.candidates ?? []).findIndex((c) => c.pinhuntId === pinhuntId);
  const matchMethod = method === "manual_search" || inCandidates === -1
    ? "manual_search"
    : inCandidates === 0 ? "suggested_top" : "suggested_alternative";
  // A cleaned result is kept: re-confirming goes straight back to "cleaned".
  const nextStatus = item.cleaned_path ? "cleaned" : "confirmed";
  const { error } = await db.from("bulk_image_items").update({
    status: nextStatus,
    failed_stage: null,
    error: null,
    matched_pinhunt_id: pinhuntId,
    match_method: matchMethod,
    confirmed_by: adminId,
    confirmed_at: new Date().toISOString(),
  }).eq("id", item.id).eq("status", item.status);
  if (error) throw new Error(error.message);
  // Learn the batch's set from its confirmations: once two come from the
  // same set, the photos not decided yet are matched again with it first.
  const learnt = await learnBatchSet(db, item.batch_id, collection, item.id).catch((err) => {
    console.warn("[bulk-images] couldn't learn the batch's set:", err instanceof Error ? err.message : err);
    return { learned: null, rematching: 0 };
  });
  return { nextStatus, matchMethod, set: learnt.learned, rematching: learnt.rematching };
}

/**
 * Confirm the batch's confident suggestions in one go (the ones the admin
 * ticked in the grid). Only photos still "suggested" with a picture-checked
 * "confident" band are confirmed, each as its top suggestion; anything else
 * in the list is left for one-by-one review.
 */
router.post("/admin/bulk-images/batches/:id/confirm-confident", guard, async (req: AdminRequest, res) => {
  try {
    if (refusePaused(res)) return;
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    const ids = (Array.isArray(req.body?.itemIds) ? req.body.itemIds : []).filter((x: unknown): x is string => typeof x === "string").slice(0, 500);
    if (!ids.length) { res.status(400).json({ error: "itemIds is required" }); return; }
    const db = getServiceClient();
    const { data, error } = await db.from("bulk_image_items")
      .select("id, batch_id, status, cleaned_path, candidates, match_band, match_verified, description")
      .eq("batch_id", batch.id).in("id", ids);
    if (error) throw new Error(error.message);
    const repo = getPinRepo();
    let confirmed = 0;
    let left = 0;
    let toClean = false;
    let rematch = false;
    for (const it of (data ?? []) as Array<{ id: string; batch_id: string; status: string; cleaned_path: string | null; candidates: Array<{ pinhuntId: string }>; match_band: string | null; match_verified: boolean; description: { pinCount?: number } | null }>) {
      const top = it.candidates?.[0]?.pinhuntId;
      // Group shots are never confirmed in bulk: one photo of several pins isn't one pin's photo.
      if (it.status !== "suggested" || it.match_band !== "confident" || !it.match_verified || !top || (it.description?.pinCount ?? 1) > 1) { left++; continue; }
      const pin = await repo.getPinByPinhuntId(top);
      if (!pin) { left++; continue; }
      const out = await confirmOne(db, it, top, pin.collection, undefined, req.adminId!).catch(() => null);
      if (!out) { left++; continue; }
      confirmed++;
      if (out.nextStatus === "confirmed") toClean = true;
      if (out.rematching > 0) rematch = true;
    }
    if (toClean) void kick(batch.id, ["clean"]).catch(() => {});
    if (rematch) void kick(batch.id, ["match"]).catch(() => {});
    res.json({ confirmed, left });
  } catch (err) { fail(res, err); }
});

async function setReviewState(req: AdminRequest, res: Response, to: "skipped" | "flagged" | "reopen") {
  try {
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    if (!REVIEWABLE.includes(item.status)) {
      res.status(409).json(notReviewable(item.status, "right now"));
      return;
    }
    const notes = typeof req.body?.notes === "string" ? req.body.notes.trim().slice(0, 1000) : undefined;
    const status = to === "reopen" ? ((item.candidates ?? []).length > 0 ? "suggested" : "unmatched") : to;
    const { error } = await getServiceClient().from("bulk_image_items").update({
      status,
      failed_stage: null,
      error: null,
      ...(notes !== undefined ? { review_notes: notes } : {}),
    }).eq("id", item.id).eq("status", item.status);
    if (error) throw new Error(error.message);
    res.json({ status });
  } catch (err) { fail(res, err); }
}
router.post("/admin/bulk-images/items/:id/skip", guard, (req, res) => setReviewState(req, res, "skipped"));
router.post("/admin/bulk-images/items/:id/flag", guard, (req, res) => setReviewState(req, res, "flagged"));
router.post("/admin/bulk-images/items/:id/reopen", guard, (req, res) => setReviewState(req, res, "reopen"));

/** Undo a Yes (the batch screen's Undo bar): see services/bulkImages/unconfirm.ts. */
router.post("/admin/bulk-images/items/:id/unconfirm", guard, async (req, res) => {
  try {
    const id = parseOnlyIds([String(req.params.id)]);
    if (id === "invalid" || !id?.length) { res.status(404).json({ error: "Item not found" }); return; }
    const out = await unconfirmItems(getServiceClient(), id);
    const refused = out.refused[0];
    if (refused) {
      res.status(refused.status ? 409 : 404).json({
        error: refused.status ? `This photo is ${refused.status} and can't be undone. Take it down instead.` : "Item not found",
        ...out,
      });
      return;
    }
    res.json(out);
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/batches/:id/unconfirm", guard, async (req, res) => {
  try {
    const ids = parseOnlyIds((req.body ?? {}).itemIds);
    if (ids === "invalid" || !ids?.length) { res.status(400).json({ error: `itemIds must be a list of 1 to ${MAX_ONLY_IDS} photo ids` }); return; }
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    // 200 even when some couldn't be undone: the answer says which, and why.
    res.json(await unconfirmItems(getServiceClient(), ids, batch.id));
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/items/:id/reclean", guard, async (req, res) => {
  try {
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    if (item.status !== "cleaned") { res.status(409).json({ error: "Only a cleaned photo can be cleaned again." }); return; }
    // Keep the old cleaned file for audit; the next clean writes a new path.
    const { error } = await getServiceClient().from("bulk_image_items")
      .update({ status: "confirmed", cleaned_path: null, cleaned_sha256: null })
      .eq("id", item.id).eq("status", "cleaned");
    if (error) throw new Error(error.message);
    void kick(item.batch_id, ["clean"]).catch(() => {});
    res.json({ status: "confirmed" });
  } catch (err) { fail(res, err); }
});

/**
 * Crop the photo to the pin and clean it again. For photos with neighbouring
 * pins in frame that Pixian can't separate. The box is drawn on the first
 * upload (services/bulkImages/adminCrop.ts), which is kept; the crop becomes
 * the photo that is cleaned and published, and the box is saved so the editor
 * reopens on it and it can be widened or moved later. With { clean: false }
 * ("Crop & watermark") the crop itself becomes the cleaned photo: no Pixian
 * call, ready to publish (publish.ts burns in the watermark).
 */
const CROPPABLE = ["suggested", "unmatched", "flagged", "skipped", "confirmed", "cleaned", "failed", "published"];

router.post("/admin/bulk-images/items/:id/crop", guard, async (req: AdminRequest, res) => {
  try {
    const db = getServiceClient();
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    if (!CROPPABLE.includes(item.status) || (item.status === "failed" && item.failed_stage !== "clean")) {
      res.status(409).json({ error: `This photo is ${item.status} and can't be cropped now.` });
      return;
    }
    const box = parseBox(req.body?.box);
    if (!box) { res.status(400).json({ error: "Draw a box around the pin first." }); return; }
    // Straighten: degrees clockwise to turn the first upload before cutting the box (needs on: "source").
    const rotate = parseRotate(req.body?.rotate);
    if (rotate === undefined) { res.status(400).json({ error: "The turn must be a number of degrees." }); return; }
    if (rotate && req.body?.on !== "source") { res.status(400).json({ error: "Update the app to straighten photos." }); return; }
    // Oval: white outside the oval that fits the box, before clean-up (needs on: "source").
    const shape = parseShape(req.body?.shape);
    if (!shape) { res.status(400).json({ error: "The crop shape must be box or oval." }); return; }
    if (shape === "oval" && req.body?.on !== "source") { res.status(400).json({ error: "Update the app to crop to an oval." }); return; }
    // "Crop & watermark": the crop is the finished photo, with no clean-up (a pin in a
    // clear case, on a card worth keeping). Published as any cleaned photo is (with the watermark).
    const noClean = req.body?.clean === false;
    if (noClean && (!item.matched_pinhunt_id || !["confirmed", "cleaned", "failed", "published"].includes(item.status))) {
      res.status(409).json({ error: "Match this photo to a pin first, then crop it without clean-up." });
      return;
    }
    const maxCalls = Number(process.env.BULK_PIXIAN_MAX_PER_ITEM) > 0 ? Number(process.env.BULK_PIXIAN_MAX_PER_ITEM) : 4;
    const pixianCalls = Number(item.pixian_calls ?? 0);
    if (!noClean && pixianCalls >= maxCalls) {
      res.status(409).json({ error: `This photo has used its ${maxCalls} clean-ups. Crop it on your computer and upload it again.` });
      return;
    }

    // The box is on the first upload (never overwritten), so a crop that was
    // too tight can be widened again. Kept in description.adminCrop, so the
    // editor reopens on it and re-matching keeps it (pipeline.ts matchItem).
    const mapped = sourceBoxFor(item, box, req.body?.on);
    // An older app's box is mapped through the saved crop, so it can come out
    // smaller on the first upload than the limit the box itself passed: check it again.
    const sourceBox = mapped ? parseBox(mapped) : null;
    if (mapped && !sourceBox) {
      res.status(400).json({ error: "That box is too small on the whole photo. Update the app, or draw a bigger box." });
      return;
    }
    const saved = savedAdminCrop(item.description);
    if (saved?.rotate && req.body?.on !== "source") { res.status(400).json({ error: "This photo was straightened: update the app to crop it again." }); return; }
    if (sourceBox && saved && isManualCrop(item.original_path) && sameCropBox(sourceBox, saved.box) && (saved.rotate ?? 0) === rotate
      && (saved.shape ?? "box") === shape && !noClean) {
      res.status(409).json({ error: "That's the crop already. Move a corner to change it." });
      return;
    }
    const cropped = sourceBox
      ? await cropFromSource(await download(db, sourcePathFor(item)), sourceBox, rotate, shape)
      // An older crop with no saved box: cut from the current photo, as before.
      : await cropToBox(await download(db, item.original_path), box, 0);
    const croppedPath = `${item.batch_id}/${item.id}/cropped-${Date.now()}.jpg`;
    const { error: upErr } = await db.storage.from(BUCKET)
      .upload(croppedPath, cropped, { contentType: "image/jpeg", upsert: false });
    if (upErr) throw new Error(`Could not store the crop: ${upErr.message}`);

    // Matched photos go straight back to clean-up; unmatched ones keep their review state.
    // A published photo goes back to clean-up too; its pin keeps the old photo until the new one is published.
    const needsClean = !noClean && ["confirmed", "cleaned", "failed", "published"].includes(item.status) && !!item.matched_pinhunt_id;
    // Only if nothing changed the photo meanwhile (e.g. another crop saved at the
    // same moment), since the photo the row pointed at is deleted below.
    const { data: updated, error } = await db.from("bulk_image_items").update({
      original_path: croppedPath,
      cleaned_path: noClean ? croppedPath : null,
      cleaned_sha256: noClean ? createHash("sha256").update(cropped).digest("hex") : null,
      ...(sourceBox ? { description: withoutEraseBase(withAdminCrop(item.description, sourceBox, req.adminId ?? null, new Date().toISOString(), rotate, shape)) } : {}),
      ...(needsClean ? { status: "confirmed", failed_stage: null, error: null } : {}),
      ...(noClean ? { status: "cleaned", failed_stage: null, error: null } : {}),
    }).eq("id", item.id).eq("status", item.status).eq("original_path", item.original_path).select("id");
    if (error) throw new Error(error.message);
    if (!updated?.length) {
      await db.storage.from(BUCKET).remove([croppedPath]).catch(() => {});
      res.status(409).json({ error: "This photo changed while you were cropping it. Reload and try again." });
      return;
    }
    // The previous crop is no longer used: remove it so repeated edits don't pile up
    // files. Never the first upload (isManualCrop: cropped-<ms>.jpg only); best effort.
    if (isManualCrop(item.original_path)) {
      const { error: rmErr } = await db.storage.from(BUCKET).remove([item.original_path]).catch((e: unknown) => ({ error: e as Error }));
      if (rmErr) console.warn(`[bulk-images] could not remove item ${item.id}'s previous crop: ${rmErr.message}`);
    }
    if (needsClean) void kick(item.batch_id, ["clean"]).catch(() => {});
    const status = noClean ? "cleaned" : needsClean ? "confirmed" : item.status;
    // An undecided photo can be matched again from the new crop (POST /rematch); the editor offers it.
    res.json({ status, canRematch: REMATCHABLE.includes(status) });
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/items/:id/retry", guard, async (req: AdminRequest, res) => {
  try {
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    if (item.status !== "failed" || !item.failed_stage) { res.status(409).json({ error: "Only a failed photo can be retried." }); return; }
    const to = RETRY_TO[item.failed_stage];
    // "Use anyway": the admin accepts a photo the size check stopped (pipeline.ts
    // smallPhotoMessage). Only that failure: any other clean failure is retried
    // as usual and the size check stays on for it.
    const allowSmall = req.body?.allowSmall === true && item.failed_stage === "clean"
      && typeof item.error === "string" && item.error.startsWith(SMALL_PHOTO_ERROR);
    // The write below is conditional on updated_at: without one it can't be done safely.
    const seenAt = typeof item.updated_at === "string" && item.updated_at ? item.updated_at : null;
    if (allowSmall && !seenAt) {
      res.status(409).json({ error: "This photo's record has no change time, so \"Use anyway\" can't be saved safely. Reload and try again." });
      return;
    }
    const description = allowSmall
      ? { ...((item.description as Record<string, unknown> | null) ?? {}), allowSmallPhoto: true, allowSmallBy: req.adminId ?? null, allowSmallAt: new Date().toISOString() }
      : undefined;
    let update = getServiceClient().from("bulk_image_items")
      .update({ status: to, failed_stage: null, error: null, ...(description ? { description } : {}) }).eq("id", item.id).eq("status", "failed");
    // The description is merged from what was read: write it only if the row hasn't changed since.
    if (description) update = update.eq("updated_at", seenAt!);
    const { data: updated, error } = await update.select("id");
    if (error) throw new Error(error.message);
    if (!updated?.length) { res.status(409).json({ error: "This photo changed while you were looking at it. Reload and try again." }); return; }
    if (to !== "cleaned") void kick(item.batch_id, [to === "uploaded" ? "match" : "clean"]).catch(() => {});
    res.json({ status: to });
  } catch (err) { fail(res, err); }
});

/** Photos "Match again" can send back to be matched: not yet decided. */
export const REMATCHABLE = ["suggested", "unmatched", "flagged", "skipped"];

/**
 * Match one photo again from the start, e.g. after the batch's sets changed,
 * matching improved, or the first answer was clearly wrong. Only for photos
 * not yet confirmed. Counts against the daily AI budget like any match.
 */
router.post("/admin/bulk-images/items/:id/rematch", guard, async (req, res) => {
  try {
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    if (!REMATCHABLE.includes(item.status)) {
      res.status(409).json({ error: item.status === "matching" || item.status === "uploaded"
        ? "This photo is already being matched."
        : "Only a photo that isn't confirmed yet can be matched again." });
      return;
    }
    const { data, error } = await getServiceClient().from("bulk_image_items")
      .update({ status: "uploaded", match_attempts: 0, failed_stage: null, error: null })
      .eq("id", item.id).eq("status", item.status)
      .select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) { res.status(409).json({ error: "This photo changed meanwhile. Reload and try again." }); return; }
    void kick(item.batch_id, ["match"]).catch(() => {});
    res.json({ status: "uploaded" });
  } catch (err) { fail(res, err); }
});

/**
 * Counts only, for polling while work runs: no items, no signed URLs. The
 * page reloads the full batch only when these change.
 */
router.get("/admin/bulk-images/batches/:id/summary", guard, async (req, res) => {
  try {
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    const { data, error } = await getServiceClient().from("bulk_image_items")
      .select("status, failed_stage").eq("batch_id", batch.id).limit(5000);
    if (error) throw new Error(error.message);
    res.json({
      summary: summarise((data ?? []) as Array<{ status: string; failed_stage: string | null }>),
      running: isRunning(batch.id),
      accuracyRunning: batchAccuracyRunning(batch.id),
      paused: pausedReasons(batch.id),
      publishing: publishProgress(batch.id),
      services: { matching: isAiConfigured(), pixian: pixianConfigured(), pixianTestMode: pixianTestMode(), bulkAutomationPaused: bulkAutomationPaused() },
    });
  } catch (err) { fail(res, err); }
});

/**
 * Publish every cleaned photo of the batch on the server, one at a time
 * (BULK_PUBLISH_CONCURRENCY, at most 2), retrying temporary errors. Pins that
 * already have a photo are left for a one-by-one decision. While Pixian runs
 * in test mode the results are watermarked, so the request must confirm it.
 */
router.post("/admin/bulk-images/batches/:id/publish-all", guard, async (req: AdminRequest, res) => {
  try {
    if (refusePaused(res)) return;
    const batch = await loadBatch(String(req.params.id));
    if (!batch) { res.status(404).json({ error: "Batch not found" }); return; }
    if (!batch.permission_public_display) {
      res.status(409).json({ error: "This batch has no recorded permission for public display, so its photos can't be published.", code: "no_permission" });
      return;
    }
    if (pixianTestMode() && req.body?.confirmTestMode !== true) {
      res.status(409).json({
        error: "Pixian is in test mode: these clean-ups carry Pixian's watermark. Publish them only on staging, never production.",
        code: "test_mode",
      });
      return;
    }
    const progress = startPublishAll(batch, req.adminId!, { db: getServiceClient(), pinRepo: getPinRepo() });
    res.status(202).json({ publishing: progress });
  } catch (err) { fail(res, err); }
});

// Eraser: paint white over what the clean-up left (a card edge, a stand) on the cleaned
// photo. Stored as a new cleaned file; the item goes back to "cleaned", so a live photo
// stays on its pin until it is published again. { restore: true } goes back to the photo
// as it was cleaned, before any erasing. No Pixian call.
const ERASABLE = ["cleaned", "published"];
router.post("/admin/bulk-images/items/:id/erase", guard, async (req: AdminRequest, res) => {
  try {
    const db = getServiceClient();
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    if (!ERASABLE.includes(item.status) || !item.cleaned_path) {
      res.status(409).json({ error: item.status === "confirmed" || item.status === "cleaning"
        ? "This photo is still being cleaned. Try again in a minute."
        : `This photo is ${item.status} and has no cleaned photo to erase on.` });
      return;
    }
    const desc = (item.description && typeof item.description === "object" ? item.description : {}) as Record<string, unknown>;
    const base = typeof desc.eraseBase === "string" ? desc.eraseBase : null;
    let nextPath: string;
    let nextSha: string;
    if (req.body?.restore === true) {
      if (!base || base === item.cleaned_path) { res.status(409).json({ error: "Nothing has been erased on this photo." }); return; }
      const restored = await download(db, base);
      nextPath = base;
      nextSha = createHash("sha256").update(restored).digest("hex");
    } else {
      const strokes = parseStrokes(req.body?.strokes);
      if (!strokes) { res.status(400).json({ error: "Paint over what to erase first." }); return; }
      const erased = await eraseStrokes(await download(db, item.cleaned_path), strokes);
      nextPath = `${item.batch_id}/${item.id}/erased-${Date.now()}.jpg`;
      const { error: upErr } = await db.storage.from(BUCKET).upload(nextPath, erased, { contentType: "image/jpeg", upsert: false });
      if (upErr) throw new Error(`Could not store the erased photo: ${upErr.message}`);
      nextSha = createHash("sha256").update(erased).digest("hex");
    }
    const { data: updated, error } = await db.from("bulk_image_items").update({
      cleaned_path: nextPath,
      cleaned_sha256: nextSha,
      status: "cleaned",
      // The photo as cleaned, so erasing can be undone; dropped on restore.
      description: req.body?.restore === true ? withoutEraseBase(desc) : { ...desc, eraseBase: base ?? item.cleaned_path },
    }).eq("id", item.id).eq("status", item.status).eq("cleaned_path", item.cleaned_path).select("id");
    if (error) throw new Error(error.message);
    if (!updated?.length) {
      if (nextPath !== base) await db.storage.from(BUCKET).remove([nextPath]).catch(() => {});
      res.status(409).json({ error: "This photo changed while you were erasing. Reload and try again." });
      return;
    }
    // The previous hand-edited file is no longer used (never the photo as cleaned). Best effort.
    if (HAND_EDITED.test(item.cleaned_path) && item.cleaned_path !== base && item.cleaned_path !== nextPath) {
      await db.storage.from(BUCKET).remove([item.cleaned_path]).catch(() => {});
    }
    const urls = await signed(db, [nextPath]);
    res.json({ status: "cleaned", cleanedUrl: urls.get(nextPath) ?? null, erased: req.body?.restore !== true });
  } catch (err) { fail(res, err); }
});

/** Files made by the eraser or the keep brush (never Pixian's clean-up or the first upload). */
const HAND_EDITED = /\/(erased|kept|addback)-\d+\.jpg$/;

// Keep brush: for pins Pixian over-cleans (black hair on a black backing card). The admin
// paints over the pin on the photo before clean-up (original_path: the crop, or the first
// upload); everything else is made white and it is framed like a clean-up
// (services/bulkImages/keep.ts). Stored as a new cleaned file, as the eraser does, so
// "Undo all erasing" ({ restore: true } on /erase) goes back to Pixian's clean-up, and a
// live photo stays on its pin until it is published again. No Pixian call, so it also
// rescues a photo whose clean-up failed.
const KEEPABLE = ["cleaned", "published"];
router.post("/admin/bulk-images/items/:id/keep", guard, async (req: AdminRequest, res) => {
  try {
    const db = getServiceClient();
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    const failedClean = item.status === "failed" && item.failed_stage === "clean";
    if (!KEEPABLE.includes(item.status) && !failedClean) {
      res.status(409).json({ error: item.status === "confirmed" || item.status === "cleaning"
        ? "This photo is still being cleaned. Try again in a minute."
        : `This photo is ${item.status}: match it to a pin first.` });
      return;
    }
    if (!item.matched_pinhunt_id) { res.status(409).json({ error: "Match this photo to a pin first." }); return; }
    const strokes = parseKeepStrokes(req.body?.strokes);
    if (!strokes) { res.status(400).json({ error: "Paint over the pin first." }); return; }
    let kept: Buffer;
    try {
      kept = await keepPainted(await download(db, item.original_path), strokes);
    } catch (e) {
      if (e instanceof NothingKeptError) { res.status(400).json({ error: e.message }); return; }
      throw e;
    }
    const nextPath = `${item.batch_id}/${item.id}/kept-${Date.now()}.jpg`;
    const { error: upErr } = await db.storage.from(BUCKET).upload(nextPath, kept, { contentType: "image/jpeg", upsert: false });
    if (upErr) throw new Error(`Could not store the photo: ${upErr.message}`);
    const desc = (item.description && typeof item.description === "object" ? item.description : {}) as Record<string, unknown>;
    // Pixian's clean-up, so "Undo all erasing" can go back to it (none after a failed clean-up).
    const base = typeof desc.eraseBase === "string" ? desc.eraseBase
      : item.cleaned_path && !HAND_EDITED.test(item.cleaned_path) ? item.cleaned_path : null;
    let update = db.from("bulk_image_items").update({
      cleaned_path: nextPath,
      cleaned_sha256: createHash("sha256").update(kept).digest("hex"),
      status: "cleaned",
      failed_stage: null,
      error: null,
      description: base ? { ...desc, eraseBase: base } : withoutEraseBase(desc),
    }).eq("id", item.id).eq("status", item.status).eq("original_path", item.original_path);
    update = item.cleaned_path ? update.eq("cleaned_path", item.cleaned_path) : update.is("cleaned_path", null);
    const { data: updated, error } = await update.select("id");
    if (error) throw new Error(error.message);
    if (!updated?.length) {
      await db.storage.from(BUCKET).remove([nextPath]).catch(() => {});
      res.status(409).json({ error: "This photo changed while you were painting. Reload and try again." });
      return;
    }
    if (item.cleaned_path && HAND_EDITED.test(item.cleaned_path) && item.cleaned_path !== base) {
      await db.storage.from(BUCKET).remove([item.cleaned_path]).catch(() => {});
    }
    const urls = await signed(db, [nextPath]);
    res.json({ status: "cleaned", cleanedUrl: urls.get(nextPath) ?? null, erased: !!base });
  } catch (err) { fail(res, err); }
});

// Add back: start from Pixian's clean-up and paint back what it removed (a black hat on a
// black card) from the photo it was cleaned from, or paint away leftovers. The photo is
// lined up with the clean-up first (services/bulkImages/addBack.ts). GET gives the editor
// the clean-up and the lined-up photo to show behind it; POST saves a new cleaned file, as
// the eraser does ("Undo all erasing" goes back to Pixian's clean-up). No Pixian call.
type AddBackItem = { id: string; batch_id: string; status: string; original_path: string; cleaned_path: string | null; description?: unknown };

/** Pixian's clean-up and the picture to start from (the current one unless it was redone with the keep brush). */
function addBackPaths(item: AddBackItem): { pixian: string; start: string } | { error: string } {
  if (!KEEPABLE.includes(item.status) || !item.cleaned_path) {
    return { error: item.status === "confirmed" || item.status === "cleaning"
      ? "This photo is still being cleaned. Try again in a minute."
      : "This photo has no clean-up to add back to." };
  }
  const desc = (item.description && typeof item.description === "object" ? item.description : {}) as Record<string, unknown>;
  const base = typeof desc.eraseBase === "string" ? desc.eraseBase : null;
  const pixian = base ?? (HAND_EDITED.test(item.cleaned_path) ? null : item.cleaned_path);
  if (!pixian || pixian === item.original_path) {
    return { error: "This photo wasn't cleaned up by Pixian, so there is nothing to add back to. Use Paint what to keep." };
  }
  // The keep brush frames its result afresh, so it doesn't line up: start from Pixian's again.
  return { pixian, start: /\/kept-\d+\.jpg$/.test(item.cleaned_path) ? pixian : item.cleaned_path };
}

/**
 * The photo Pixian was sent, lined up with its clean-up. An auto-cropped photo
 * (the first upload, with the matcher's box) was cut round the pin before
 * Pixian (pipeline.ts), so the same cut is made here; otherwise a pin that is
 * small in a big photo isn't found. The whole photo is tried if that fails.
 */
/** A match this good is taken without trying other versions of the photo. */
const SURE_ALIGN_SCORE = 0.85;

async function lineUp(db: SupabaseClient, item: AddBackItem, pixianPath: string) {
  const [full, pixian] = await Promise.all([download(db, item.original_path), download(db, pixianPath)]);
  const box = (item.description as { box?: Parameters<typeof cropToBox>[1] } | null | undefined)?.box;
  const autoCropped = !!box && !isManualCrop(item.original_path) && (process.env.BULK_AUTO_CROP ?? "true").toLowerCase() !== "false";
  // In the order Pixian most likely saw it: the auto-crop (made without the camera turn), the photo
  // turned as its camera said (EXIF, which Pixian applies when it wasn't applied on storing), the whole photo.
  const turned = ((await sharp(full).metadata()).orientation ?? 1) > 1;
  const tries: Array<[string, () => Promise<Buffer>]> = [
    ...(autoCropped ? [["crop", () => cropToBox(full, box!)] as [string, () => Promise<Buffer>]] : []),
    ...(turned ? [["turned", () => sharp(full).rotate().jpeg({ quality: 95 }).toBuffer()] as [string, () => Promise<Buffer>]] : []),
    ["whole", async () => full],
  ];
  let best: { photo: Buffer; al: Awaited<ReturnType<typeof alignToCleaned>> } | null = null;
  let lastError: unknown = null;
  const tried: string[] = [];
  for (const [name, make] of tries) {
    try {
      const photo = await make();
      const al = await alignToCleaned(photo, pixian);
      tried.push(`${name} ${al.score.toFixed(2)}`);
      if (!best || al.score > best.al.score) best = { photo, al };
      if (al.score >= SURE_ALIGN_SCORE) break; // a clear match: no need to try the rest
    } catch (e) { lastError = e; tried.push(`${name} ${e instanceof Error ? e.message : "failed"}`); }
  }
  if (!best || best.al.score < MIN_ALIGN_SCORE) {
    const [pm, cm] = await Promise.all([sharp(full).metadata(), sharp(pixian).metadata()]);
    console.warn(`[addback] ${item.id}: not lined up; photo ${pm.width}x${pm.height} orientation ${pm.orientation ?? 1}, `
      + `clean-up ${cm.width}x${cm.height}, box ${box ? "yes" : "no"}, tried ${tried.join("; ")}`);
  }
  if (!best) throw lastError;
  return best;
}

const NOT_LINED_UP = "The clean-up couldn't be lined up with the photo it came from. Use Paint what to keep instead.";
/** The message, with how close the best match came (out of 100), to tell a near miss from a different photo. */
const notLinedUp = (score?: number) => score === undefined ? NOT_LINED_UP
  : `${NOT_LINED_UP} (Best match ${Math.max(0, Math.round(score * 100))} of 100.)`;

router.get("/admin/bulk-images/items/:id/addback", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    const paths = addBackPaths(item as AddBackItem);
    if ("error" in paths) { res.status(409).json({ error: paths.error }); return; }
    let lined;
    try { lined = await lineUp(db, item as AddBackItem, paths.pixian); } catch (e) {
      if (e instanceof AlignError) { res.status(422).json({ error: NOT_LINED_UP }); return; }
      throw e;
    }
    if (lined.al.score < MIN_ALIGN_SCORE) { res.status(422).json({ error: notLinedUp(lined.al.score), score: lined.al.score }); return; }
    const start = await download(db, paths.start);
    const meta = await sharp(start).metadata();
    const behind = await photoBehind(lined.photo, lined.al, meta.width ?? 1200, meta.height ?? 1200);
    const behindPath = `${item.batch_id}/${item.id}/addback-behind.jpg`;
    const { error: upErr } = await db.storage.from(BUCKET).upload(behindPath, behind, { contentType: "image/jpeg", upsert: true });
    if (upErr) throw new Error(`Could not store the lined-up photo: ${upErr.message}`);
    const urls = await signed(db, [paths.start, behindPath]);
    res.json({ cleanedUrl: urls.get(paths.start) ?? null, behindUrl: urls.get(behindPath) ?? null, score: lined.al.score,
      erased: typeof ((item.description ?? {}) as Record<string, unknown>).eraseBase === "string" });
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/items/:id/addback", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    const paths = addBackPaths(item as AddBackItem);
    if ("error" in paths) { res.status(409).json({ error: paths.error }); return; }
    const strokes = parseKeepStrokes(req.body?.strokes);
    if (!strokes) { res.status(400).json({ error: "Paint what to add back first." }); return; }
    let lined;
    try { lined = await lineUp(db, item as AddBackItem, paths.pixian); } catch (e) {
      if (e instanceof AlignError) { res.status(422).json({ error: NOT_LINED_UP }); return; }
      throw e;
    }
    if (lined.al.score < MIN_ALIGN_SCORE) { res.status(422).json({ error: notLinedUp(lined.al.score), score: lined.al.score }); return; }
    const out = await addBack(await download(db, paths.start), lined.photo, lined.al, strokes);
    const nextPath = `${item.batch_id}/${item.id}/addback-${Date.now()}.jpg`;
    const { error: upErr } = await db.storage.from(BUCKET).upload(nextPath, out, { contentType: "image/jpeg", upsert: false });
    if (upErr) throw new Error(`Could not store the photo: ${upErr.message}`);
    const desc = (item.description && typeof item.description === "object" ? item.description : {}) as Record<string, unknown>;
    const { data: updated, error } = await db.from("bulk_image_items").update({
      cleaned_path: nextPath,
      cleaned_sha256: createHash("sha256").update(out).digest("hex"),
      status: "cleaned",
      description: { ...desc, eraseBase: paths.pixian },
    }).eq("id", item.id).eq("status", item.status).eq("cleaned_path", item.cleaned_path!).select("id");
    if (error) throw new Error(error.message);
    if (!updated?.length) {
      await db.storage.from(BUCKET).remove([nextPath]).catch(() => {});
      res.status(409).json({ error: "This photo changed while you were painting. Reload and try again." });
      return;
    }
    if (item.cleaned_path && HAND_EDITED.test(item.cleaned_path) && item.cleaned_path !== paths.pixian) {
      await db.storage.from(BUCKET).remove([item.cleaned_path]).catch(() => {});
    }
    const urls = await signed(db, [nextPath]);
    res.json({ status: "cleaned", cleanedUrl: urls.get(nextPath) ?? null, erased: true });
  } catch (err) { fail(res, err); }
});

function withoutEraseBase(description: unknown): Record<string, unknown> {
  const { eraseBase: _drop, ...rest } = (description && typeof description === "object" ? description : {}) as Record<string, unknown>;
  return rest;
}

router.post("/admin/bulk-images/items/:id/publish", guard, async (req: AdminRequest, res) => {
  const db = getServiceClient();
  let itemId: string | null = null;
  try {
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    itemId = item.id;
    if (item.status === "published") { res.json({ status: "published", publicUrl: item.published_image_url }); return; }
    const { data: batch } = await db.from("bulk_image_batches")
      .select("permission_public_display, permission_recorded_at").eq("id", item.batch_id).single();
    const result = await publishItem(
      item as Parameters<typeof publishItem>[0],
      batch as { permission_public_display: boolean; permission_recorded_at: string },
      req.adminId!,
      { replaceExisting: req.body?.replaceExisting === true },
      { db, pinRepo: getPinRepo() },
    );
    await recordPublished(db, item.id, result, req.adminId!);
    res.json({ status: "published", publicUrl: result.publicUrl, replacedImageUrl: result.replacedImageUrl });
  } catch (err) {
    if (err instanceof PublishBlockedError) {
      res.status(409).json({ error: err.message, code: err.code, existingImageUrl: err.existingImageUrl ?? null });
      return;
    }
    if (itemId) {
      await db.from("bulk_image_items").update({
        status: "failed", failed_stage: "publish", error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      }).eq("id", itemId).eq("status", "cleaned");
    }
    fail(res, err);
  }
});

// ── Published photos ─────────────────────────────────────────────────────────

router.get("/admin/bulk-images/published", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const offset = Math.max(0, Number.parseInt(String(req.query.offset ?? "0"), 10) || 0);
    const flaggedOnly = req.query.filter !== "all";
    // countOnly=1 with filter=all: just the total (the home tile and the Live photos chip),
    // without building a page or signing a URL per photo. Best effort: `{}` if the count fails.
    if (req.query.countOnly === "1" && !flaggedOnly) {
      const total = await countPublishedPhotos(db).catch((err): undefined => {
        console.warn("[bulk-images] couldn't count published photos:", err instanceof Error ? err.message : err);
        return undefined;
      });
      res.json(total !== undefined ? { total } : {});
      return;
    }
    // The All list's first page also carries the total that went live (Live photos' "All" count).
    // Best effort: if the count fails, the list still loads, just without `total`.
    const [{ photos, nextOffset }, total] = await Promise.all([
      listPublishedPhotos(db, { flaggedOnly, offset }),
      !flaggedOnly && offset === 0
        ? countPublishedPhotos(db).catch((err): undefined => {
            console.warn("[bulk-images] couldn't count published photos:", err instanceof Error ? err.message : err);
            return undefined;
          })
        : Promise.resolve(undefined),
    ]);
    const urls = await signed(db, photos.flatMap((p) => [p.item.original_path, p.state === "live" ? "" : p.item.cleaned_path ?? ""]));
    res.json({
      nextOffset,
      ...(total !== undefined ? { total } : {}),
      photos: photos.map((p) => ({
        id: p.item.id,
        batchId: p.item.batch_id,
        status: p.item.status,
        state: p.state,
        error: p.item.error ?? null,
        problems: p.problems,
        pinhuntId: p.pin.pinhuntId,
        pinTitle: p.pin.title,
        supplier: p.supplier,
        imageUrl: p.pin.imageUrl,
        originalUrl: urls.get(p.item.original_path) ?? null,
        cleanedUrl: p.state !== "live" && p.item.cleaned_path ? urls.get(p.item.cleaned_path) ?? null : null,
        width: p.item.width ?? null,
        height: p.item.height ?? null,
        pixian_calls: Number(p.item.pixian_calls ?? 0),
        hasEarlierPhoto: !!p.item.replaced_image_url,
        publishedAt: p.item.published_at ?? null,
      })),
    });
  } catch (err) { fail(res, err); }
});

router.post("/admin/bulk-images/items/:id/take-down", guard, async (req, res) => {
  try {
    const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 200) : "";
    if (!reason) { res.status(400).json({ error: "Say why the photo is coming down." }); return; }
    const result = await takeDownPhoto(getServiceClient(), getPinRepo(), String(req.params.id), reason);
    res.json({ status: "skipped", ...result });
  } catch (err) {
    if (err instanceof TakeDownError) { res.status(err.status).json({ error: err.message }); return; }
    fail(res, err);
  }
});

// ── Manual search ────────────────────────────────────────────────────────────

/** Pins per page when browsing a set. */
export const BROWSE_PAGE = 30;
/** Look-alikes offered for one photo. */
export const LOOKALIKE_PICKS = 24;

function pickRow(p: CataloguePin) {
  return {
    pinhuntId: p.id, title: p.title, collection: p.collection, brand: p.brand,
    edition: p.edition ?? null, characters: p.characters.slice(0, 6), imageUrl: p.imageUrl ?? null,
    // Year, LE size and origin tell series siblings apart at a glance.
    releaseYear: p.releaseYear ?? null, limitedEditionSize: p.limitedEditionSize ?? null, origin: p.origin ?? null,
  };
}

// Moved to services/pinAndPopIdSearch.ts (shared with board scans); kept exported here for existing callers.
export { parsePinAndPopRef } from "../services/pinAndPopIdSearch";

/**
 * What the seller's listing said about this photo (authorised seller imports,
 * migration 090), or null for ordinary uploads or before 090. Original title,
 * link, item specifics, the attributes read from them, and the catalogue
 * pins the listing pointed to.
 */
async function sellerListing(db: ReturnType<typeof getServiceClient>, itemId: string) {
  const { data: photo, error } = await db.from("seller_photos").select("item_id, position").eq("bulk_item_id", itemId).maybeSingle();
  if (error || !photo) return null;
  const { data: it } = await db.from("seller_items")
    .select("source, external_id, listing_url, title, item_specifics, pin_name, characters, franchise, release_year, edition_type, edition_size, release_location, series, set_name, catalogue_check, catalogue_candidates")
    .eq("id", (photo as { item_id: string }).item_id).maybeSingle();
  if (!it) return null;
  return { ...(it as SellerListingRow), photoPosition: (photo as { position: number }).position };
}

interface SellerListingRow {
  source: string; external_id: string; listing_url: string | null; title: string | null;
  item_specifics: Record<string, string[]> | null; pin_name: string | null; characters: string[] | null;
  franchise: string | null; release_year: number | null; edition_type: string | null; edition_size: number | null;
  release_location: string | null; series: string | null; set_name: string | null;
  catalogue_check: string | null; catalogue_candidates: Array<{ pinhuntId?: string; score?: number }> | null;
}

/**
 * Manual catalogue search. With `set`, browse that set (optionally narrowed
 * by `q`) a page at a time (`offset`), so a pin titled only by character can
 * be picked from its set's pictures.
 */
// ── Review eBay additions (services/bulkImages/additionsReview.ts) ───────────

const reviewFail = (res: Response, err: unknown) => {
  if (err instanceof ReviewError || err instanceof TakeDownError) { res.status(err.status).json({ error: err.message }); return; }
  fail(res, err);
};
const reviewState = (v: unknown): ReviewState => (REVIEW_STATES.includes(v as ReviewState) ? v as ReviewState : "to_review");
const offsetOf = (v: unknown) => Math.max(0, Number.parseInt(String(v ?? "0"), 10) || 0);
const reasonOf = (body: unknown) => {
  const r = (body as { reason?: unknown } | undefined)?.reason;
  return typeof r === "string" ? r.trim().slice(0, 200) : "";
};

// ── Seller photos (read only): everything the seller pipeline pulled ───────────
// services/bulkImages/sellerPhotos.ts. The full pull is on staging; production holds only promoted photos.

router.get("/admin/bulk-images/seller-photos/sellers", guard, async (_req, res) => {
  try {
    res.json({ sellers: await listSellers(getServiceClient()) });
  } catch (err) { fail(res, err); }
});

router.get("/admin/bulk-images/seller-photos", guard, async (req, res) => {
  try {
    const sellerId = typeof req.query.seller === "string" ? req.query.seller : "";
    if (!/^[0-9a-f-]{36}$/i.test(sellerId)) { res.status(400).json({ error: "Choose a seller." }); return; }
    res.json(await listSellerPhotos(getServiceClient(), {
      sellerId,
      status: parseStatus(req.query.status),
      check: parseCheck(req.query.check),
      mainOnly: req.query.main === "1",
      q: cleanQuery(req.query.q),
      offset: Math.max(0, Number.parseInt(String(req.query.offset ?? "0"), 10) || 0),
    }));
  } catch (err) { fail(res, err); }
});

// ── Published today (read only): every pin photo that went live today, UK time ─
// Matcher, board scans, admin and contributor photos. services/bulkImages/publishedToday.ts.

router.get("/admin/bulk-images/published-today", guard, async (_req, res) => {
  try {
    res.json(await listPublishedToday(getServiceClient()));
  } catch (err) { fail(res, err); }
});

router.get("/admin/bulk-images/review/summary", guard, async (_req, res) => {
  try {
    const db = getServiceClient();
    const [photos, pins] = await Promise.all([loadPhotoQueue(db), loadPinQueue(db)]);
    res.json({ photos: photoCounts(photos), pins: pinCounts(pins), bulkAutomationPaused: bulkAutomationPaused() });
  } catch (err) { reviewFail(res, err); }
});

// Which seller a review list is for, from the query (/review/photos #1062, /review/waiting):
/**
 * Pin & Pop reference pictures for a page of review photos (admin-only imagery,
 * never stored here). A failed lookup just leaves them out: the review still works.
 */
async function reviewRefs(ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((x): x is string => !!x))];
  if (!wanted.length) return {} as Awaited<ReturnType<typeof pinAndPopRefs>>;
  return pinAndPopRefs(wanted).catch(() => ({} as Awaited<ReturnType<typeof pinAndPopRefs>>));
}

// ?seller=<name> one seller; ?noSeller=1 photos with no seller; neither: every seller.
function sellerOf(query: Request["query"]): string | null | undefined {
  return query.noSeller === "1" ? null
    : typeof query.seller === "string" && query.seller ? query.seller : undefined;
}

router.get("/admin/bulk-images/review/photos", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const seller = sellerOf(req.query);
    const page = pagePhotos(await loadPhotoQueue(db), { state: reviewState(req.query.state), seller, offset: offsetOf(req.query.offset) });
    // photoUrl: the seller photo itself. While it is live that is the pin's photo; once it
    // is off the pin (removed), a short-lived signed link to the stored file (#1062).
    const urls = await signed(db, [
      ...page.photos.filter((p) => !p.live && p.photoPath).map((p) => p.photoPath!),
      ...page.photos.map((p) => p.newCleanPath ?? "").filter(Boolean),
    ]);
    const refs = await reviewRefs(page.photos.map((p) => p.pinhuntId));
    res.json({
      ...page,
      photos: page.photos.map(({ photoPath, newCleanPath, ...p }) => ({
        ...p,
        photoUrl: p.live ? p.pinImageUrl : photoPath ? urls.get(photoPath) ?? null : null,
        // A new crop, cleaned and ready to publish (the pin keeps photoUrl until then).
        newCleanUrl: newCleanPath ? urls.get(newCleanPath) ?? null : null,
        pinAndPop: (p.pinhuntId && refs[p.pinhuntId]) || null,
      })),
    });
  } catch (err) { reviewFail(res, err); }
});

// One row per seller with counts and a few photos still to check (#1062).
router.get("/admin/bulk-images/review/sellers", guard, async (_req, res) => {
  try {
    res.json({ sellers: sellerSummaries(await loadPhotoQueue(getServiceClient())) });
  } catch (err) { reviewFail(res, err); }
});

router.get("/admin/bulk-images/review/waiting", guard, async (req, res) => {
  try {
    const db = getServiceClient();
    const seller = sellerOf(req.query);
    const all = (await loadPhotoQueue(db)).waiting;
    const waiting = seller === undefined ? all : all.filter((w) => (w.seller ?? null) === seller);
    const page = waiting.slice(0, 100);
    const urls = await signed(db, page.flatMap((w) => [w.originalPath, w.cleanedPath ?? ""]));
    const refs = await reviewRefs(page.map((w) => w.pinhuntId));
    res.json({
      total: waiting.length,
      photos: page.map(({ originalPath, cleanedPath, ...w }) => ({
        ...w,
        originalUrl: urls.get(originalPath) ?? null,
        cleanedUrl: cleanedPath ? urls.get(cleanedPath) ?? null : null,
        pinAndPop: (w.pinhuntId && refs[w.pinhuntId]) || null,
      })),
    });
  } catch (err) { reviewFail(res, err); }
});

router.get("/admin/bulk-images/review/pins", guard, async (req, res) => {
  try {
    res.json(pagePins(await loadPinQueue(getServiceClient()), { state: reviewState(req.query.state), offset: offsetOf(req.query.offset) }));
  } catch (err) { reviewFail(res, err); }
});

router.post("/admin/bulk-images/review/photos/:itemId/confirm", guard, async (req: AdminRequest, res) => {
  try {
    await confirmPhoto(getServiceClient(), String(req.params.itemId), req.adminId!);
    res.json({ state: "confirmed" });
  } catch (err) { reviewFail(res, err); }
});

// "Keep N" (#1062): keep up to MAX_KEEP_MANY photos in one call.
router.post("/admin/bulk-images/review/photos/confirm-many", guard, async (req: AdminRequest, res) => {
  try {
    const itemIds = parseItemIds((req.body ?? {}).itemIds);
    if (!itemIds) { res.status(400).json({ error: `itemIds must be a list of 1 to ${MAX_KEEP_MANY} photo ids` }); return; }
    res.json(await confirmPhotos(getServiceClient(), itemIds, req.adminId!));
  } catch (err) { reviewFail(res, err); }
});

router.post("/admin/bulk-images/review/photos/:itemId/remove", guard, async (req: AdminRequest, res) => {
  try {
    const result = await removePhoto(getServiceClient(), getPinRepo(), String(req.params.itemId), req.adminId!, reasonOf(req.body));
    res.json({ state: "removed", ...result });
  } catch (err) { reviewFail(res, err); }
});

router.post("/admin/bulk-images/review/pins/:pinId/confirm", guard, async (req: AdminRequest, res) => {
  try {
    await confirmPin(getServiceClient(), String(req.params.pinId), req.adminId!);
    res.json({ state: "confirmed" });
  } catch (err) { reviewFail(res, err); }
});

router.post("/admin/bulk-images/review/pins/:pinId/remove", guard, async (req: AdminRequest, res) => {
  try {
    await removePin(getServiceClient(), String(req.params.pinId), req.adminId!, reasonOf(req.body));
    res.json({ state: "removed" });
  } catch (err) { reviewFail(res, err); }
});

router.post("/admin/bulk-images/review/:kind/:id/undo", guard, async (req, res) => {
  try {
    const kind = req.params.kind === "photos" ? "photo" : req.params.kind === "pins" ? "pin" : null;
    if (!kind) { res.status(404).json({ error: "Not found" }); return; }
    await undoDecision(getServiceClient(), kind, String(req.params.id));
    res.json({ state: "to_review" });
  } catch (err) { reviewFail(res, err); }
});

router.get("/admin/bulk-images/search", guard, async (req, res) => {
  try {
    const raw = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 300) : "";
    const set = typeof req.query.set === "string" && req.query.set.trim() ? req.query.set.trim().slice(0, 120) : null;
    // An id rather than words (services/pinAndPopIdSearch.ts): a pasted Pin & Pop
    // page, "P&P 12345", just "12345", or a PHUK id. Inside a set only a pasted
    // page or named Pin & Pop id is an id; numbers there are words.
    const byId = idQueryFor(raw, set);
    if (byId) {
      const repo = getPinRepo();
      const ids = await pinhuntIdsFor(byId, getServiceClient());
      const idPins = ids.length ? await repo.getPinsByIds(ids) : [];
      // Just a number can also be in titles (FiGPiN "Stitch (#1783)").
      // (Two characters at least, as for any word search.)
      const wordPins = byId.alsoWords && raw.length >= 2 ? await repo.searchPins(raw, { limit: 20 }) : [];
      const results = mergeById(idPins, wordPins, 20).map(pickRow);
      const pinAndPop = await pinAndPopRefs(results.map((r) => r.pinhuntId)).catch(() => ({}));
      const id = byId.pinAndPopId;
      // "Isn't linked to any catalogue pin" only when the admin clearly meant Pin & Pop.
      const pinAndPopLink = id && (!byId.alsoWords || idPins.length)
        ? { pinAndPopLink: { id, found: idPins.length > 0, pageUrl: pinAndPopPageUrl(id) } }
        : {};
      res.json({ results, pinAndPop, total: results.length, more: false, ...pinAndPopLink });
      return;
    }
    const q = raw.slice(0, 100);
    const offset = Math.max(0, Math.min(Number(req.query.offset) || 0, 5_000));
    if (!set && q.length < 2) { res.json({ results: [], pinAndPop: {}, total: 0, more: false }); return; }
    const repo = getPinRepo();
    let pins: CataloguePin[];
    let total: number;
    if (set) {
      ({ pins, total } = await repo.searchPinsPage(q, { status: "active", collection: set, limit: BROWSE_PAGE, offset }));
    } else {
      pins = await repo.searchPins(q, { limit: 20 });
      total = pins.length;
    }
    const results = pins.map(pickRow);
    const pinAndPop = await pinAndPopRefs(results.map((r) => r.pinhuntId)).catch(() => ({}));
    res.json({ results, pinAndPop, total, more: !!set && offset + pins.length < total });
  } catch (err) { fail(res, err); }
});

/**
 * Starting points for correcting one photo: the batch's sets plus the sets
 * of its suggestions (to browse), and, when the picture index is on, the
 * catalogue pins that look most like the photo (one Vertex call ≈ $0.0001).
 */
router.get("/admin/bulk-images/items/:id/picks", guard, async (req, res) => {
  try {
    const item = await loadItem(String(req.params.id));
    if (!item) { res.status(404).json({ error: "Item not found" }); return; }
    const db = getServiceClient();
    const sets: string[] = [];
    for (const s of [...(await batchSets(db, item.batch_id).catch(() => [])), ...((item.candidates ?? []) as Array<{ collection?: string }>).map((c) => c.collection ?? "")]) {
      const name = s.trim();
      if (name && !sets.some((x) => x.toLowerCase() === name.toLowerCase())) sets.push(name);
    }
    let lookalikes: ReturnType<typeof pickRow>[] = [];
    if (pictureIndexConfigured()) {
      try {
        const photo = await forMatching(await download(db, item.original_path));
        const ids = await lookalikePins(photo, LOOKALIKE_PICKS);
        const pins = await getPinRepo().getPinsByIds(ids);
        const rank = new Map(ids.map((id, n) => [id, n]));
        lookalikes = pins.filter((p) => rank.has(p.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!).map(pickRow);
      } catch (err) {
        console.warn("[bulk-images] look-alikes unavailable:", err instanceof Error ? err.message : err);
      }
    }
    const pinAndPop = await pinAndPopRefs(lookalikes.map((r) => r.pinhuntId)).catch(() => ({}));
    res.json({ sets: sets.slice(0, 6), lookalikes, pinAndPop, pictureIndex: pictureIndexConfigured() });
  } catch (err) { fail(res, err); }
});

export default router;
