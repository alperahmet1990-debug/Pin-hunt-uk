import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReviewDb } from "../services/adminReview/fakeReviewDb.test-helper";

// GET /api/admin/review/summary and /api/admin/review/:lane (#925).
// Supabase is an in-memory fake; nothing here writes.

const ADMIN = "a0000000-0000-4000-8000-000000000001";
const CREATOR = "a0000000-0000-4000-8000-000000000002";
const USER = "a0000000-0000-4000-8000-000000000003";

const state = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import("../services/adminReview/fakeReviewDb.test-helper").createReviewDb> }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: async (token: string) => {
        const id = { "admin-token": "a0000000-0000-4000-8000-000000000001", "creator-token": "a0000000-0000-4000-8000-000000000002", "user-token": "a0000000-0000-4000-8000-000000000003" }[token];
        return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: "invalid JWT" } };
      },
    },
    from: (table: string) => state.db.from(table),
    get storage() { return state.db.storage; },
  }),
}));

import app from "../app";
import { encodeCursor, MAX_PAGE } from "./admin-review";
import { boardSendItemId, REPORT_READ_PAGE } from "../services/adminReview/lanes";

const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString();

function world() {
  return {
    profiles: [
      { id: ADMIN, is_admin: true, is_app_creator: false, username: "mod" },
      { id: CREATOR, is_admin: true, is_app_creator: true, username: "creator" },
      { id: USER, is_admin: false, is_app_creator: false, username: "sam" },
    ],
    pins: [
      { id: "pin-1", pinhunt_id: "PHUK-1", title: "Kuzco", image_url: null },
      { id: "pin-2", pinhunt_id: "PHUK-2", title: "Maleficent", image_url: "https://cdn.test/2.jpg" },
    ],
    post_reports: [
      { post_id: "post-1", reason: "spam", created_at: at(5) },
      { post_id: "post-1", reason: "rude", created_at: at(9) },
    ],
    comment_reports: [{ comment_id: "c-1", reason: "rude", created_at: at(3) }],
    user_reports: [{ id: "ur-1", reporter_id: ADMIN, reported_user_id: USER, message_id: "m-1", reason: "scam", created_at: at(7) }],
    community_posts: [{ id: "post-1", author_id: USER, body: "Selling pins", photos: ["https://cdn.test/p.jpg"] }],
    post_comments: [{ id: "c-1", post_id: "post-1", author_id: USER, body: "rude words" }],
    trades: [
      { id: "t-1", status: "problem", initiator_id: USER, recipient_id: ADMIN, problem_reported_by: USER, problem_reported_at: at(2), problem_reason: "Never arrived", created_at: at(1) },
      { id: "t-2", status: "completed", initiator_id: USER, recipient_id: ADMIN },
    ],
    bulk_image_items: [
      { id: "b-1", batch_id: "batch-1", status: "suggested", original_path: "batch-1/a.jpg", candidates: [{ pinhuntId: "PHUK-1", title: "Kuzco", confidence: 0.9 }], top_confidence: 0.9, matched_pinhunt_id: null, created_at: at(1) },
      { id: "b-2", batch_id: "batch-1", status: "published", original_path: "batch-1/b.jpg", created_at: at(2) },
    ],
    bulk_image_batches: [{ id: "batch-1", title: "Dream499 Nov", supplier_name: "Dream499" }],
    // Items the eBay seller pipeline pulled through the API.
    seller_photos: [{ id: "sp-1", bulk_item_id: "b-1" }, { id: "sp-2", bulk_item_id: "b-2" }],
    pin_images: [
      { id: "img-1", pin_id: "pin-2", image_url: "user/x.jpg", uploaded_by: USER, status: "pending", source: null, created_at: at(4) },
      { id: "img-2", pin_id: "pin-1", image_url: "board/y.jpg", uploaded_by: CREATOR, status: "pending", source: "pinhunt_board_scan", created_at: at(5) },
      { id: "img-3", pin_id: "pin-1", image_url: "user/z.jpg", uploaded_by: USER, status: "approved", source: null, created_at: at(6) },
      { id: "img-4", pin_id: "pin-1", image_url: "https://pinandpop.test/1.jpg", uploaded_by: null, status: "pending", source: "pinandpop", created_at: at(6) },
    ],
    board_scan_items: [
      { id: "bi-1", board_scan_id: "bs-1", crop_path: "bs-1/1.jpg", cleaned_path: null, suggested_pin_id: "PHUK-1", decided_pin_id: null, match_confidence: 72, decision: "undecided", image_review: "none", created_at: at(1), board_scans: { status: "ready", mode: "catalogue_capture", contributor_name: "Alicia", permission_public_display: true } },
      { id: "bi-2", board_scan_id: "bs-1", crop_path: "bs-1/2.jpg", decision: "excluded", image_review: "none", created_at: at(2), board_scans: { status: "ready", mode: "catalogue_capture" } },
      { id: "bi-3", board_scan_id: "bs-2", crop_path: "bs-2/1.jpg", decision: "undecided", image_review: "none", created_at: at(3), board_scans: { status: "matching", mode: "catalogue_capture" } },
    ],
    pin_submissions: Array.from({ length: 25 }, (_, i) => ({
      id: `s-${String(i).padStart(2, "0")}`, submitted_by: USER, status: i === 24 ? "approved" : i % 2 ? "under_review" : "submitted",
      proposed_name: `Pin ${i}`, front_image_path: `sub/${i}.jpg`, source: "user", created_at: at(10 + i),
    })),
    pin_ebay_validations: [
      { id: "v-1", pinhunt_id: "PHUK-2", admin_status: "pending", confidence_score: 64, pin_snapshot: { title: "Maleficent" }, created_at: at(1) },
      { id: "v-2", pinhunt_id: "PHUK-1", admin_status: "approved", created_at: at(2) },
    ],
  };
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
  vi.stubEnv("BULK_IMAGE_MATCHER_ENABLED", "true");
  vi.stubEnv("BOARD_SCAN_ENABLED", "true");
  state.db = createReviewDb(world());
});
afterEach(() => vi.unstubAllEnvs());

