/**
 * Admin review queue (#925): one read-only view over every place an admin has
 * to review something, so the phone Review hub (#927) doesn't visit 8 screens.
 *
 * Each lane reads its existing table with the service role (the route has
 * already checked the caller is an admin) and returns cards in one shape.
 * Nothing here writes: approving, rejecting etc. keep using each source's
 * existing route or RPC, keyed by the card's `id` (and `context` ids).
 *
 * Lanes, most urgent first. Plain admins see the moderation lanes; the
 * App Creator lanes match Admin home (seller photos, board photos,
 * catalogue validation). Flag-gated tools are hidden while their flag is off.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { bulkApproveMinConfidence } from "../boardScan/rules";

export type LaneKey =
  | "reported_content"
  | "trade_problems"
  | "seller_matches"
  | "contributed_photos"
  | "board_photos"
  | "pin_submissions"
  | "catalogue_validation";

export interface ReviewPin {
  pinhuntId: string;
  title: string | null;
  imageUrl: string | null;
}

export interface ReviewItem {
  lane: LaneKey;
  /** The source row's id: what that lane's existing action route takes. */
  id: string;
  createdAt: string | null;
  /** One-line headline for the card. */
  title: string;
  /** Their photo (signed when the bucket is private; valid for an hour). */
  theirImageUrl: string | null;
  /** The matched or target catalogue pin, when there is one. */
  pin: ReviewPin | null;
  /** 0–1, when the source has one. */
  confidence: number | null;
  /** Where it came from, in words. */
  source: string;
  /** Lane-specific details (ids for actions, reasons, other suggestions). */
  context: Record<string, unknown>;
}

export interface LanePage {
  items: ReviewItem[];
  total: number;
}

export interface Lane {
  key: LaneKey;
  label: string;
  /** Only the App Creator sees it (matches Admin home). */
  creatorOnly: boolean;
  /** Off when its tool's feature flag is off. */
  enabled: (env: NodeJS.ProcessEnv) => boolean;
  count: (db: SupabaseClient) => Promise<number>;
  list: (db: SupabaseClient, offset: number, limit: number) => Promise<LanePage>;
  /**
   * #928: up to `limit` cards safe to approve together after a look at a
   * grid. Only seller and board photos have one; the server re-checks each
   * item when it's approved.
   */
  confident?: (db: SupabaseClient, limit: number) => Promise<ReviewItem[]>;
}

/** Most cards in a batch grid. */
export const CONFIDENT_MAX = 12;

/** Rows per request while reading a report table (reports are grouped in memory). */
export const REPORT_READ_PAGE = 1000;
const SIGNED_URL_SECONDS = 3600;

type Row = Record<string, unknown>;

function check<T>(res: { data: T | null; error: { message: string } | null; count?: number | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

async function headCount(query: PromiseLike<{ count: number | null; error: { message: string } | null }>): Promise<number> {
  const res = await query;
  if (res.error) throw new Error(res.error.message);
  return res.count ?? 0;
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);

/** Confidence as 0–1; some sources store a percentage. */
export function toUnit(v: unknown): number | null {
  const n = num(v);
  if (n === null) return null;
  const unit = n > 1 ? n / 100 : n;
  return Math.max(0, Math.min(1, unit));
}

/** Signed URLs for paths in a private bucket. A failure leaves them null. */
async function sign(db: SupabaseClient, bucket: string, paths: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(paths.filter((p): p is string => !!p))];
  const out = new Map<string, string>();
  if (!wanted.length) return out;
  const { data, error } = await db.storage.from(bucket).createSignedUrls(wanted, SIGNED_URL_SECONDS);
  if (error || !data) return out;
  for (const d of data as Array<{ path: string | null; signedUrl: string | null }>) {
    if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
  }
  return out;
}

async function pinsByPinhuntId(db: SupabaseClient, ids: Array<string | null>): Promise<Map<string, ReviewPin>> {
  const wanted = [...new Set(ids.filter((i): i is string => !!i))];
  const out = new Map<string, ReviewPin>();
  if (!wanted.length) return out;
  const rows = check<Row[]>(await db.from("pins").select("pinhunt_id, title, image_url").in("pinhunt_id", wanted));
  for (const r of rows ?? []) {
    out.set(String(r.pinhunt_id), { pinhuntId: String(r.pinhunt_id), title: str(r.title), imageUrl: str(r.image_url) });
  }
  return out;
}

async function pinsById(db: SupabaseClient, ids: Array<string | null>): Promise<Map<string, ReviewPin>> {
  const wanted = [...new Set(ids.filter((i): i is string => !!i))];
  const out = new Map<string, ReviewPin>();
  if (!wanted.length) return out;
  const rows = check<Row[]>(await db.from("pins").select("id, pinhunt_id, title, image_url").in("id", wanted));
  for (const r of rows ?? []) {
    out.set(String(r.id), { pinhuntId: String(r.pinhunt_id), title: str(r.title), imageUrl: str(r.image_url) });
  }
  return out;
}

async function usernames(db: SupabaseClient, ids: Array<string | null>): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((i): i is string => !!i))];
  const out = new Map<string, string>();
  if (!wanted.length) return out;
  const rows = check<Row[]>(await db.from("profiles").select("id, username").in("id", wanted));
  for (const r of rows ?? []) if (str(r.username)) out.set(String(r.id), String(r.username));
  return out;
}

