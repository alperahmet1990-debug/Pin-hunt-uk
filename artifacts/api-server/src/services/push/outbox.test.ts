import { beforeEach, describe, expect, it } from "vitest";
import {
  BATCH,
  checkReceipts,
  drainOutbox,
  MAX_ATTEMPTS,
  planPushes,
  RECEIPT_DELAY_MS,
  resetPushWorkerForTests,
  STALE_MS,
  startPushWorker,
  type BlockRow,
  type OutboxRow,
  type PushStore,
  type TokenRow,
} from "./outbox";
import { EXPO_RECEIPTS_URL, EXPO_SEND_URL, EXPO_TOKEN_RE, SEND_CHUNK, sendExpoMessages, type FetchLike } from "./expo";

// Push notifications (#34): payloads, who gets them, and what happens to
// blocked pairs, dead devices and failed sends. No network: Expo is faked.

const NOW = Date.parse("2026-12-08T10:00:00Z");
const ALICE = "a1111111-1111-4111-8111-111111111111";
const BOB = "b2222222-2222-4222-8222-222222222222";
const CARA = "c3333333-3333-4333-8333-333333333333";
const tok = (n: string) => `ExponentPushToken[${n.padEnd(22, "x")}]`;

const row = (id: number, o: Partial<OutboxRow> = {}): OutboxRow => ({
  id, recipient_id: BOB, actor_id: ALICE, kind: "message", title: "Alice", body: "Still got the Stitch?",
  data: { conversationId: "conv-1" }, created_at: new Date(NOW - 5_000).toISOString(), attempts: 0, ...o,
});

describe("planPushes: payloads and recipients", () => {
  it("one message per device of the recipient, with where to open on tap", () => {
    const plan = planPushes([row(1)], [{ user_id: BOB, token: tok("b1") }, { user_id: BOB, token: tok("b2") }, { user_id: ALICE, token: tok("a1") }], [], NOW);
    expect(plan.messages).toEqual([
      { to: tok("b1"), title: "Alice", body: "Still got the Stitch?", data: { conversationId: "conv-1", kind: "message" }, sound: "default", priority: "high", channelId: "default" },
      { to: tok("b2"), title: "Alice", body: "Still got the Stitch?", data: { conversationId: "conv-1", kind: "message" }, sound: "default", priority: "high", channelId: "default" },
    ]);
    expect(plan.rowOf).toEqual([1, 1]);
    expect(plan.skipped).toEqual([]);
  });

  it("never to the sender, and never across a block in either direction", () => {
    const blocks: BlockRow[] = [{ blocker_id: BOB, blocked_id: ALICE }];
    const plan = planPushes([row(1), row(2, { recipient_id: ALICE, actor_id: BOB })], [{ user_id: BOB, token: tok("b1") }, { user_id: ALICE, token: tok("a1") }], blocks, NOW);
    expect(plan.messages).toEqual([]);
    expect(plan.skipped).toEqual([{ id: 1, note: "blocked" }, { id: 2, note: "blocked" }]);
  });

  it("a block between other people doesn't stop it", () => {
    const plan = planPushes([row(1)], [{ user_id: BOB, token: tok("b1") }], [{ blocker_id: BOB, blocked_id: CARA }], NOW);
    expect(plan.messages).toHaveLength(1);
  });

  it("an admin's trade step (no actor) still reaches the collector", () => {
    const plan = planPushes([row(1, { actor_id: null, kind: "trade", title: "Trade update", body: "Your trade is complete.", data: { tradeId: "t1" } })],
      [{ user_id: BOB, token: tok("b1") }], [{ blocker_id: BOB, blocked_id: ALICE }], NOW);
    expect(plan.messages[0]).toMatchObject({ title: "Trade update", data: { tradeId: "t1", kind: "trade" } });
  });

  it("no devices, or too old to be useful: marked, not sent", () => {
    const plan = planPushes([row(1), row(2, { recipient_id: CARA }), row(3, { created_at: new Date(NOW - STALE_MS - 1).toISOString() })],
      [{ user_id: BOB, token: tok("b1") }], [], NOW);
    expect(plan.rowOf).toEqual([1]);
    expect(plan.skipped).toEqual([{ id: 2, note: "no_devices" }, { id: 3, note: "stale" }]);
  });

  it("the same token twice is sent once", () => {
    const plan = planPushes([row(1)], [{ user_id: BOB, token: tok("b1") }, { user_id: BOB, token: tok("b1") }], [], NOW);
    expect(plan.messages).toHaveLength(1);
  });
});

