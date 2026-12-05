/**
 * Runs the Bulk Image Matcher's background work from a maintainer script
 * (scripts/bulk-images-process.mjs), so a batch is matched without someone
 * opening it in Admin. The same work as POST /admin/bulk-images/batches/:id/process,
 * with the same wiring (deps.ts), daily AI and Pixian caps, and claim rules,
 * so it can run while the API is also processing the batch.
 *
 * It only matches (and, when asked, cleans confirmed photos). It never
 * confirms a match and never publishes: those stay with the reviewer.
 * The script calls this only after the staging guard.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createSupabasePinRepository } from "@workspace/pin-repository";
import { createPipelineDeps } from "./deps";
import { pausedReasons, processBatch, type PipelineDeps } from "./pipeline";

export type Stage = "match" | "clean";
/** The item status each stage picks up. */
export const STAGE_FROM: Record<Stage, string> = { match: "uploaded", clean: "confirmed" };

export interface ProcessOptions {
  batchIds?: string[];
  stages: Stage[];
  log?: (msg: string) => void;
}

export interface BatchReport {
  batchId: string;
  title: string | null;
  before: Record<string, number>;
  after: Record<string, number>;
  paused: { match?: string; clean?: string };
}

/** Which stages can run with the keys present. */
export function allowedStages(stages: Stage[], env: NodeJS.ProcessEnv = process.env): { run: Stage[]; skipped: Array<{ stage: Stage; reason: string }> } {
  const run: Stage[] = [];
  const skipped: Array<{ stage: Stage; reason: string }> = [];
  for (const s of stages) {
    const ok = s === "match" ? Boolean(env.OPENAI_API_KEY) : Boolean(env.PIXIAN_API_ID && env.PIXIAN_API_SECRET);
    if (ok) run.push(s);
    else skipped.push({ stage: s, reason: s === "match" ? "OPENAI_API_KEY is not set" : "PIXIAN_API_ID / PIXIAN_API_SECRET are not set" });
  }
  return { run, skipped };
}

/** The Supabase settings, or a clear error naming what's missing (values are never printed). */
export function supabaseSettings(env: NodeJS.ProcessEnv = process.env): { url: string; key: string } {
  const missing = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"].filter((k) => !env[k]);
  if (missing.length) throw new Error(`${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not set`);
  return { url: env.SUPABASE_URL as string, key: env.SUPABASE_SERVICE_ROLE_KEY as string };
}

async function statusCounts(db: SupabaseClient, batchId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("bulk_image_items").select("status").eq("batch_id", batchId).range(from, from + 999);
    if (error) throw new Error(`bulk_image_items: ${error.message}`);
    for (const r of (data ?? []) as Array<{ status: string }>) out[r.status] = (out[r.status] ?? 0) + 1;
    if ((data ?? []).length < 1000) return out;
  }
}

/** Batches with work waiting for any of the stages, oldest first. */
async function batchesWithWork(db: SupabaseClient, stages: Stage[]): Promise<string[]> {
  const { data, error } = await db.from("bulk_image_items")
    .select("batch_id, created_at")
    .in("status", stages.map((s) => STAGE_FROM[s]))
    .order("created_at", { ascending: true })
    .limit(5000);
  if (error) throw new Error(`bulk_image_items: ${error.message}`);
  return [...new Set(((data ?? []) as Array<{ batch_id: string }>).map((r) => r.batch_id))];
}

/**
 * Processes each batch until its waiting work is done or a daily cap pauses
 * it, one batch at a time. `deps` can be injected for tests.
 */
export async function runProcess(o: ProcessOptions, injected?: { db: SupabaseClient; deps: PipelineDeps }): Promise<{ stages: Stage[]; skipped: Array<{ stage: Stage; reason: string }>; batches: BatchReport[] }> {
  const log = o.log ?? (() => {});
  const { run, skipped } = injected ? { run: o.stages, skipped: [] } : allowedStages(o.stages);
  if (run.length === 0) return { stages: run, skipped, batches: [] };

  let db: SupabaseClient;
  let deps: PipelineDeps;
  if (injected) {
    ({ db, deps } = injected);
  } else {
    const { url, key } = supabaseSettings();
    db = createClient(url, key, { auth: { persistSession: false } });
    deps = createPipelineDeps({ db, repository: createSupabasePinRepository(url, key, { boundedSearch: true }) });
  }

  const ids = o.batchIds?.length ? o.batchIds : await batchesWithWork(db, run);
  const batches: BatchReport[] = [];
  for (const batchId of ids) {
    const { data: batch } = await db.from("bulk_image_batches").select("title").eq("id", batchId).maybeSingle();
    const before = await statusCounts(db, batchId);
    log(`batch ${batchId} (${(batch as { title?: string } | null)?.title ?? "unnamed"}): ${JSON.stringify(before)}`);
    const { done } = await processBatch(batchId, deps, run);
    await done;
    const after = await statusCounts(db, batchId);
    const paused = pausedReasons(batchId);
    log(`  now ${JSON.stringify(after)}${paused.match || paused.clean ? ` · paused: ${[paused.match, paused.clean].filter(Boolean).join("; ")}` : ""}`);
    batches.push({ batchId, title: (batch as { title?: string } | null)?.title ?? null, before, after, paused });
    // A daily cap applies to every batch: stop once it's reached.
    if (paused.match && run.includes("match") && /limit/i.test(paused.match)) {
      log("  daily limit reached: stopping; the rest waits for tomorrow.");
      break;
    }
  }
  return { stages: run, skipped, batches };
}