const get = (path: string, token = "admin-token") => request(app).get(path).set("Authorization", `Bearer ${token}`);

describe("admin review queue: access", () => {
  it("needs a signed-in admin", async () => {
    expect((await request(app).get("/api/admin/review/summary")).status).toBe(401);
    expect((await get("/api/admin/review/summary", "bad-token")).status).toBe(401);
    expect((await get("/api/admin/review/summary", "user-token")).status).toBe(403);
    expect((await get("/api/admin/review/pin_submissions", "user-token")).status).toBe(403);
  });

  it("plain admins see only the moderation lanes, most urgent first", async () => {
    const res = await get("/api/admin/review/summary");
    expect(res.status).toBe(200);
    expect(res.body.lanes.map((l: { key: string }) => l.key)).toEqual(["reported_content", "trade_problems", "contributed_photos", "pin_submissions"]);
  });

  it("the App Creator sees every lane", async () => {
    const res = await get("/api/admin/review/summary", "creator-token");
    expect(res.body.lanes.map((l: { key: string }) => l.key)).toEqual([
      "reported_content", "trade_problems", "seller_matches", "contributed_photos", "board_photos", "pin_submissions", "catalogue_validation",
    ]);
  });

  it("a plain admin asking for an App Creator lane gets 404, not its items", async () => {
    for (const lane of ["seller_matches", "board_photos", "catalogue_validation"]) {
      const res = await get(`/api/admin/review/${lane}`);
      expect(res.status).toBe(404);
      expect(res.body.items).toBeUndefined();
    }
    expect((await get("/api/admin/review/nonsense", "creator-token")).status).toBe(404);
  });

  it("hides tools whose feature flag is off", async () => {
    vi.stubEnv("BULK_IMAGE_MATCHER_ENABLED", "false");
    vi.stubEnv("BOARD_SCAN_ENABLED", "");
    const keys = (await get("/api/admin/review/summary", "creator-token")).body.lanes.map((l: { key: string }) => l.key);
    expect(keys).not.toContain("seller_matches");
    expect(keys).not.toContain("board_photos");
    expect((await get("/api/admin/review/board_photos", "creator-token")).status).toBe(404);
  });
});