/** Other suggestions on a card, trimmed to what the picker needs. */
function suggestions(candidates: unknown, idKey: string): Array<Record<string, unknown>> {
  if (!Array.isArray(candidates)) return [];
  return candidates.slice(0, 5).map((c: Row) => ({
    pinhuntId: str(c[idKey]),
    title: str(c.title),
    imageUrl: str(c.imageUrl),
    confidence: toUnit(c.confidence),
  })).filter((c) => c.pinhuntId);
}

// ─── 1. Reported content ────────────────────────────────────────────────────
// Posts and comments are grouped (one card per reported post or comment);
// user and message reports are one card each. Oldest report first.

interface ReportGroup { kind: "post" | "comment" | "message" | "user"; id: string; reasons: string[]; reportCount: number; firstAt: string; latestAt: string; row: Row }

/**
 * Every row of a report table, oldest first, read a page at a time so no
 * report is left out however many there are.
 *
 * Every row is an open report: there is no resolved state. Dismissing deletes
 * the report rows (dismissPostReports / dismissUserReport in the repository),
 * and removing a post, comment or message deletes its reports by cascade
 * (migrations 013, 015, 050; "an open report is a user_reports row", 072).
 * Community moderation reads the same tables the same way.
 */
async function readAllReports(db: SupabaseClient, table: string, cols: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += REPORT_READ_PAGE) {
    const res = await db.from(table).select(cols)
      .order("created_at", { ascending: true }).order("id", { ascending: true })
      .range(from, from + REPORT_READ_PAGE - 1);
    const page = check<Row[]>(res as unknown as { data: Row[] | null; error: { message: string } | null }) ?? [];
    rows.push(...page);
    if (page.length < REPORT_READ_PAGE) return rows;
  }
}

async function reportGroups(db: SupabaseClient): Promise<ReportGroup[]> {
  const [posts, comments, users] = await Promise.all([
    readAllReports(db, "post_reports", "id, post_id, reason, created_at"),
    readAllReports(db, "comment_reports", "id, comment_id, reason, created_at"),
    readAllReports(db, "user_reports", "id, reporter_id, reported_user_id, message_id, reason, created_at"),
  ]);
  const groups = new Map<string, ReportGroup>();
  const add = (kind: ReportGroup["kind"], id: string, r: Row) => {
    const key = `${kind}:${id}`;
    const at = String(r.created_at ?? "");
    const g = groups.get(key) ?? { kind, id, reasons: [], reportCount: 0, firstAt: at, latestAt: at, row: r };
    g.reportCount++;
    const reason = str(r.reason);
    if (reason && !g.reasons.includes(reason)) g.reasons.push(reason);
    if (at < g.firstAt) g.firstAt = at;
    if (at > g.latestAt) g.latestAt = at;
    groups.set(key, g);
  };
  for (const r of posts) add("post", String(r.post_id), r);
  for (const r of comments) add("comment", String(r.comment_id), r);
  for (const r of users) add(r.message_id ? "message" : "user", String(r.id), r);
  return [...groups.values()].sort((a, b) => a.firstAt.localeCompare(b.firstAt));
}