// ── The worker against a fake store and a fake Expo ──────────────────────────

class FakeStore implements PushStore {
  rows: OutboxRow[] = [];
  tokens: TokenRow[] = [];
  blocks: BlockRow[] = [];
  sent: Array<{ ids: number[]; note: string | null }> = [];
  failed: Array<{ id: number; attempts: number; giveUp: boolean }> = [];
  deletedTokens: string[] = [];
  purged: string[] = [];
  unsentLimit = 0;
  async unsent(limit: number) { this.unsentLimit = limit; return this.rows; }
  async tokensFor(ids: string[]) { return this.tokens.filter((t) => ids.includes(t.user_id)); }
  async blocksAmong(ids: string[]) { return this.blocks.filter((b) => ids.includes(b.blocker_id) && ids.includes(b.blocked_id)); }
  async markSent(ids: number[], note: string | null) { this.sent.push({ ids, note }); }
  async markFailed(id: number, attempts: number, _e: string, giveUp: boolean) { this.failed.push({ id, attempts, giveUp }); }
  async deleteTokens(t: string[]) { this.deletedTokens.push(...t); }
  async purgeSent(before: string) { this.purged.push(before); }
}

function fakeExpo(answer: (url: string, body: unknown) => { status?: number; json: unknown }) {
  const calls: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
  const fn: FetchLike = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, headers: init.headers });
    const a = answer(url, body);
    return { ok: (a.status ?? 200) < 400, status: a.status ?? 200, json: async () => a.json };
  };
  return { fn, calls };
}

describe("drainOutbox", () => {
  let store: FakeStore;
  beforeEach(() => {
    store = new FakeStore();
    resetPushWorkerForTests();
  });

  it("sends, marks the rows sent, and reads a batch at a time", async () => {
    store.rows = [row(1), row(2, { recipient_id: CARA, body: "Deal!" })];
    store.tokens = [{ user_id: BOB, token: tok("b1") }, { user_id: CARA, token: tok("c1") }];
    const expo = fakeExpo((_u, body) => ({ json: { data: (body as unknown[]).map((_, i) => ({ status: "ok", id: `t${i}` })) } }));
    const r = await drainOutbox(store, expo.fn, NOW);
    expect(r).toEqual({ sent: 2, skipped: 0, failed: 0, tokensRemoved: 0 });
    expect(store.unsentLimit).toBe(BATCH);
    expect(expo.calls[0].url).toBe(EXPO_SEND_URL);
    expect((expo.calls[0].body as Array<{ to: string }>).map((m) => m.to)).toEqual([tok("b1"), tok("c1")]);
    expect(store.sent).toEqual([{ ids: [1, 2], note: null }]);
  });

  it("removes a device Expo says is no longer registered", async () => {
    store.rows = [row(1)];
    store.tokens = [{ user_id: BOB, token: tok("b1") }, { user_id: BOB, token: tok("b2") }];
    const expo = fakeExpo(() => ({ json: { data: [{ status: "ok", id: "t1" }, { status: "error", details: { error: "DeviceNotRegistered" } }] } }));
    const r = await drainOutbox(store, expo.fn, NOW);
    expect(store.deletedTokens).toEqual([tok("b2")]);
    expect(r.tokensRemoved).toBe(1);
  });

  it("a blocked pair is marked and never sent", async () => {
    store.rows = [row(1)];
    store.tokens = [{ user_id: BOB, token: tok("b1") }];
    store.blocks = [{ blocker_id: BOB, blocked_id: ALICE }];
    const expo = fakeExpo(() => ({ json: { data: [] } }));
    await drainOutbox(store, expo.fn, NOW);
    expect(expo.calls).toEqual([]);
    expect(store.sent).toEqual([{ ids: [1], note: "blocked" }]);
  });

  it("a failed send is retried, then given up after MAX_ATTEMPTS", async () => {
    store.rows = [row(1, { attempts: 0 }), row(2, { attempts: MAX_ATTEMPTS - 1 })];
    store.tokens = [{ user_id: BOB, token: tok("b1") }];
    const expo = fakeExpo(() => ({ status: 503, json: {} }));
    const r = await drainOutbox(store, expo.fn, NOW);
    expect(r.failed).toBe(2);
    expect(store.failed).toEqual([{ id: 1, attempts: 1, giveUp: false }, { id: 2, attempts: MAX_ATTEMPTS, giveUp: true }]);
    expect(store.sent).toEqual([]);
  });

  it("checks receipts after 15 minutes and removes dead devices", async () => {
    store.rows = [row(1)];
    store.tokens = [{ user_id: BOB, token: tok("b1") }];
    const expo = fakeExpo((url) => url === EXPO_SEND_URL
      ? { json: { data: [{ status: "ok", id: "ticket-1" }] } }
      : { json: { data: { "ticket-1": { status: "error", details: { error: "DeviceNotRegistered" } } } } });
    await drainOutbox(store, expo.fn, NOW);
    expect(await checkReceipts(store, expo.fn, NOW + 60_000)).toBe(0); // not ready yet
    expect(await checkReceipts(store, expo.fn, NOW + RECEIPT_DELAY_MS)).toBe(1);
    expect(expo.calls.at(-1)).toMatchObject({ url: EXPO_RECEIPTS_URL, body: { ids: ["ticket-1"] } });
    expect(store.deletedTokens).toEqual([tok("b1")]);
    expect(await checkReceipts(store, expo.fn, NOW + RECEIPT_DELAY_MS * 2)).toBe(0); // read once
  });
});

