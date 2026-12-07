/**
 * Admin home image pipeline card (#931): is the photo pipeline healthy?
 *
 *   GET /api/admin/pipeline/status
 *
 * App Creator only (the same rule as the seller photo and catalogue tools on
 * Admin home). Read-only, service role, no external calls.
 *
 * 200 {
 *   sellerNightly: { state: "ok"|"failed"|"quiet"|"never", lastPhotoAt, newPhotos24h, failedPhotos24h } | null
 *   matchesWaiting: number | null          photos waiting in the seller match lane
 *   pinAndPop: { state: "ok"|"attention"|"not_configured", pins, lastAddedAt, tokenConfigured } | null
 * }
 * A section that can't be read is null; the others still show.
 * 401 no or bad token · 403 not App Creator · 503 not configured
 *
 * The nightly job keeps its run log on the job host, not in the database, so
 * its health is read from what it leaves behind in seller_photos: when the
 * newest photo arrived, and how many arrived or failed in the last 24 h.
 */
import { Router, type IRouter, type NextFunction, type Response } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requireUser, type AuthedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { LANES } from "../services/adminReview/lanes";
import { PINANDPOP_SOURCE } from "../../scripts/lib/pinandpop.mjs";

const router: IRouter = Router();

const DAY_MS = 24 * 60 * 60 * 1000;
/** A nightly run is "quiet" once nothing has arrived for this long. */
const QUIET_AFTER_MS = 36 * 60 * 60 * 1000;

let serviceClient: SupabaseClient | null = null;
function getServiceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  serviceClient ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return serviceClient;
}

/** Tests: forget the cached client. */
export function resetPipelineStatusClientForTests() {
  serviceClient = null;
}

async function requireAppCreator(req: AuthedRequest, res: Response, next: NextFunction): Promise<void> {
  const db = getServiceClient();
  if (!db) {
    res.status(503).json({ error: "Pipeline status is temporarily unavailable." });
    return;
  }
  try {
    const { data, error } = await db.from("profiles").select("is_admin, is_app_creator").eq("id", req.userId!).maybeSingle();
    if (error) throw error;
    const p = data as { is_admin?: boolean; is_app_creator?: boolean } | null;
    if (!p?.is_admin || p.is_app_creator !== true) {
      res.status(403).json({ error: "App Creator access required" });
      return;
    }
  } catch {
    logger.warn({ route: "admin.pipeline.status" }, "access check failed");
    res.status(500).json({ error: "Could not check your access. Try again." });
    return;
  }
  next();
}

type CountRes = { count: number | null; error: { message: string } | null };
const countOf = (res: CountRes): number => {
  if (res.error) throw new Error(res.error.message);
  return res.count ?? 0;
};

export type NightlyState = "ok" | "failed" | "quiet" | "never";

export function nightlyState(o: { lastPhotoAt: string | null; newPhotos24h: number; failedPhotos24h: number }, now: number): NightlyState {
  if (!o.lastPhotoAt) return "never";
  if (o.failedPhotos24h > 0 && o.newPhotos24h === 0) return "failed";
  return now - Date.parse(o.lastPhotoAt) <= QUIET_AFTER_MS ? "ok" : "quiet";
}

async function sellerNightly(db: SupabaseClient, now: number) {
  const since = new Date(now - DAY_MS).toISOString();
  const [last, fresh, failed] = await Promise.all([
    db.from("seller_photos").select("created_at").order("created_at", { ascending: false }).limit(1),
    db.from("seller_photos").select("id", { count: "exact", head: true }).gte("created_at", since),
    db.from("seller_photos").select("id", { count: "exact", head: true }).not("error", "is", null).gte("updated_at", since),
  ]);
  if (last.error) throw new Error(last.error.message);
  const lastPhotoAt = (last.data as Array<{ created_at?: string }> | null)?.[0]?.created_at ?? null;
  const newPhotos24h = countOf(fresh);
  const failedPhotos24h = countOf(failed);
  return { state: nightlyState({ lastPhotoAt, newPhotos24h, failedPhotos24h }, now), lastPhotoAt, newPhotos24h, failedPhotos24h };
}

async function pinAndPop(db: SupabaseClient) {
  const tokenConfigured = Boolean(process.env.PINANDPOP_API_TOKEN);
  const [total, last] = await Promise.all([
    db.from("pins").select("id", { count: "exact", head: true }).eq("catalogue_source", PINANDPOP_SOURCE),
    db.from("pins").select("created_at").eq("catalogue_source", PINANDPOP_SOURCE).order("created_at", { ascending: false }).limit(1),
  ]);
  if (last.error) throw new Error(last.error.message);
  const pins = countOf(total);
  const lastAddedAt = (last.data as Array<{ created_at?: string }> | null)?.[0]?.created_at ?? null;
  const state = !tokenConfigured ? "not_configured" : pins > 0 ? "ok" : "attention";
  return { state, pins, lastAddedAt, tokenConfigured };
}

router.get("/admin/pipeline/status", requireUser, requireAppCreator, async (_req: AuthedRequest, res) => {
  const db = getServiceClient()!;
  const now = Date.now();
  const section = async <T>(name: string, run: () => Promise<T>): Promise<T | null> => {
    try {
      return await run();
    } catch (err) {
      logger.warn({ route: "admin.pipeline.status", section: name, err: err instanceof Error ? err.message : String(err) }, "pipeline status section failed");
      return null;
    }
  };
  const matchesLane = LANES.find((l) => l.key === "seller_matches")!;
  const [seller, matchesWaiting, pp] = await Promise.all([
    section("sellerNightly", () => sellerNightly(db, now)),
    section("matchesWaiting", () => matchesLane.count(db)),
    section("pinAndPop", () => pinAndPop(db)),
  ]);
  res.json({ sellerNightly: seller, matchesWaiting, pinAndPop: pp });
});

export default router;