const reportedContent: Lane = {
  key: "reported_content",
  label: "Reported content",
  creatorOnly: false,
  enabled: () => true,
  count: async (db) => (await reportGroups(db)).length,
  list: async (db, offset, limit) => {
    const all = await reportGroups(db);
    const page = all.slice(offset, offset + limit);
    const postIds = page.filter((g) => g.kind === "post").map((g) => g.id);
    const commentIds = page.filter((g) => g.kind === "comment").map((g) => g.id);
    const [postRows, commentRows] = await Promise.all([
      postIds.length ? db.from("community_posts").select("id, author_id, body, photos").in("id", postIds) : Promise.resolve({ data: [], error: null }),
      commentIds.length ? db.from("post_comments").select("id, post_id, author_id, body").in("id", commentIds) : Promise.resolve({ data: [], error: null }),
    ]);
    const posts = new Map((check<Row[]>(postRows) ?? []).map((r) => [String(r.id), r]));
    const comments = new Map((check<Row[]>(commentRows) ?? []).map((r) => [String(r.id), r]));
    const names = await usernames(db, [
      ...[...posts.values()].map((p) => str(p.author_id)),
      ...[...comments.values()].map((c) => str(c.author_id)),
      ...page.map((g) => str(g.row.reported_user_id)),
    ]);
    const items: ReviewItem[] = page.map((g) => {
      const base = { reportCount: g.reportCount, reasons: g.reasons, latestReportAt: g.latestAt, kind: g.kind };
      if (g.kind === "post") {
        const p = posts.get(g.id);
        const images = Array.isArray(p?.photos) ? (p!.photos as unknown[]).filter((u): u is string => typeof u === "string") : [];
        return {
          lane: "reported_content", id: g.id, createdAt: g.firstAt,
          title: p ? `Post by @${names.get(String(p.author_id)) ?? "unknown"}` : "Post (deleted)",
          theirImageUrl: images.find((u) => u.startsWith("https://")) ?? null, pin: null, confidence: null, source: "Community post",
          context: { ...base, postId: g.id, text: str(p?.body) },
        };
      }
      if (g.kind === "comment") {
        const c = comments.get(g.id);
        return {
          lane: "reported_content", id: g.id, createdAt: g.firstAt,
          title: c ? `Comment by @${names.get(String(c.author_id)) ?? "unknown"}` : "Comment (deleted)",
          theirImageUrl: null, pin: null, confidence: null, source: "Community comment",
          context: { ...base, commentId: g.id, postId: str(c?.post_id), text: str(c?.body) },
        };
      }
      const who = names.get(String(g.row.reported_user_id));
      return {
        lane: "reported_content", id: g.id, createdAt: g.firstAt,
        title: g.kind === "message" ? `Message from @${who ?? "unknown"}` : `Collector @${who ?? "unknown"}`,
        theirImageUrl: null, pin: null, confidence: null,
        source: g.kind === "message" ? "Chat message" : "Collector report",
        context: { ...base, reportId: g.id, reportedUserId: str(g.row.reported_user_id), messageId: str(g.row.message_id) },
      };
    });
    return { items, total: all.length };
  },
};

// ─── 2. Trade problems ──────────────────────────────────────────────────────

const tradeProblems: Lane = {
  key: "trade_problems",
  label: "Trade problems",
  creatorOnly: false,
  enabled: () => true,
  count: (db) => headCount(db.from("trades").select("id", { count: "exact", head: true }).eq("status", "problem")),
  list: async (db, offset, limit) => {
    const res = await db.from("trades")
      .select("id, initiator_id, recipient_id, problem_reported_by, problem_reported_at, problem_reason, created_at", { count: "exact" })
      .eq("status", "problem")
      .order("problem_reported_at", { ascending: true, nullsFirst: false })
      .order("id", { ascending: true })
      .range(offset, offset + limit - 1);
    const rows = check<Row[]>(res) ?? [];
    const names = await usernames(db, rows.flatMap((r) => [str(r.initiator_id), str(r.recipient_id)]));
    const name = (id: unknown) => names.get(String(id)) ?? "unknown";
    return {
      total: res.count ?? rows.length,
      items: rows.map((r) => ({
        lane: "trade_problems", id: String(r.id), createdAt: str(r.problem_reported_at) ?? str(r.created_at),
        title: `Trade @${name(r.initiator_id)} ↔ @${name(r.recipient_id)}`,
        theirImageUrl: null, pin: null, confidence: null, source: "Trade",
        context: {
          tradeId: String(r.id),
          reason: str(r.problem_reason),
          reportedBy: r.problem_reported_by ? name(r.problem_reported_by) : null,
          reportedAt: str(r.problem_reported_at),
        },
      })),
    };
  },
};

// ─── 3. Seller photo matches (eBay seller pipeline) ─────────────────────────

const AWAITING_MATCH_REVIEW = ["suggested", "unmatched", "flagged"];
const BULK_BUCKET = "bulk-image-matcher";

const SELLER_COLUMNS = "id, batch_id, status, original_path, cleaned_path, candidates, top_confidence, match_band, match_verified, matched_pinhunt_id, description, created_at";