describe("admin review queue: counts", () => {
  it("counts only what is waiting for review in each lane", async () => {
    const res = await get("/api/admin/review/summary", "creator-token");
    const counts = Object.fromEntries(res.body.lanes.map((l: { key: string; count: number }) => [l.key, l.count]));
    expect(counts).toEqual({
      reported_content: 3,      // one post (2 reports), one comment, one message
      trade_problems: 1,
      seller_matches: 1,        // published items are done
      contributed_photos: 1,    // not board-scan rows, not approved, not Pin & Pop
      board_photos: 1,          // not excluded, board finished
      pin_submissions: 24,      // submitted + under review
      catalogue_validation: 1,
    });
    expect(res.body.total).toBe(32);
  });

  it("a dismissed report or removed post leaves the reported content lane", async () => {
    // Dismissing deletes the report rows, and removing a post deletes its
    // reports by cascade: whatever rows remain are the open reports.
    const w = world();
    w.post_reports = [];
    state.db = createReviewDb(w);
    const res = await get("/api/admin/review/summary");
    expect(res.body.lanes.find((l: { key: string }) => l.key === "reported_content").count).toBe(2);
  });

  it("counts every open report, however many, and keeps the newest", async () => {
    const w = world();
    const extra = REPORT_READ_PAGE * 2 + 5;
    w.post_reports = [
      ...w.post_reports,
      ...Array.from({ length: extra }, (_, i) => ({ post_id: `post-x${i}`, reason: "spam", created_at: at(100 + i) })),
    ];
    state.db = createReviewDb(w);
    const res = await get("/api/admin/review/summary");
    expect(res.body.lanes.find((l: { key: string }) => l.key === "reported_content").count).toBe(3 + extra);
    const last = await get(`/api/admin/review/reported_content?limit=1&cursor=${encodeCursor(3 + extra - 1)}`);
    expect(last.body.items[0].id).toBe(`post-x${extra - 1}`);
  });

  it("one lane failing shows as null and doesn't hide the others", async () => {
    state.db = createReviewDb(world(), { failTables: ["trades"] });
    const res = await get("/api/admin/review/summary");
    expect(res.status).toBe(200);
    const trades = res.body.lanes.find((l: { key: string }) => l.key === "trade_problems");
    expect(trades.count).toBeNull();
    expect(res.body.lanes.find((l: { key: string }) => l.key === "pin_submissions").count).toBe(24);
  });
});

describe("admin review queue: paging", () => {
  it("pages oldest first with an opaque cursor until the lane runs out", async () => {
    const first = await get("/api/admin/review/pin_submissions");
    expect(first.status).toBe(200);
    expect(first.body.items).toHaveLength(20);
    expect(first.body.total).toBe(24);
    expect(first.body.items[0].id).toBe("s-00");
    expect(first.body.nextCursor).toEqual(expect.any(String));
    const second = await get(`/api/admin/review/pin_submissions?cursor=${first.body.nextCursor}`);
    expect(second.body.items.map((i: { id: string }) => i.id)).toEqual(["s-20", "s-21", "s-22", "s-23"]);
    expect(second.body.nextCursor).toBeNull();
  });

  it("honours a smaller limit and caps a large one", async () => {
    const small = await get("/api/admin/review/pin_submissions?limit=5");
    expect(small.body.items).toHaveLength(5);
    const w = world();
    w.pin_submissions = Array.from({ length: MAX_PAGE + 10 }, (_, i) => ({
      ...w.pin_submissions[0], id: `s-${String(i).padStart(3, "0")}`, status: "submitted", created_at: at(10 + i),
    }));
    state.db = createReviewDb(w);
    const big = await get("/api/admin/review/pin_submissions?limit=500");
    expect(big.body.items).toHaveLength(MAX_PAGE);
    expect(big.body.total).toBe(MAX_PAGE + 10);
    expect(big.body.nextCursor).toEqual(expect.any(String));
    const rest = await get(`/api/admin/review/pin_submissions?limit=500&cursor=${big.body.nextCursor}`);
    expect(rest.body.items).toHaveLength(10);
    expect(rest.body.nextCursor).toBeNull();
  });

  it("rejects a bad cursor or limit", async () => {
    expect((await get("/api/admin/review/pin_submissions?cursor=nope")).status).toBe(400);
    expect((await get(`/api/admin/review/pin_submissions?cursor=${encodeCursor(999999)}`)).status).toBe(400);
    expect((await get("/api/admin/review/pin_submissions?limit=0")).status).toBe(400);
    expect((await get("/api/admin/review/pin_submissions?limit=abc")).status).toBe(400);
  });

  it("groups reports per post and pages the groups", async () => {
    const res = await get("/api/admin/review/reported_content?limit=2");
    expect(res.body.total).toBe(3);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["c-1", "post-1"]);
    expect(res.body.items[1].context).toMatchObject({ kind: "post", reportCount: 2, reasons: ["spam", "rude"], text: "Selling pins" });
    const rest = await get(`/api/admin/review/reported_content?limit=2&cursor=${res.body.nextCursor}`);
    expect(rest.body.items[0]).toMatchObject({ id: "ur-1", source: "Chat message", context: { messageId: "m-1" } });
  });
});

