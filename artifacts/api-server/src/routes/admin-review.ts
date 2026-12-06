/**
 * Admin review queue (#925): what every admin has to review, in one place.
 *
 *   GET /api/admin/review/summary        counts per lane, most urgent first
 *   GET /api/admin/review/:lane?cursor=  one page of cards for a lane
 *   GET /api/admin/review/:lane/confident  up to 12 cards to approve together
 *                                        (seller and board photos only, #928)
 *
 * Read-only: each card's actions keep using that source's existing route.
 *
 * Auth: a signed-in admin (profiles.is_admin). Plain admins see the
 * moderation lanes; the App Creator lanes (seller photos, board photos,
 * catalogue suggestions) are hidden from them and 404 if asked for, the
 * same rule as Admin home. Lanes whose tool is switched off are hidden too.
 *
 * Responses:
 *   200 summary { lanes: [{ key, label, count }], total }
 *       A lane whose count can't be read has count null; the others still show.
 *   200 lane    { lane, label, items: ReviewItem[], total, nextCursor }
 *   400 bad cursor or limit · 401 no or bad token · 403 not an admin
 *   404 unknown or hidden lane · 503 not configured · 500 anything else
 */
import { Router, type IRouter, type NextFunction, type Response } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requireUser, type AuthedRequest } from "../middlewares/auth";
import { logger } from "../lib/logger";
import { CONFIDENT_MAX, visibleLanes, type LaneKey } from "../services/adminReview/lanes";

const router: IRouter = Router();

export const DEFAULT_PAGE = 20;
export const MAX_PAGE = 50;
/** Paging stops here; a lane this long is reviewed in its own tool. */
const MAX_OFFSET = 5000;

interface ReviewRequest extends AuthedRequest {
  isAppCreator?: boolean;
}

let serviceClient: SupabaseClient | null = null;
function getServiceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  if (!serviceClient) {
    serviceClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  return serviceClient;
}

/** Tests: forget the cached client. */
export function resetAdminReviewClientForTests() {
  serviceClient = null;
}

async function requireAdmin(req: ReviewRequest, res: Response, next: NextFunction): Promise<void> {
  const db = getServiceClient();
  if (!db) {
    res.status(503).json({ error: "The review queue is temporarily unavailable." });
    return;
  }
  try {
    const { data, error } = await db.from("profiles").select("is_admin, is_app_creator").eq("id", req.userId!).maybeSingle();
    if (error) throw error;
    const p = data as { is_admin?: boolean; is_app_creator?: boolean } | null;
    if (!p?.is_admin) {
      res.status(403).json({ error: "Admin access required" });
      return;
    }
    req.isAppCreator = p.is_app_creator === true;
  } catch {
    logger.warn({ route: "admin.review" }, "admin check failed");
    res.status(500).json({ error: "Could not check your access. Try again." });
    return;
  }
  next();
}

/** Opaque cursor: the next offset. */
export function encodeCursor(offset: number): string {
  return Buffer.from(`o:${offset}`).toString("base64url");
}

export function decodeCursor(cursor: unknown): number | null {
  if (cursor === undefined || cursor === "") return 0;
  if (typeof cursor !== "string") return null;
  const m = /^o:(\d{1,6})$/.exec(Buffer.from(cursor, "base64url").toString());
  if (!m) return null;
  const n = Number(m[1]);
  return n <= MAX_OFFSET ? n : null;
}

router.get("/admin/review/summary", requireUser, requireAdmin, async (req: ReviewRequest, res) => {
  const db = getServiceClient()!;
  const lanes = await Promise.all(visibleLanes(req.isAppCreator === true).map(async (lane) => {
    try {
      return { key: lane.key, label: lane.label, count: await lane.count(db) as number | null };
    } catch (err) {
      logger.warn({ route: "admin.review.summary", lane: lane.key, err: err instanceof Error ? err.message : String(err) }, "lane count failed");
      return { key: lane.key, label: lane.label, count: null };
    }
  }));
  res.json({ lanes, total: lanes.reduce((sum, l) => sum + (l.count ?? 0), 0) });
});

router.get("/admin/review/:lane", requireUser, requireAdmin, async (req: ReviewRequest, res) => {
  const lane = visibleLanes(req.isAppCreator === true).find((l) => l.key === (req.params.lane as LaneKey));
  if (!lane) {
    res.status(404).json({ error: "No such review lane." });
    return;
  }
  const offset = decodeCursor(req.query.cursor);
  if (offset === null) {
    res.status(400).json({ error: "Bad cursor." });
    return;
  }
  const rawLimit = req.query.limit === undefined ? DEFAULT_PAGE : Number(req.query.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1) {
    res.status(400).json({ error: "Bad limit." });
    return;
  }
  const limit = Math.min(rawLimit, MAX_PAGE);
  try {
    const page = await lane.list(getServiceClient()!, offset, limit);
    const next = offset + page.items.length;
    res.json({
      lane: lane.key,
      label: lane.label,
      items: page.items,
      total: page.total,
      nextCursor: page.items.length === limit && next < page.total && next <= MAX_OFFSET ? encodeCursor(next) : null,
    });
  } catch (err) {
    logger.warn({ route: "admin.review.lane", lane: lane.key, err: err instanceof Error ? err.message : String(err) }, "lane read failed");
    res.status(500).json({ error: "Could not load this lane. Try again." });
  }
});

router.get("/admin/review/:lane/confident", requireUser, requireAdmin, async (req: ReviewRequest, res) => {
  const lane = visibleLanes(req.isAppCreator === true).find((l) => l.key === (req.params.lane as LaneKey));
  if (!lane?.confident) {
    res.status(404).json({ error: "This lane has no batch approval." });
    return;
  }
  try {
    res.json({ lane: lane.key, label: lane.label, items: await lane.confident(getServiceClient()!, CONFIDENT_MAX) });
  } catch (err) {
    logger.warn({ route: "admin.review.confident", lane: lane.key, err: err instanceof Error ? err.message : String(err) }, "confident read failed");
    res.status(500).json({ error: "Could not load confident matches. Try again." });
  }
});

export default router;
