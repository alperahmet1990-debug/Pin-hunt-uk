/**
 * Bulk Image Matcher — "Publish all" on the server.
 *
 * The browser used to publish a batch by sending one request per photo,
 * which, with clean-ups running, ran Supabase Storage out of connections
 * ("Too many connections issued to the database"). Now one request starts
 * a server-side loop that publishes the batch's cleaned photos one (at most
 * two) at a time, retries temporary errors, and reports progress through the
 * batch summary. Photos whose pin already has a catalogue photo are left for
 * the admin to replace one by one, as before. Who may publish is unchanged:
 * the route is App Creator only and the batch must allow public display.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PinRepository } from "@workspace/pin-repository";
import { publishItem, PublishBlockedError } from "./publish";
import { isTransientError, logRetry, withRetry, type RetryOptions } from "./retry";

export interface PublishProgress {
  running: boolean;
  total: number;
  published: number;
  /** Left for a one-by-one decision: the pin already has a catalogue photo. */
  needsReplaceDecision: number;
  failed: number;
  startedAt: string;
  finishedAt: string | null;
  /** The last error, for the dashboard. */
  lastError: string | null;
}

export interface PublishQueueDeps {
  db: SupabaseClient;
  pinRepo: PinRepository;
  retry?: RetryOptions;
  env?: NodeJS.ProcessEnv;
}

const progress = new Map<string, PublishProgress>();
const running = new Map<string, Promise<void>>();

export function publishProgress(batchId: string): PublishProgress | null {
  return progress.get(batchId) ?? null;
}

/** Record a published photo on its bulk item (shared with the one-photo publish route). */
export async function recordPublished(
  db: SupabaseClient,
  itemId: string,
  result: { publicUrl: string; pinImageId: string; replacedImageUrl: string | null },
  adminId: string,
  retry: RetryOptions = {},
): Promise<void> {
  await withRetry(async () => {
    const { error } = await db.from("bulk_image_items").update({
      status: "published",
      failed_stage: null,
      error: null,
      published_pin_image_id: result.pinImageId,
      published_image_url: result.publicUrl,
      // A re-cleaned photo replaces this item's own: keep what the pin had before the first publish.
      ...(result.replacedImageUrl ? { replaced_image_url: result.replacedImageUrl } : {}),
      published_by: adminId,
      published_at: new Date().toISOString(),
    }).eq("id", itemId);
    if (error) throw new Error(error.message);
  }, { onRetry: logRetry("record publish"), ...retry });
}

function concurrency(env: NodeJS.ProcessEnv): number {
  const n = Number(env.BULK_PUBLISH_CONCURRENCY);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, 2) : 1;
}

/**
 * Start publishing every cleaned photo of a batch in the background (a
 * second call while one runs returns the running one's progress).
 */
export function startPublishAll(
  batch: { id: string; permission_public_display: boolean; permission_recorded_at: string },
  adminId: string,
  deps: PublishQueueDeps,
): PublishProgress {
  const current = progress.get(batch.id);
  if (current?.running) return current;
  const state: PublishProgress = {
    running: true, total: 0, published: 0, needsReplaceDecision: 0, failed: 0,
    startedAt: new Date().toISOString(), finishedAt: null, lastError: null,
  };
  progress.set(batch.id, state);
  const run = publishAll(batch, adminId, deps, state)
    .catch((err) => { state.lastError = err instanceof Error ? err.message : String(err); })
    .finally(() => { state.running = false; state.finishedAt = new Date().toISOString(); running.delete(batch.id); });
  running.set(batch.id, run);
  return state;
}

/** For tests: wait for a batch's run to finish. */
export function publishRun(batchId: string): Promise<void> | undefined {
  return running.get(batchId);
}

async function publishAll(
  batch: { id: string; permission_public_display: boolean; permission_recorded_at: string },
  adminId: string,
  deps: PublishQueueDeps,
  state: PublishProgress,
): Promise<void> {
  const retry = { onRetry: logRetry("publish all"), ...deps.retry };
  const rows = await withRetry(async () => {
    const { data, error } = await deps.db.from("bulk_image_items")
      .select("id, batch_id, status, matched_pinhunt_id, cleaned_path, cleaned_sha256, published_image_url")
      .eq("batch_id", batch.id).eq("status", "cleaned")
      .order("created_at", { ascending: true }).limit(5000);
    if (error) throw new Error(error.message);
    return (data ?? []) as Array<{ id: string; batch_id: string; status: string; matched_pinhunt_id: string | null; cleaned_path: string | null; cleaned_sha256: string | null }>;
  }, retry);
  state.total = rows.length;

  const queue = [...rows];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      try {
        // publishItem is safe to repeat (storage upsert, provenance row reused), so a
        // temporary failure anywhere in it is retried as a whole.
        const result = await withRetry(() => publishItem(item, batch, adminId, {}, { db: deps.db, pinRepo: deps.pinRepo, retry: deps.retry }), retry);
        await recordPublished(deps.db, item.id, result, adminId, deps.retry);
        state.published++;
      } catch (err) {
        if (err instanceof PublishBlockedError && err.code === "has_image") {
          state.needsReplaceDecision++;
          continue; // stays "cleaned": the admin decides on the replacement one by one
        }
        if (err instanceof PublishBlockedError && err.code === "no_permission") throw err; // the whole batch can't publish
        state.failed++;
        const message = err instanceof Error ? err.message : String(err);
        state.lastError = message.slice(0, 300);
        await deps.db.from("bulk_image_items").update({
          status: "failed", failed_stage: "publish",
          error: (isTransientError(err) ? `Temporary error (retried): ${message}` : message).slice(0, 500),
        }).eq("id", item.id).eq("status", "cleaned");
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency(deps.env ?? process.env) }, worker));
}