describe("Expo client", () => {
  it("sends in chunks of 100 and the access token only when set", async () => {
    const msgs = Array.from({ length: SEND_CHUNK + 1 }, (_, i) => ({ to: tok(`d${i}`), title: "t", body: "b", data: {}, sound: "default" as const, priority: "high" as const, channelId: "default" as const }));
    const expo = fakeExpo((_u, body) => ({ json: { data: (body as unknown[]).map(() => ({ status: "ok", id: "x" })) } }));
    await sendExpoMessages(msgs, expo.fn, {});
    expect(expo.calls.map((c) => (c.body as unknown[]).length)).toEqual([100, 1]);
    expect(expo.calls[0].headers.Authorization).toBeUndefined();
    await sendExpoMessages(msgs.slice(0, 1), expo.fn, { EXPO_ACCESS_TOKEN: "secret" });
    expect(expo.calls.at(-1)!.headers.Authorization).toBe("Bearer secret");
  });

  it("an answer that doesn't match the messages is an error, not a silent success", async () => {
    const expo = fakeExpo(() => ({ json: { data: [] } }));
    await expect(sendExpoMessages([{ to: tok("a"), title: "t", body: "b", data: {}, sound: "default", priority: "high", channelId: "default" }], expo.fn, {}))
      .rejects.toThrow(/unexpected/);
  });

  it("accepts only Expo push tokens", () => {
    expect(EXPO_TOKEN_RE.test(tok("abc"))).toBe(true);
    expect(EXPO_TOKEN_RE.test("ExpoPushToken[abcdefghijklmnop]")).toBe(true);
    expect(EXPO_TOKEN_RE.test("not-a-token")).toBe(false);
    expect(EXPO_TOKEN_RE.test("ExponentPushToken[short]")).toBe(false);
    expect(EXPO_TOKEN_RE.test(`ExponentPushToken[${"a".repeat(30)}]<script>`)).toBe(false);
  });
});

describe("startPushWorker", () => {
  it("does nothing unless PUSH_NOTIFICATIONS_ENABLED=true", () => {
    let made = 0;
    const stop = startPushWorker({ info: () => {} }, () => { made += 1; return new FakeStore(); }, {});
    stop();
    expect(made).toBe(0);
  });
});