describe("admin review queue: cards", () => {
  it("a contributed photo has their signed photo, our pin and the collector", async () => {
    const res = await get("/api/admin/review/contributed_photos");
    expect(res.body.items).toEqual([expect.objectContaining({
      id: "img-1", title: "Maleficent",
      theirImageUrl: "https://signed.test/pin-contributed-images/user/x.jpg",
      pin: { pinhuntId: "PHUK-2", title: "Maleficent", imageUrl: "https://cdn.test/2.jpg" },
      source: "Collector @sam",
      context: expect.objectContaining({ pinHasPhoto: true }),
    })]);
  });

  it("a seller match has the seller, confidence and suggestions", async () => {
    const res = await get("/api/admin/review/seller_matches", "creator-token");
    expect(res.body.items[0]).toMatchObject({
      id: "b-1", title: "Kuzco", confidence: 0.9, source: "Seller: Dream499",
      theirImageUrl: "https://signed.test/bulk-image-matcher/batch-1/a.jpg",
      pin: { pinhuntId: "PHUK-1", title: "Kuzco" },
      context: { batchId: "batch-1", suggestions: [{ pinhuntId: "PHUK-1", confidence: 0.9 }] },
    });
  });

  it("board photos and catalogue suggestions put percentages on a 0–1 scale", async () => {
    const board = await get("/api/admin/review/board_photos", "creator-token");
    expect(board.body.items[0]).toMatchObject({ id: "bi-1", confidence: 0.72, source: "Board: Alicia", theirImageUrl: "https://signed.test/board-scans/bs-1/1.jpg" });
    const val = await get("/api/admin/review/catalogue_validation", "creator-token");
    expect(val.body.items[0]).toMatchObject({ id: "v-1", confidence: 0.64, title: "Maleficent", pin: { pinhuntId: "PHUK-2" } });
  });

  it("a trade problem names both collectors and the reason", async () => {
    const res = await get("/api/admin/review/trade_problems");
    expect(res.body.items[0]).toMatchObject({ id: "t-1", title: "Trade @sam ↔ @mod", context: { reason: "Never arrived", reportedBy: "sam" } });
  });

  it("is read-only: no writes reach the database", async () => {
    const db = state.db as unknown as { from: (t: string) => Record<string, unknown> };
    const writes: string[] = [];
    const real = db.from;
    db.from = (t: string) => {
      const q = real(t);
      for (const m of ["insert", "update", "upsert", "delete"]) q[m] = () => { writes.push(`${t}.${m}`); throw new Error("write"); };
      return q;
    };
    for (const lane of ["reported_content", "trade_problems", "seller_matches", "contributed_photos", "board_photos", "pin_submissions", "catalogue_validation"]) {
      expect((await get(`/api/admin/review/${lane}`, "creator-token")).status).toBe(200);
    }
    expect(writes).toEqual([]);
  });
});