async function sellerCards(db: SupabaseClient, rows: Row[]): Promise<ReviewItem[]> {
  const batchIds = [...new Set(rows.map((r) => String(r.batch_id)))];
  const [batches, urls] = await Promise.all([
    batchIds.length
      ? db.from("bulk_image_batches").select("id, title, supplier_name").in("id", batchIds).then((r) => check<Row[]>(r) ?? [])
      : Promise.resolve([] as Row[]),
    sign(db, BULK_BUCKET, rows.map((r) => str(r.original_path))),
  ]);
  const batchById = new Map(batches.map((b) => [String(b.id), b]));
  const topId = (r: Row) => str(r.matched_pinhunt_id) ?? (Array.isArray(r.candidates) ? str((r.candidates[0] as Row)?.pinhuntId) : null);
  const pins = await pinsByPinhuntId(db, rows.map(topId));
  return rows.map((r) => {
    const b = batchById.get(String(r.batch_id));
    const pinId = topId(r);
    return {
      lane: "seller_matches", id: String(r.id), createdAt: str(r.created_at),
      title: pinId ? (pins.get(pinId)?.title ?? pinId) : "No match found",
      theirImageUrl: urls.get(String(r.original_path)) ?? null,
      pin: pinId ? (pins.get(pinId) ?? { pinhuntId: pinId, title: null, imageUrl: null }) : null,
      confidence: toUnit(r.top_confidence),
      source: str(b?.supplier_name) ? `Seller: ${b!.supplier_name}` : (str(b?.title) ?? "Bulk Image Matcher"),
      context: {
        batchId: String(r.batch_id), status: str(r.status), band: str(r.match_band), verified: r.match_verified === true,
        suggestions: suggestions(r.candidates, "pinhuntId"),
      },
    };
  });
}

/**
 * The same test as the matcher's "Confirm all confident" (confirm-confident):
 * still suggested, a picture-checked confident match, a top suggestion, and
 * not a group shot.
 */
export function sellerConfident(r: Row): boolean {
  const top = Array.isArray(r.candidates) ? str((r.candidates[0] as Row)?.pinhuntId) : null;
  const pinCount = num(((r.description ?? null) as Row | null)?.pinCount) ?? 1;
  return r.status === "suggested" && r.match_band === "confident" && r.match_verified === true && !!top && pinCount <= 1;
}

/** Rows per read while gathering the seller queue; ids per `in()` lookup. */
export const SELLER_READ_PAGE = 500;
const IN_CHUNK = 200;

async function chunked<T>(ids: string[], run: (part: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) out.push(...await run(ids.slice(i, i + IN_CHUNK)));
  return out;
}

/**
 * The seller photo queue, oldest first. Only photos the eBay seller
 * pipeline pulled through the API (a seller_photos row links to the item):
 * photos uploaded by hand into a Bulk Image Matcher batch are reviewed in
 * that batch instead. And only photos whose pin has no catalogue photo yet:
 * a pin that already has one doesn't need a seller photo. Photos with no
 * match yet stay, so they can still be matched with Different pin.
 * Nothing is changed or rejected: the rest stay in their batches.
 */
export async function sellerQueue(db: SupabaseClient, status: readonly string[] = AWAITING_MATCH_REVIEW): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += SELLER_READ_PAGE) {
    const page = check<Row[]>(await db.from("bulk_image_items").select(SELLER_COLUMNS)
      .in("status", [...status])
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + SELLER_READ_PAGE - 1)) ?? [];
    rows.push(...page);
    if (page.length < SELLER_READ_PAGE) break;
  }
  if (!rows.length) return rows;
  const links = await chunked(rows.map((r) => String(r.id)), async (part) =>
    check<Row[]>(await db.from("seller_photos").select("bulk_item_id").in("bulk_item_id", part)) ?? []);
  const fromEbay = new Set(links.map((l) => String(l.bulk_item_id)));
  const ebay = rows.filter((r) => fromEbay.has(String(r.id)));
  const topId = (r: Row) => str(r.matched_pinhunt_id) ?? (Array.isArray(r.candidates) ? str((r.candidates[0] as Row)?.pinhuntId) : null);
  const pinIds = [...new Set(ebay.map(topId).filter((i): i is string => !!i))];
  const pins = await chunked(pinIds, async (part) =>
    check<Row[]>(await db.from("pins").select("pinhunt_id, image_url").in("pinhunt_id", part)) ?? []);
  const hasPhoto = new Set(pins.filter((p) => str(p.image_url)).map((p) => String(p.pinhunt_id)));
  return ebay.filter((r) => { const id = topId(r); return !id || !hasPhoto.has(id); });
}

