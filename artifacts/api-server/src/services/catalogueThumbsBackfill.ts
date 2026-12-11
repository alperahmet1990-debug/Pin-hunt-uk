/**
 * Make the small copies (services/catalogueThumbs.ts) for catalogue photos
 * published before they existed (#40). Only runs when an App Creator starts
 * it (Admin → Small photo copies). Adds files only: the photos themselves,
 * and the pins pointing at them, are never changed.
 *
 * Goes through pins whose photo is in the public pin-catalogue bucket, in
 * id order, a page at a time. A pin whose copies are all there is skipped
 * without downloading anything, so running it again is cheap and carries on
 * where an interrupted run stopped. One run at a time per server.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { BUCKET, THUMB_WIDTHS, catalogueObjectPath, thumbPath, uploadThumbs } from "./catalogueThumbs";

export interface BackfillStatus {
  running: boolean;
  /** Pins with a photo in the bucket, counted when the run started. */
  total: number | null;
  checked: number;
  made: number;
  skipped: number;
  failed: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
}

const PAGE = 200;
const PUBLIC_MARKER = `%/storage/v1/object/public/${BUCKET}/%`;

const idle = (): BackfillStatus => ({
  running: false, total: null, checked: 0, made: 0, skipped: 0, failed: 0, startedAt: null, finishedAt: null, error: null,
});
let status: BackfillStatus = idle();

export const backfillStatus = (): BackfillStatus => ({ ...status });

/** For tests. */
export function resetBackfillStatus(): void { status = idle(); }

/** Pins whose photo is in the public bucket (what a run goes through). */
export async function countCataloguePhotos(db: SupabaseClient): Promise<number> {
  const { count, error } = await db.from("pins").select("id", { count: "exact", head: true }).like("image_url", PUBLIC_MARKER);
  if (error) throw new Error(`pins: ${error.message}`);
  return count ?? 0;
}

/** Make the missing copies for one photo. "skipped" when every copy is already there. */
export async function backfillOne(db: SupabaseClient, path: string): Promise<"made" | "skipped" | "failed"> {
  const bucket = db.storage.from(BUCKET);
  const have = await Promise.all(THUMB_WIDTHS.map(async (w) => (await bucket.exists(thumbPath(path, w))).data === true));
  if (have.every(Boolean)) return "skipped";
  const { data, error } = await bucket.download(path);
  if (error || !data) {
    console.warn(`[catalogue-thumbs] backfill: ${path} not downloaded:`, error?.message ?? "no data");
    return "failed";
  }
  const stored = await uploadThumbs(db.storage, path, Buffer.from(await data.arrayBuffer()));
  return stored.length === THUMB_WIDTHS.length ? "made" : "failed";
}

/** Run to the end. Resolves when done; `backfillStatus()` reports progress meanwhile. */
export async function runBackfill(db: SupabaseClient): Promise<BackfillStatus> {
  status = { ...idle(), running: true, startedAt: new Date().toISOString() };
  try {
    status.total = await countCataloguePhotos(db);
    let after = "";
    for (;;) {
      let q = db.from("pins").select("id, image_url").like("image_url", PUBLIC_MARKER).order("id").limit(PAGE);
      if (after) q = q.gt("id", after);
      const { data, error } = await q;
      if (error) throw new Error(`pins: ${error.message}`);
      const rows = (data ?? []) as { id: string; image_url: string | null }[];
      for (const row of rows) {
        const path = catalogueObjectPath(row.image_url); // never throws
        const result = path ? await backfillOne(db, path).catch((err) => {
          console.warn(`[catalogue-thumbs] backfill: ${path}:`, err instanceof Error ? err.message : err);
          return "failed" as const;
        }) : "skipped";
        status.checked += 1;
        status[result] += 1;
      }
      if (rows.length < PAGE) break;
      after = rows[rows.length - 1]!.id;
    }
  } catch (err) {
    // The detail goes to the server log, not to the screen.
    console.error("[catalogue-thumbs] backfill stopped:", err instanceof Error ? err.message : err);
    status.error = "A catalogue read failed. Run it again to carry on.";
  } finally {
    status.running = false;
    status.finishedAt = new Date().toISOString();
  }
  return backfillStatus();
}

/** Start a run in the background unless one is going. Returns the status straight away. */
export function startBackfill(db: SupabaseClient): { started: boolean; status: BackfillStatus } {
  if (status.running) return { started: false, status: backfillStatus() };
  void runBackfill(db);
  return { started: true, status: backfillStatus() };
}
