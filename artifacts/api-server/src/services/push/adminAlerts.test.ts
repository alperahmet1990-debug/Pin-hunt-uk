import { afterEach, describe, expect, it, vi } from "vitest";
import {
  boardBatchPush,
  checkBoardBatch,
  checkReviewQueue,
  FIRST_BATCH_WINDOW_MS,
  queuePushes,
  startAdminAlerts,
  ukDay,
  type AdminAlertStore,
  type AdminPush,
  type FinishedBoard,
} from "./adminAlerts";

// #930: one push per dropped batch of boards (never per board), and one a
// day when the review queue passes 25.

const NOW = Date.parse("2026-12-08T10:00:00Z");
const ADMIN = "a0000000-0000-4000-8000-000000000001";
const CREATOR = "c0000000-0000-4000-8000-000000000002";
const board = (id: string, status = "ready", createdAt = "2026-12-08T09:00:00Z"): FinishedBoard => ({ id, status, createdAt });

class FakeStore implements AdminAlertStore {
  boards = new Map<string, { id: string; createdBy: string; mode: string }>();
  processing = 0;
  lastPush: string | null = null;
  finished: FinishedBoard[] = [];
  sinceAsked: string | null = null;
  pins = { found: 0, matched: 0 };
  adminList = [{ id: ADMIN, isAppCreator: false }, { id: CREATOR, isAppCreator: true }];
  totals = { appCreator: 0, admin: 0 };
  queued: AdminPush[] = [];
  keys = new Set<string>();
  async admins() { return this.adminList; }
  async board(id: string) { return this.boards.get(id) ?? null; }
  async processingBoards() { return this.processing; }
  async lastBatchPushAt() { return this.lastPush; }
  async finishedBoardsSince(_u: string, since: string) { this.sinceAsked = since; return this.finished; }
  async pinCounts() { return this.pins; }
  async queueTotals() { return this.totals; }
  async queue(p: AdminPush) {
    if (this.keys.has(p.dedupeKey)) return; // on conflict do nothing
    this.keys.add(p.dedupeKey);
    this.queued.push(p);
  }
}

describe("board batch push", () => {
  it("one push for the whole batch, with what was found", () => {
    expect(boardBatchPush(ADMIN, [board("b1"), board("b2", "partial"), board("b3")], { found: 84, matched: 61 })).toEqual({
      recipientId: ADMIN,
      title: "3 boards matched",
      body: "84 pins found, 61 matched. Ready to review.",
      data: { screen: "admin-review", lane: "board_photos" },
      dedupeKey: `boards-done:${ADMIN}:b3`,
    });
  });

  it("says when boards failed, and when all of them did", () => {
    expect(boardBatchPush(ADMIN, [board("b1"), board("b2", "failed")], { found: 1, matched: 1 }).body)
      .toBe("1 pin found, 1 matched. 1 board failed. Ready to review.");
    expect(boardBatchPush(ADMIN, [board("b1", "failed")], { found: 0, matched: 0 })).toMatchObject({
      title: "1 board couldn't be read", body: "1 board failed. Open Board Scans to try again.",
    });
  });

  it("never to an uploader who is no longer an admin", async () => {
    const store = new FakeStore();
    store.boards.set("b1", { id: "b1", createdBy: ADMIN, mode: "catalogue_capture" });
    store.finished = [board("b1")];
    store.adminList = [{ id: CREATOR, isAppCreator: true }];
    expect(await checkBoardBatch(store, "b1", NOW)).toBeNull();
    expect(store.queued).toEqual([]);
  });

  it("waits while any board of the batch is still processing", async () => {
    const store = new FakeStore();
    store.boards.set("b1", { id: "b1", createdBy: ADMIN, mode: "catalogue_capture" });
    store.processing = 2;
    store.finished = [board("b1")];
    expect(await checkBoardBatch(store, "b1", NOW)).toBeNull();
    expect(store.queued).toEqual([]);
  });

  it("the last board of the batch sends one push; a second check sends nothing more", async () => {
    const store = new FakeStore();
    store.boards.set("b3", { id: "b3", createdBy: ADMIN, mode: "catalogue_capture" });
    store.finished = [board("b1"), board("b2"), board("b3", "ready", "2026-12-08T09:05:00Z")];
    store.pins = { found: 20, matched: 15 };
    await checkBoardBatch(store, "b3", NOW);
    await checkBoardBatch(store, "b3", NOW);
    expect(store.queued).toHaveLength(1);
    expect(store.queued[0]).toMatchObject({ recipientId: ADMIN, title: "3 boards matched" });
  });

  it("only boards uploaded since the last batch push count; the first time, the last day", async () => {
    const store = new FakeStore();
    store.boards.set("b1", { id: "b1", createdBy: ADMIN, mode: "catalogue_capture" });
    store.finished = [board("b1")];
    await checkBoardBatch(store, "b1", NOW);
    expect(store.sinceAsked).toBe(new Date(NOW - FIRST_BATCH_WINDOW_MS).toISOString());
    store.lastPush = "2026-12-08T08:00:00Z";
    store.keys.clear();
    await checkBoardBatch(store, "b1", NOW);
    expect(store.sinceAsked).toBe("2026-12-08T08:00:00Z");
  });

  it("never for a collector's board, a missing board, or nothing new", async () => {
    const store = new FakeStore();
    store.boards.set("c1", { id: "c1", createdBy: "collector", mode: "collector" });
    store.boards.set("b1", { id: "b1", createdBy: ADMIN, mode: "catalogue_capture" });
    expect(await checkBoardBatch(store, "c1", NOW)).toBeNull();
    expect(await checkBoardBatch(store, "gone", NOW)).toBeNull();
    expect(await checkBoardBatch(store, "b1", NOW)).toBeNull(); // no finished boards
    expect(store.queued).toEqual([]);
  });
});