describe("admin review queue: seller photos are eBay pipeline photos for pins without a photo", () => {
  const item = (id: string, pinhuntId: string | null, over: Record<string, unknown> = {}) => ({
    id, batch_id: "batch-1", status: "suggested", original_path: `batch-1/${id}.jpg`, match_band: "confident", match_verified: true,
    candidates: pinhuntId ? [{ pinhuntId, title: "x", confidence: 0.96 }] : [], top_confidence: 0.96, description: { pinCount: 1 },
    matched_pinhunt_id: null, created_at: at(20), ...over,
  });

  function queueWorld() {
    const w = world();
    (w.bulk_image_items as Record<string, unknown>[]).push(
      item("ebay-no-photo", "PHUK-1"),
      item("ebay-has-photo", "PHUK-2"),
      item("ebay-matched-has-photo", "PHUK-1", { matched_pinhunt_id: "PHUK-2", status: "flagged" }),
      item("ebay-no-match", null, { status: "unmatched" }),
      item("hand-upload", "PHUK-1"),
    );
    (w.seller_photos as Record<string, unknown>[]).push(
      ...["ebay-no-photo", "ebay-has-photo", "ebay-matched-has-photo", "ebay-no-match"].map((id) => ({ id: `sp-${id}`, bulk_item_id: id })),
    );
    return w;
  }

  it("lists only eBay photos whose pin has no photo yet, and unmatched ones", async () => {
    state.db = createReviewDb(queueWorld());
    const res = await get("/api/admin/review/seller_matches", "creator-token");
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["b-1", "ebay-no-match", "ebay-no-photo"]);
    expect(res.body.total).toBe(3);
    const summary = await get("/api/admin/review/summary", "creator-token");
    expect(summary.body.lanes.find((l: { key: string }) => l.key === "seller_matches").count).toBe(3);
  });

  it("an item linked from several seller photos is listed once", async () => {
    const w = queueWorld();
    (w.seller_photos as Record<string, unknown>[]).push({ id: "sp-dup", bulk_item_id: "ebay-no-photo" });
    state.db = createReviewDb(w);
    const res = await get("/api/admin/review/seller_matches", "creator-token");
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["b-1", "ebay-no-match", "ebay-no-photo"]);
  });

  it("the batch grid follows the same rule", async () => {
    state.db = createReviewDb(queueWorld());
    const res = await get("/api/admin/review/seller_matches/confident", "creator-token");
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["ebay-no-photo"]);
  });

  it("pages through the whole queue", async () => {
    const w = world();
    const many = Array.from({ length: 1203 }, (_, i) => item(`e-${String(i).padStart(4, "0")}`, "PHUK-1"));
    (w.bulk_image_items as Record<string, unknown>[]).push(...many);
    (w.seller_photos as Record<string, unknown>[]).push(...many.map((m) => ({ id: `sp-${m.id}`, bulk_item_id: m.id })));
    state.db = createReviewDb(w);
    const summary = await get("/api/admin/review/summary", "creator-token");
    expect(summary.body.lanes.find((l: { key: string }) => l.key === "seller_matches").count).toBe(1204);
  });
});