const sellerMatches: Lane = {
  key: "seller_matches",
  label: "Seller photo matches",
  creatorOnly: true,
  enabled: (env) => env.BULK_IMAGE_MATCHER_ENABLED === "true",
  count: async (db) => (await sellerQueue(db)).length,
  list: async (db, offset, limit) => {
    const rows = await sellerQueue(db);
    return { total: rows.length, items: await sellerCards(db, rows.slice(offset, offset + limit)) };
  },
  confident: async (db, limit) => {
    const rows = (await sellerQueue(db, ["suggested"])).filter(sellerConfident).slice(0, limit);
    return sellerCards(db, rows);
  },
};

// ─── 4. Contributed photos ──────────────────────────────────────────────────
// Board-scan approvals write their own pending row while publishing; those
// belong to the board lane, so they're left out here.

const CONTRIBUTED_BUCKET = "pin-contributed-images";
const notBoardScan = "source.is.null,source.neq.pinhunt_board_scan";

/**
 * A photo a collector sent from their own board scan (#923, #929):
 * services/boardScan/collector.ts sendCrop stores it at
 * `{userId}/{pinId}/board-{boardItemId}.jpg`. No other upload uses that name.
 */
export const COLLECTOR_BOARD_SEND = "%/board-%.jpg";
// Item ids are uuids (`board_scan_items.id`): any other name is not a send, and must
// never reach the lookup, where a non-uuid would fail the whole lane.
const BOARD_SEND_ITEM = /\/board-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jpg$/i;

/** The board pin a collector's sent photo came from, read from its file name. */
export function boardSendItemId(imageUrl: unknown): string | null {
  return typeof imageUrl === "string" ? (BOARD_SEND_ITEM.exec(imageUrl)?.[1] ?? null) : null;
}

/** Pending photos collectors sent in, oldest first (any source but the board bench). */
function pendingContributions(db: SupabaseClient, columns: string, opts?: { count?: "exact"; head?: boolean }) {
  return db.from("pin_images").select(columns, opts)
    .eq("status", "pending").not("uploaded_by", "is", null).or(notBoardScan);
}

/**
 * `withoutBoardSends`: leave out photos collectors sent from a board scan,
 * because the Board photos lane shows them with their board (#929). Only
 * when that lane is shown to this admin, so no photo goes missing.
 */
function contributedPhotosLane(withoutBoardSends: boolean): Lane {
  const pending = (db: SupabaseClient, columns: string, opts?: { count?: "exact"; head?: boolean }) => {
    const q = pendingContributions(db, columns, opts);
    return withoutBoardSends ? q.not("image_url", "like", COLLECTOR_BOARD_SEND) : q;
  };
  return {
    key: "contributed_photos",
    label: "Contributed photos",
    creatorOnly: false,
    enabled: () => true,
    count: (db) => headCount(pending(db, "id", { count: "exact", head: true })),
    list: async (db, offset, limit) => {
      const res = await pending(db, "id, pin_id, image_url, uploaded_by, proposal_reason, created_at", { count: "exact" })
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(offset, offset + limit - 1);
      const rows = (check<Row[]>(res as never) ?? []) as Row[];
      const [pins, urls, names] = await Promise.all([
        pinsById(db, rows.map((r) => str(r.pin_id))),
        sign(db, CONTRIBUTED_BUCKET, rows.map((r) => str(r.image_url))),
        usernames(db, rows.map((r) => str(r.uploaded_by))),
      ]);
      return {
        total: res.count ?? rows.length,
        items: rows.map((r) => {
          const pin = pins.get(String(r.pin_id)) ?? null;
          return {
            lane: "contributed_photos", id: String(r.id), createdAt: str(r.created_at),
            title: pin?.title ?? "Photo for a pin",
            theirImageUrl: urls.get(String(r.image_url)) ?? null,
            pin, confidence: null,
            source: `Collector @${names.get(String(r.uploaded_by)) ?? "unknown"}`,
            context: { pinHasPhoto: !!pin?.imageUrl, proposalReason: str(r.proposal_reason) },
          };
        }),
      };
    },
  };
}

const contributedPhotos = contributedPhotosLane(false);

// ─── 5. Board photos ────────────────────────────────────────────────────────
// Two kinds of card, collectors' first:
//  - a photo a collector sent from their own board scan (#929): a pending
//    contributed photo, shown with the whole board for context and reviewed
//    with the contributed-photo routes;
//  - a crop from one of our own (bench) board scans that is finished, whose
//    photo hasn't been approved or rejected and that wasn't excluded.
// Collectors' boards themselves never appear: only what they chose to send.