describe("review queue push", () => {
  it("over 25 only, counted by what each person can see", () => {
    const admins = [{ id: ADMIN, isAppCreator: false }, { id: CREATOR, isAppCreator: true }];
    expect(queuePushes(admins, { appCreator: 30, admin: 25 }, NOW).map((p) => [p.recipientId, p.body]))
      .toEqual([[CREATOR, "30 items are waiting for review."]]);
    expect(queuePushes(admins, { appCreator: 26, admin: 26 }, NOW)).toHaveLength(2);
    expect(queuePushes(admins, { appCreator: 25, admin: 25 }, NOW)).toEqual([]);
  });

  it("at most once a UK day per person", async () => {
    const store = new FakeStore();
    store.totals = { appCreator: 40, admin: 40 };
    await checkReviewQueue(store, NOW);
    await checkReviewQueue(store, NOW + 3 * 60 * 60 * 1000);
    expect(store.queued).toHaveLength(2);
    expect(store.queued[0].dedupeKey).toBe(`review-queue:2026-12-08:${ADMIN}`);
    await checkReviewQueue(store, Date.parse("2026-12-09T00:30:00Z"));
    expect(store.queued).toHaveLength(4);
  });

  it("the day is the UK's: 23:30 UTC in summer is already the next day", () => {
    expect(ukDay(Date.parse("2026-07-01T23:30:00Z"))).toBe("2026-07-02");
    expect(ukDay(Date.parse("2026-12-01T23:30:00Z"))).toBe("2026-12-01");
  });
});

describe("startAdminAlerts", () => {
  afterEach(() => vi.useRealTimers());

  it("does nothing unless PUSH_NOTIFICATIONS_ENABLED=true", () => {
    let made = 0;
    const a = startAdminAlerts({ info: () => {} }, () => { made += 1; return new FakeStore(); }, {});
    a.onBoardFinished("b1");
    a.stop();
    expect(made).toBe(0);
  });

  it("checks a finished board after it settles, so a drop isn't split by upload gaps", async () => {
    vi.useFakeTimers();
    const store = new FakeStore();
    store.boards.set("b1", { id: "b1", createdBy: ADMIN, mode: "catalogue_capture" });
    store.finished = [board("b1")];
    const a = startAdminAlerts({ info: () => {} }, () => store, { PUSH_NOTIFICATIONS_ENABLED: "true" }, { settleMs: 60_000, queueCheckMs: 10_000_000 });
    a.onBoardFinished("b1");
    await vi.advanceTimersByTimeAsync(59_000);
    expect(store.queued).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.queued).toHaveLength(1);
    a.stop();
  });

  it("one timer per uploader: each finished board restarts it, and collector boards start none", async () => {
    vi.useFakeTimers();
    const store = new FakeStore();
    for (const id of ["b1", "b2"]) store.boards.set(id, { id, createdBy: ADMIN, mode: "catalogue_capture" });
    for (let i = 0; i < 50; i++) store.boards.set(`c${i}`, { id: `c${i}`, createdBy: CREATOR, mode: "collector" });
    store.finished = [board("b1"), board("b2", "ready", "2026-12-08T09:01:00Z")];
    let checks = 0;
    const realBoard = store.board.bind(store);
    store.board = async (id: string) => { checks += 1; return realBoard(id); };
    const logged: object[] = [];
    const a = startAdminAlerts({ info: (o) => { logged.push(o); } }, () => store, { PUSH_NOTIFICATIONS_ENABLED: "true" }, { settleMs: 60_000, queueCheckMs: 10_000_000 });
    a.onBoardFinished("b1");
    for (let i = 0; i < 50; i++) a.onBoardFinished(`c${i}`);
    await vi.advanceTimersByTimeAsync(40_000);
    a.onBoardFinished("b2"); // restarts the uploader's timer
    await vi.advanceTimersByTimeAsync(40_000);
    expect(store.queued).toEqual([]);
    await vi.advanceTimersByTimeAsync(25_000);
    expect(store.queued).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(1); // only the daily queue check is left
    expect(checks).toBe(53); // one lookup per finished board, plus the batch check's own
    expect(logged).toContainEqual({ push: "2 boards matched" });
    a.stop();
  });
});