describe("admin review queue: confident matches for a batch (#928)", () => {
  const conf = (id: string, over: Record<string, unknown> = {}) => ({
    id, batch_id: "batch-1", status: "suggested", original_path: `batch-1/${id}.jpg`, match_band: "confident", match_verified: true,
    candidates: [{ pinhuntId: "PHUK-1", title: "Kuzco", confidence: 0.96 }], top_confidence: 0.96, description: { pinCount: 1 }, created_at: at(20), ...over,
  });
  const crop = (id: string, over: Record<string, unknown> = {}) => ({
    id, board_scan_id: "bs-1", crop_path: `bs-1/${id}.jpg`, cleaned_path: `clean/${id}.jpg`, cleanup_status: "done", suggested_pin_id: `PIN-${id}`,
    decided_pin_id: null, match_confidence: 90, decision: "undecided", image_review: "none", pin_has_image: false, quality: { suitable: true }, created_at: at(30),
    board_scans: { status: "ready", mode: "catalogue_capture", contributor_name: "Alicia", permission_public_display: true }, ...over,
  });

  it("offers only picture-checked confident seller matches of one pin, at most 12", async () => {
    const w = world();
    (w.bulk_image_items as Record<string, unknown>[]).push(
      ...Array.from({ length: 14 }, (_, i) => conf(`ok-${String(i).padStart(2, "0")}`)),
      conf("unverified", { match_verified: false }),
      conf("possible", { match_band: "possible" }),
      conf("group", { description: { pinCount: 3 } }),
      conf("flagged", { status: "flagged" }),
      conf("no-top", { candidates: [] }),
    );
    (w.seller_photos as Record<string, unknown>[]).push(
      ...(w.bulk_image_items as Array<{ id: string }>).map((i) => ({ id: `sp-${i.id}`, bulk_item_id: i.id })),
    );
    state.db = createReviewDb(w);
    const res = await get("/api/admin/review/seller_matches/confident", "creator-token");
    expect(res.status).toBe(200);
    const ids = res.body.items.map((i: { id: string }) => i.id);
    expect(ids).toHaveLength(12);
    expect(ids.every((id: string) => id.startsWith("ok-"))).toBe(true);
    expect(res.body.items[0]).toMatchObject({ context: { batchId: "batch-1" }, pin: { pinhuntId: "PHUK-1" } });
  });

  it("offers board crops that are cleaned, allowed, good and either confirmed or above the threshold, one per pin", async () => {
    const w = world();
    (w.board_scan_items as Record<string, unknown>[]).push(
      crop("high"),
      crop("confirmed-low", { match_confidence: 40, decision: "confirmed" }),
      crop("low", { match_confidence: 60 }),
      crop("not-cleaned", { cleanup_status: "skipped", cleaned_path: null }),
      crop("no-permission", { board_scans: { status: "ready", mode: "catalogue_capture", permission_public_display: false } }),
      crop("bad-crop", { quality: { suitable: false } }),
      crop("has-photo", { pin_has_image: true }),
      crop("excluded", { decision: "excluded" }),
      crop("dup", { suggested_pin_id: "PIN-high", created_at: at(31) }),
    );
    state.db = createReviewDb(w);
    const res = await get("/api/admin/review/board_photos/confident", "creator-token");
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["confirmed-low", "high"]);
    expect(res.body.items.find((i: { id: string }) => i.id === "high")).toMatchObject({ confidence: 0.9, theirImageUrl: "https://signed.test/pin-contributed-images/clean/high.jpg" });
  });

  it("is only for seller and board photos, and only for the App Creator", async () => {
    expect((await get("/api/admin/review/contributed_photos/confident")).status).toBe(404);
    expect((await get("/api/admin/review/seller_matches/confident")).status).toBe(404);
    expect((await get("/api/admin/review/seller_matches/confident", "user-token")).status).toBe(403);
  });
});