const BOARD_BUCKET = "board-scans";
const FINISHED_BOARDS = ["ready", "partial"];

function boardItemsQuery(db: SupabaseClient, columns: string, count?: "exact") {
  return db.from("board_scan_items")
    .select(columns, count ? { count } : undefined)
    .eq("image_review", "none")
    .neq("decision", "excluded")
    .eq("board_scans.mode", "catalogue_capture")
    .in("board_scans.status", FINISHED_BOARDS);
}

const BOARD_COLUMNS = "id, board_scan_id, crop_path, cleaned_path, candidates, suggested_pin_id, decided_pin_id, match_confidence, decision, cleanup_status, image_review, quality, pin_has_image, created_at, board_scans!inner(status, mode, title, contributor_name, permission_public_display)";

async function boardCards(db: SupabaseClient, rows: Row[]): Promise<ReviewItem[]> {
  const target = (r: Row) => str(r.decided_pin_id) ?? str(r.suggested_pin_id);
  const [pins, crops, cleaned] = await Promise.all([
    pinsByPinhuntId(db, rows.map(target)),
    sign(db, BOARD_BUCKET, rows.map((r) => str(r.crop_path))),
    sign(db, CONTRIBUTED_BUCKET, rows.map((r) => str(r.cleaned_path))),
  ]);
  return rows.map((r) => {
    const scan = (r.board_scans ?? {}) as Row;
    const pinId = target(r);
    return {
      lane: "board_photos", id: String(r.id), createdAt: str(r.created_at),
      title: pinId ? (pins.get(pinId)?.title ?? pinId) : "No match found",
      theirImageUrl: cleaned.get(String(r.cleaned_path)) ?? crops.get(String(r.crop_path)) ?? null,
      pin: pinId ? (pins.get(pinId) ?? { pinhuntId: pinId, title: null, imageUrl: null }) : null,
      confidence: toUnit(r.match_confidence),
      source: str(scan.contributor_name) ? `Board: ${scan.contributor_name}` : (str(scan.title) ?? "Board scan"),
      context: {
        boardScanId: String(r.board_scan_id), decision: str(r.decision), cleanupStatus: str(r.cleanup_status),
        cleaned: !!str(r.cleaned_path), publicDisplayAllowed: scan.permission_public_display === true,
        pinHasPhoto: r.pin_has_image === true,
        suggestions: suggestions(r.candidates, "pinId"),
      },
    };
  });
}

/**
 * Ready to publish from a grid look: the same gates as "approve all ready"
 * (public display, cleaned, a good crop, a pin with no photo), and either a
 * match a reviewer already confirmed or a score at the board's bulk-approve
 * threshold (BOARD_BULK_APPROVE_MIN_CONFIDENCE, default 80). The grid look
 * is the confirmation for the second kind.
 */
export function boardConfident(r: Row, minConfidence = bulkApproveMinConfidence()): boolean {
  const scan = (r.board_scans ?? {}) as Row;
  const target = str(r.decided_pin_id) ?? str(r.suggested_pin_id);
  const quality = (r.quality ?? null) as Row | null;
  const reviewed = r.decision === "confirmed" || r.decision === "corrected";
  const score = num(r.match_confidence) ?? 0;
  return scan.permission_public_display === true && r.decision !== "excluded" && r.image_review === "none" &&
    r.cleanup_status === "done" && !!str(r.cleaned_path) && r.pin_has_image !== true && quality?.suitable === true &&
    !!target && (reviewed || (r.decision === "undecided" && score >= minConfidence));
}

const SEND_COLUMNS = "id, pin_id, image_url, uploaded_by, created_at";

