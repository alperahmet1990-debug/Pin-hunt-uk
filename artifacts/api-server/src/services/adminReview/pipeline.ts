/**
 * Image pipeline summary for Admin home (#931): three things at a glance.
 *
 *   seller    the last seller nightly run: when it finished, ok / partial /
 *             failed (worst seller of that run), and photos stored in the
 *             24 hours before it finished. From authorised_sellers'
 *             last_sync_* columns, which the nightly job writes
 *             (scripts/seller-images-nightly.mjs). Null when no run is recorded.
 *   waiting   photos waiting for review: seller matches, contributed photos
 *             and board photos, counted the same way as the Review queue
 *             (lanes.ts, #925). A lane switched off is left out.
 *   pinAndPop the newest Pin & Pop pin in the catalogue and when it arrived.
 *             "quiet" after 7 days with no new pin. This is a sign of the
 *             daily sync, not its own record: the sync logs only to Render.
 *
 * Each part is read on its own; one that fails comes back null and the
 * rest still show. Reads only, service role.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { LANES, type LaneKey } from "./lanes";

export const SELLER_RUN_WINDOW_MS = 6 * 3_600_000;
export const PINANDPOP_QUIET_DAYS = 7;
const PHOTO_LANES: LaneKey[] = ["seller_matches", "contributed_photos", "board_photos"];
const STATUS_RANK: Record<string, number> = { ok: 0, partial: 1, failed: 2, blocked: 2 };

export interface SellerRun {
  finishedAt: string;
  status: "ok" | "partial" | "failed";
  sellers: number;
  failedSellers: number;
  newPhotos: number | null;
}
export interface WaitingPhotos { lanes: Array<{ key: LaneKey; label: string; count: number | null }>; total: number }
export interface PinAndPopHealth { highestPinhuntId: string; addedAt: string; health: "ok" | "quiet" }
export interface PipelineSummary { seller: SellerRun | null; waiting: WaitingPhotos | null; pinAndPop: PinAndPopHealth | null }

async function sellerRun(db: SupabaseClient, now: number): Promise<SellerRun | null> {
  const { data, error } = await db.from("authorised_sellers")
    .select("last_sync_finished_at, last_sync_status")
    .eq("status", "active")
    .not("last_sync_finished_at", "is", null)
    .order("last_sync_finished_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Array<{ last_sync_finished_at: string; last_sync_status: string | null }>;
  if (!rows.length) return null;
  const latest = Date.parse(rows[0].last_sync_finished_at);
  // The sellers of that run: finished within a few hours of the latest.
  const run = rows.filter((r) => latest - Date.parse(r.last_sync_finished_at) <= SELLER_RUN_WINDOW_MS);
  const worst = run.reduce((w, r) => Math.max(w, STATUS_RANK[r.last_sync_status ?? "failed"] ?? 2), 0);
  const failedSellers = run.filter((r) => (STATUS_RANK[r.last_sync_status ?? "failed"] ?? 2) === 2).length;
  let newPhotos: number | null = null;
  const since = new Date(Math.min(latest, now) - 24 * 3_600_000).toISOString();
  const photos = await db.from("seller_photos").select("id", { count: "exact", head: true })
    .gte("created_at", since).lte("created_at", rows[0].last_sync_finished_at);
  if (!photos.error) newPhotos = photos.count ?? 0;
  return {
    finishedAt: rows[0].last_sync_finished_at,
    status: worst === 0 ? "ok" : worst === 1 ? "partial" : "failed",
    sellers: run.length,
    failedSellers,
    newPhotos,
  };
}

async function waiting(db: SupabaseClient, env: NodeJS.ProcessEnv): Promise<WaitingPhotos> {
  const lanes = await Promise.all(LANES.filter((l) => PHOTO_LANES.includes(l.key) && l.enabled(env)).map(async (l) => {
    try { return { key: l.key, label: l.label, count: await l.count(db) as number | null }; }
    catch { return { key: l.key, label: l.label, count: null }; }
  }));
  return { lanes, total: lanes.reduce((s, l) => s + (l.count ?? 0), 0) };
}

async function pinAndPop(db: SupabaseClient, now: number): Promise<PinAndPopHealth | null> {
  // Highest public id first: the pinhunt_id index makes this one cheap row.
  const { data, error } = await db.from("pins").select("pinhunt_id, created_at")
    .eq("catalogue_source", "pin_and_pop")
    .order("pinhunt_id", { ascending: false })
    .limit(1);
  if (error) throw new Error(error.message);
  const row = (data ?? [])[0] as { pinhunt_id: string; created_at: string } | undefined;
  if (!row) return null;
  const ageDays = (now - Date.parse(row.created_at)) / 86_400_000;
  return { highestPinhuntId: row.pinhunt_id, addedAt: row.created_at, health: ageDays > PINANDPOP_QUIET_DAYS ? "quiet" : "ok" };
}

export async function pipelineSummary(db: SupabaseClient, env: NodeJS.ProcessEnv = process.env, now = Date.now()): Promise<PipelineSummary> {
  const part = <T>(p: Promise<T>) => p.catch(() => null);
  const [seller, wait, pp] = await Promise.all([part(sellerRun(db, now)), part(waiting(db, env)), part(pinAndPop(db, now))]);
  return { seller, waiting: wait, pinAndPop: pp };
}