// #929: photos collectors send from their own board scans.
describe("admin review queue: collectors' board photos", () => {
  const CI1 = "0b1d5e2a-7c1f-4c3e-9a51-3f0e6d1c0a01";
  const CI3 = "0b1d5e2a-7c1f-4c3e-9a51-3f0e6d1c0a03";
  const SENT = `${USER}/PHUK-2/board-${CI1}.jpg`;

  it("reads the board item only from a uuid file name, so an odd name can't break the board lookup", () => {
    expect(boardSendItemId(SENT)).toBe(CI1);
    expect(boardSendItemId(`${USER}/PHUK-1/board-gone.jpg`)).toBeNull();
    expect(boardSendItemId(`${USER}/PHUK-1/board-${CI1}x.jpg`)).toBeNull();
    expect(boardSendItemId(`${USER}/PHUK-1/board-${CI1}/extra.jpg`)).toBeNull();
    expect(boardSendItemId(null)).toBeNull();
  });
  function withCollectorBoard() {
    const w = world();
    (w.pin_images as Record<string, unknown>[]).push(
      // Sent from board cb-1 (item CI1), still waiting.
      { id: "img-sent", pin_id: "pin-2", image_url: SENT, uploaded_by: USER, status: "pending", source: null, created_at: at(8) },
      // Sent from a board that has since been deleted (30-day retention).
      { id: "img-old", pin_id: "pin-1", image_url: `${USER}/PHUK-1/board-gone.jpg`, uploaded_by: USER, status: "pending", source: null, created_at: at(7) },
      // Already reviewed: not waiting.
      { id: "img-done", pin_id: "pin-1", image_url: `${USER}/PHUK-1/board-${CI3}.jpg`, uploaded_by: USER, status: "approved", source: null, created_at: at(9) },
    );
    (w.board_scan_items as Record<string, unknown>[]).push(
      { id: CI1, board_scan_id: "cb-1", crop_path: "cb-1/crops/ci-1.jpg", pin_image_id: "img-sent", match_confidence: 88, decision: "undecided", image_review: "none", created_at: at(0),
        board_scans: { status: "ready", mode: "collector", image_path: "cb-1/board.jpg", permission_public_display: false } },
      // Not sent: the collector kept it to themselves.
      { id: "ci-2", board_scan_id: "cb-1", crop_path: "cb-1/crops/ci-2.jpg", pin_image_id: null, match_confidence: 95, decision: "undecided", image_review: "none", created_at: at(0),
        board_scans: { status: "ready", mode: "collector", image_path: "cb-1/board.jpg", permission_public_display: false } },
    );
    return w;
  }

  it("a collector's unsent board pins never reach the queue; only the photos they sent, first, with their board", async () => {
    state.db = createReviewDb(withCollectorBoard());
    const res = await get("/api/admin/review/board_photos", "creator-token");
    expect(res.status).toBe(200);
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["img-old", "img-sent", "bi-1"]);
    expect(res.body.total).toBe(3);
    expect(res.body.items[1]).toMatchObject({
      lane: "board_photos", title: "Maleficent", confidence: 0.88, source: "Board: @sam",
      theirImageUrl: `https://signed.test/pin-contributed-images/${SENT}`,
      pin: { pinhuntId: "PHUK-2" },
      context: { kind: "collector_sent", boardImageUrl: "https://signed.test/board-scans/cb-1/board.jpg", boardScanId: "cb-1", boardItemId: CI1, pinHasPhoto: true },
    });
    // A board that is gone: still reviewed here, without the board.
    expect(res.body.items[0]).toMatchObject({ id: "img-old", confidence: null, context: { kind: "collector_sent", boardImageUrl: null, boardScanId: null } });
  });

  it("the App Creator sees them in Board photos and not also in Contributed photos", async () => {
    state.db = createReviewDb(withCollectorBoard());
    const counts = Object.fromEntries((await get("/api/admin/review/summary", "creator-token")).body.lanes.map((l: { key: string; count: number }) => [l.key, l.count]));
    expect(counts.board_photos).toBe(3);
    expect(counts.contributed_photos).toBe(1);
    const contributed = await get("/api/admin/review/contributed_photos", "creator-token");
    expect(contributed.body.items.map((i: { id: string }) => i.id)).toEqual(["img-1"]);
  });

  it("an admin without the Board photos lane still gets them in Contributed photos", async () => {
    state.db = createReviewDb(withCollectorBoard());
    const plain = await get("/api/admin/review/contributed_photos");
    expect(plain.body.items.map((i: { id: string }) => i.id)).toEqual(["img-1", "img-old", "img-sent"]);
    vi.stubEnv("BOARD_SCAN_ENABLED", "");
    const creator = await get("/api/admin/review/contributed_photos", "creator-token");
    expect(creator.body.items.map((i: { id: string }) => i.id)).toEqual(["img-1", "img-old", "img-sent"]);
  });

  it("with only collector scanning on, Board photos holds just the sent photos", async () => {
    vi.stubEnv("BOARD_SCAN_ENABLED", "");
    vi.stubEnv("BOARD_SCAN_COLLECTOR_ENABLED", "true");
    state.db = createReviewDb(withCollectorBoard());
    const res = await get("/api/admin/review/board_photos", "creator-token");
    expect(res.body.items.map((i: { id: string }) => i.id)).toEqual(["img-old", "img-sent"]);
    expect(res.body.total).toBe(2);
    expect((await get("/api/admin/review/board_photos/confident", "creator-token")).status).toBe(404);
  });

  it("pages run across the sent photos and then the bench crops", async () => {
    state.db = createReviewDb(withCollectorBoard());
    const first = await get("/api/admin/review/board_photos?limit=2", "creator-token");
    expect(first.body.items.map((i: { id: string }) => i.id)).toEqual(["img-old", "img-sent"]);
    const second = await get(`/api/admin/review/board_photos?limit=2&cursor=${encodeURIComponent(first.body.nextCursor)}`, "creator-token");
    expect(second.body.items.map((i: { id: string }) => i.id)).toEqual(["bi-1"]);
    expect(second.body.nextCursor).toBeNull();
  });

  it("a collector's photo is never offered for batch approval", async () => {
    state.db = createReviewDb(withCollectorBoard());
    const res = await get("/api/admin/review/board_photos/confident", "creator-token");
    expect(res.body.items.map((i: { id: string }) => i.id)).not.toContain("img-sent");
    expect(res.body.items.map((i: { id: string }) => i.id)).not.toContain("ci-2");
  });
});