/** Collectors' sent photos as Board photos cards, each with its board when the board still exists. */
async function boardSendCards(db: SupabaseClient, rows: Row[]): Promise<ReviewItem[]> {
  const itemIds = [...new Set(rows.map((r) => boardSendItemId(r.image_url)).filter((i): i is string => !!i))];
  const boardRows = itemIds.length
    ? ((check<Row[]>(await db.from("board_scan_items")
      .select("id, board_scan_id, pin_image_id, match_confidence, board_scans!inner(mode, image_path)")
      .in("id", itemIds)
      .eq("board_scans.mode", "collector") as never) ?? []) as Row[])
    : [];
  // Only the board pin that really sent this photo (pin_image_id) gives context.
  const boardFor = new Map<string, Row>();
  for (const b of boardRows) if (str(b.pin_image_id)) boardFor.set(String(b.pin_image_id), b);
  const boardPath = (b: Row | undefined) => str(((b?.board_scans ?? {}) as Row).image_path);
  const [pins, urls, names, boards] = await Promise.all([
    pinsById(db, rows.map((r) => str(r.pin_id))),
    sign(db, CONTRIBUTED_BUCKET, rows.map((r) => str(r.image_url))),
    usernames(db, rows.map((r) => str(r.uploaded_by))),
    sign(db, BOARD_BUCKET, rows.map((r) => boardPath(boardFor.get(String(r.id))))),
  ]);
  return rows.map((r) => {
    const pin = pins.get(String(r.pin_id)) ?? null;
    const board = boardFor.get(String(r.id));
    const path = boardPath(board);
    return {
      lane: "board_photos", id: String(r.id), createdAt: str(r.created_at),
      title: pin?.title ?? "Photo for a pin",
      theirImageUrl: urls.get(String(r.image_url)) ?? null,
      pin,
      confidence: board ? toUnit(board.match_confidence) : null,
      source: `Board: @${names.get(String(r.uploaded_by)) ?? "unknown"}`,
      context: {
        kind: "collector_sent",
        pinHasPhoto: !!pin?.imageUrl,
        boardImageUrl: path ? (boards.get(path) ?? null) : null,
        boardScanId: board ? String(board.board_scan_id) : null,
        boardItemId: board ? String(board.id) : null,
      },
    };
  });
}

const boardSendsQuery = (db: SupabaseClient, columns: string, opts?: { count?: "exact"; head?: boolean }) =>
  pendingContributions(db, columns, opts).like("image_url", COLLECTOR_BOARD_SEND);

async function benchConfident(db: SupabaseClient, limit: number): Promise<ReviewItem[]> {
  const res = await boardItemsQuery(db, BOARD_COLUMNS)
    .eq("cleanup_status", "done")
    .not("cleaned_path", "is", null)
    .eq("pin_has_image", false)
    .eq("board_scans.permission_public_display", true)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(limit * 4);
  const rows = ((check<Row[]>(res as never) ?? []) as Row[]).filter((r) => boardConfident(r));
  // One photo per pin in a batch: the first crop wins.
  const seen = new Set<string>();
  const picked = rows.filter((r) => {
    const t = str(r.decided_pin_id) ?? str(r.suggested_pin_id);
    if (!t || seen.has(t)) return false;
    seen.add(t);
    return true;
  }).slice(0, limit);
  return boardCards(db, picked);
}

/**
 * `bench`: include crops from our own board scans (BOARD_SCAN_ENABLED).
 * Collectors' sent photos come first, then bench crops; a page can span both.
 */
function boardPhotosLane(bench: boolean): Lane {
  return {
    key: "board_photos",
    label: "Board photos",
    creatorOnly: true,
    enabled: (env) => env.BOARD_SCAN_ENABLED === "true" || env.BOARD_SCAN_COLLECTOR_ENABLED === "true",
    count: async (db) => {
      const sends = await headCount(boardSendsQuery(db, "id", { count: "exact", head: true }));
      if (!bench) return sends;
      const res = await boardItemsQuery(db, "id, board_scans!inner(status)", "exact").limit(1);
      if (res.error) throw new Error(res.error.message);
      return sends + (res.count ?? 0);
    },
    list: async (db, offset, limit) => {
      const sendTotal = await headCount(boardSendsQuery(db, "id", { count: "exact", head: true }));
      const items: ReviewItem[] = [];
      if (offset < sendTotal) {
        const res = await boardSendsQuery(db, SEND_COLUMNS)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(offset, Math.min(sendTotal, offset + limit) - 1);
        items.push(...await boardSendCards(db, (check<Row[]>(res as never) ?? []) as Row[]));
      }
      if (!bench) return { total: sendTotal, items };
      const from = Math.max(0, offset - sendTotal);
      const room = limit - items.length;
      const res = await boardItemsQuery(db, BOARD_COLUMNS, "exact")
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + Math.max(room, 1) - 1);
      const rows = room > 0 ? ((check<Row[]>(res as never) ?? []) as Row[]) : [];
      if (res.error) throw new Error(res.error.message);
      items.push(...await boardCards(db, rows));
      return { total: sendTotal + (res.count ?? rows.length), items };
    },
    // #928 batch approval: bench crops only (a collector's photo is never batch-approved).
    ...(bench ? { confident: benchConfident } : {}),
  };
}

const boardPhotos = boardPhotosLane(true);

// ─── 6. Pin submissions ─────────────────────────────────────────────────────

const SUBMISSION_BUCKET = "pin-submissions";
const AWAITING_SUBMISSION_REVIEW = ["submitted", "under_review"];

const pinSubmissions: Lane = {
  key: "pin_submissions",
  label: "Pin submissions",
  creatorOnly: false,
  enabled: () => true,
  count: (db) => headCount(db.from("pin_submissions").select("id", { count: "exact", head: true }).in("status", AWAITING_SUBMISSION_REVIEW)),
  list: async (db, offset, limit) => {
    const res = await db.from("pin_submissions")
      .select("id, submitted_by, status, proposed_name, brand, series_name, front_image_path, ai_identification, source, created_at", { count: "exact" })
      .in("status", AWAITING_SUBMISSION_REVIEW)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + limit - 1);
    const rows = check<Row[]>(res) ?? [];
    const [urls, names] = await Promise.all([
      sign(db, SUBMISSION_BUCKET, rows.map((r) => str(r.front_image_path))),
      usernames(db, rows.map((r) => str(r.submitted_by))),
    ]);
    return {
      total: res.count ?? rows.length,
      items: rows.map((r) => {
        const ai = (r.ai_identification ?? null) as Row | null;
        return {
          lane: "pin_submissions", id: String(r.id), createdAt: str(r.created_at),
          title: str(r.proposed_name) ?? "Untitled pin",
          theirImageUrl: urls.get(String(r.front_image_path)) ?? null,
          pin: null,
          confidence: ai ? toUnit(ai.confidence) : null,
          source: r.source === "authorised_seller" ? "Authorised seller" : `Collector @${names.get(String(r.submitted_by)) ?? "unknown"}`,
          context: { status: str(r.status), brand: str(r.brand), series: str(r.series_name) },
        };
      }),
    };
  },
};

// ─── 7. Catalogue validation suggestions ────────────────────────────────────

const catalogueValidation: Lane = {
  key: "catalogue_validation",
  label: "Catalogue suggestions",
  creatorOnly: true,
  enabled: () => true,
  count: (db) => headCount(db.from("pin_ebay_validations").select("id", { count: "exact", head: true }).eq("admin_status", "pending")),
  list: async (db, offset, limit) => {
    const res = await db.from("pin_ebay_validations")
      .select("id, run_id, pinhunt_id, validation_status, confidence_score, best_ebay_title, best_ebay_url, best_ebay_image_url, suggested_name, validation_flags, suspected_duplicate_pin_id, pin_snapshot, created_at", { count: "exact" })
      .eq("admin_status", "pending")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + limit - 1);
    const rows = check<Row[]>(res) ?? [];
    return {
      total: res.count ?? rows.length,
      items: rows.map((r) => {
        const snap = (r.pin_snapshot ?? {}) as Row;
        return {
          lane: "catalogue_validation", id: String(r.id), createdAt: str(r.created_at),
          title: str(snap.title) ?? str(r.pinhunt_id) ?? "Catalogue pin",
          theirImageUrl: str(r.best_ebay_image_url),
          pin: str(r.pinhunt_id) ? { pinhuntId: String(r.pinhunt_id), title: str(snap.title), imageUrl: str(snap.imageUrl) } : null,
          confidence: toUnit(r.confidence_score),
          source: "eBay check",
          context: {
            runId: str(r.run_id), validationStatus: str(r.validation_status), ebayTitle: str(r.best_ebay_title),
            ebayUrl: str(r.best_ebay_url), suggestedName: str(r.suggested_name),
            flags: Array.isArray(r.validation_flags) ? r.validation_flags : [],
            suspectedDuplicatePinId: str(r.suspected_duplicate_pin_id),
          },
        };
      }),
    };
  },
};

/** Every lane, most urgent first. */
export const LANES: readonly Lane[] = [
  reportedContent,
  tradeProblems,
  sellerMatches,
  contributedPhotos,
  boardPhotos,
  pinSubmissions,
  catalogueValidation,
];

/** The lanes this admin may see, in order. */
export function visibleLanes(isAppCreator: boolean, env: NodeJS.ProcessEnv = process.env): Lane[] {
  const shown = LANES.filter((l) => (isAppCreator || !l.creatorOnly) && l.enabled(env));
  // #929: when this admin sees Board photos, collectors' sent board photos are
  // there (with their board) and not also in Contributed photos.
  const boardShown = shown.some((l) => l.key === "board_photos");
  return shown.map((l) => {
    if (l.key === "contributed_photos" && boardShown) return contributedPhotosLane(true);
    if (l.key === "board_photos") return boardPhotosLane(env.BOARD_SCAN_ENABLED === "true");
    return l;
  });
}
