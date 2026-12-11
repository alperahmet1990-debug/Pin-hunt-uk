/**
 * Push worker (#34): sends what migration 114's triggers queue in
 * push_outbox (a new chat message, a trade created or changing status).
 *
 *   recipients  the row's recipient_id, only if neither they nor the actor
 *               has blocked the other now (re-checked here: a block made
 *               after queueing still wins), on every device they registered
 *   send        Expo push service, one message per device
 *   tokens      a device Expo reports as no longer registered (in the send
 *               ticket or, ~15 minutes later, its receipt) is removed
 *   rows        marked sent once handed to Expo, or once there's nobody to
 *               send to; a failed send is retried up to MAX_ATTEMPTS, and a
 *               push older than STALE_MS is dropped rather than sent late
 *
 * Off unless PUSH_NOTIFICATIONS_ENABLED=true. One instance at a time is
 * assumed (the API runs as one service); a second would at worst send a push
 * twice, never leak one.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getExpoReceipts, isDeadToken, sendExpoMessages, type ExpoMessage, type ExpoTicket, type FetchLike } from "./expo";

export const BATCH = 100;
export const MAX_ATTEMPTS = 5;
/** A push this old is no use any more: dropped, not sent. */
export const STALE_MS = 6 * 60 * 60 * 1000;
/** Sent rows are kept this long (for support questions), then deleted. */
export const KEEP_SENT_MS = 7 * 24 * 60 * 60 * 1000;
/** Expo's receipts are ready after about 15 minutes. */
export const RECEIPT_DELAY_MS = 15 * 60 * 1000;
export const DEFAULT_POLL_MS = 10_000;

export interface OutboxRow {
  id: number;
  recipient_id: string;
  actor_id: string | null;
  kind: "message" | "trade" | "admin" | "wall";
  title: string;
  body: string;
  data: Record<string, unknown> | null;
  created_at: string;
  attempts: number;
}

export interface TokenRow { user_id: string; token: string }
export interface BlockRow { blocker_id: string; blocked_id: string }

/** What the worker needs from the database (Supabase in production, a fake in tests). */
export interface PushStore {
  unsent(limit: number): Promise<OutboxRow[]>;
  tokensFor(userIds: string[]): Promise<TokenRow[]>;
  blocksAmong(userIds: string[]): Promise<BlockRow[]>;
  markSent(ids: number[], note: string | null): Promise<void>;
  markFailed(id: number, attempts: number, error: string, giveUp: boolean): Promise<void>;
  deleteTokens(tokens: string[]): Promise<void>;
  purgeSent(beforeIso: string): Promise<void>;
}

// ── Building the messages (pure) ─────────────────────────────────────────────

export interface Plan {
  messages: ExpoMessage[];
  /** messages[i] belongs to outbox row rowOf[i]. */
  rowOf: number[];
  /** Rows with nobody to send to, and why. */
  skipped: Array<{ id: number; note: "blocked" | "no_devices" | "stale" }>;
}

const pairKey = (a: string, b: string) => `${a}>${b}`;

export function planPushes(rows: OutboxRow[], tokens: TokenRow[], blocks: BlockRow[], now = Date.now()): Plan {
  const byUser = new Map<string, string[]>();
  for (const t of tokens) byUser.set(t.user_id, [...(byUser.get(t.user_id) ?? []), t.token]);
  const blocked = new Set(blocks.map((b) => pairKey(b.blocker_id, b.blocked_id)));
  const plan: Plan = { messages: [], rowOf: [], skipped: [] };
  for (const row of rows) {
    if (now - Date.parse(row.created_at) > STALE_MS) {
      plan.skipped.push({ id: row.id, note: "stale" });
      continue;
    }
    if (row.actor_id && (blocked.has(pairKey(row.recipient_id, row.actor_id)) || blocked.has(pairKey(row.actor_id, row.recipient_id)))) {
      plan.skipped.push({ id: row.id, note: "blocked" });
      continue;
    }
    const devices = [...new Set(byUser.get(row.recipient_id) ?? [])];
    if (!devices.length) {
      plan.skipped.push({ id: row.id, note: "no_devices" });
      continue;
    }
    for (const to of devices) {
      plan.messages.push({
        to,
        title: row.title,
        body: row.body,
        data: { ...(row.data ?? {}), kind: row.kind },
        sound: "default",
        priority: "high",
        channelId: "default",
      });
      plan.rowOf.push(row.id);
    }
  }
  return plan;
}

// ── One pass ─────────────────────────────────────────────────────────────────

/** Tickets waiting for their receipts: ticket id → token and when it was sent. In memory: best effort. */
const pendingReceipts = new Map<string, { token: string; at: number }>();

export function resetPushWorkerForTests() {
  pendingReceipts.clear();
}

export interface DrainResult { sent: number; skipped: number; failed: number; tokensRemoved: number }

export async function drainOutbox(store: PushStore, fetchFn?: FetchLike, now = Date.now()): Promise<DrainResult> {
  const result: DrainResult = { sent: 0, skipped: 0, failed: 0, tokensRemoved: 0 };
  const rows = await store.unsent(BATCH);
  if (rows.length) {
    const people = [...new Set(rows.flatMap((r) => [r.recipient_id, ...(r.actor_id ? [r.actor_id] : [])]))];
    const [tokens, blocks] = await Promise.all([store.tokensFor([...new Set(rows.map((r) => r.recipient_id))]), store.blocksAmong(people)]);
    const plan = planPushes(rows, tokens, blocks, now);

    for (const note of ["blocked", "no_devices", "stale"] as const) {
      const ids = plan.skipped.filter((s) => s.note === note).map((s) => s.id);
      if (ids.length) await store.markSent(ids, note);
      result.skipped += ids.length;
    }

    if (plan.messages.length) {
      const rowIds = [...new Set(plan.rowOf)];
      let tickets: ExpoTicket[];
      try {
        tickets = await sendExpoMessages(plan.messages, fetchFn);
      } catch (err) {
        const msg = (err instanceof Error ? err.message : String(err)).slice(0, 300);
        for (const id of rowIds) {
          const row = rows.find((r) => r.id === id)!;
          const attempts = row.attempts + 1;
          await store.markFailed(id, attempts, msg, attempts >= MAX_ATTEMPTS);
        }
        result.failed += rowIds.length;
        return result;
      }
      const dead = new Set<string>();
      tickets.forEach((t, i) => {
        if (t.status === "ok") pendingReceipts.set(t.id, { token: plan.messages[i].to, at: now });
        else if (isDeadToken(t)) dead.add(plan.messages[i].to);
      });
      // Handed to Expo: done, whatever happened on each device.
      await store.markSent(rowIds, null);
      result.sent += rowIds.length;
      if (dead.size) {
        await store.deleteTokens([...dead]);
        result.tokensRemoved += dead.size;
      }
    }
  }
  result.tokensRemoved += await checkReceipts(store, fetchFn, now);
  return result;
}

/** Read the receipts that are ready and remove devices Expo says are gone. Returns tokens removed. */
export async function checkReceipts(store: PushStore, fetchFn?: FetchLike, now = Date.now()): Promise<number> {
  const ready = [...pendingReceipts.entries()].filter(([, v]) => now - v.at >= RECEIPT_DELAY_MS);
  if (!ready.length) return 0;
  let receipts: Awaited<ReturnType<typeof getExpoReceipts>>;
  try {
    receipts = await getExpoReceipts(ready.map(([id]) => id), fetchFn);
  } catch {
    return 0; // try again next pass
  }
  const dead = new Set<string>();
  for (const [id, { token, at }] of ready) {
    const r = receipts[id];
    if (r && isDeadToken(r)) dead.add(token);
    // A receipt is kept by Expo for a day; give up on one that never shows.
    if (r || now - at > 24 * 60 * 60 * 1000) pendingReceipts.delete(id);
  }
  if (dead.size) await store.deleteTokens([...dead]);
  return dead.size;
}

// ── Supabase store ───────────────────────────────────────────────────────────

function check<T>(res: { data: T | null; error: { message: string } | null }, what: string): T | null {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

export function supabasePushStore(db: SupabaseClient): PushStore {
  return {
    async unsent(limit) {
      return check(
        await db.from("push_outbox").select("id, recipient_id, actor_id, kind, title, body, data, created_at, attempts")
          .is("sent_at", null).order("id", { ascending: true }).limit(limit),
        "Could not read the push outbox",
      ) as OutboxRow[] ?? [];
    },
    async tokensFor(userIds) {
      if (!userIds.length) return [];
      return check(await db.from("push_tokens").select("user_id, token").in("user_id", userIds), "Could not read push tokens") as TokenRow[] ?? [];
    },
    async blocksAmong(userIds) {
      if (!userIds.length) return [];
      return check(
        await db.from("user_blocks").select("blocker_id, blocked_id").in("blocker_id", userIds).in("blocked_id", userIds),
        "Could not read blocks",
      ) as BlockRow[] ?? [];
    },
    async markSent(ids, note) {
      check(await db.from("push_outbox").update({ sent_at: new Date().toISOString(), last_error: note }).in("id", ids), "Could not mark pushes sent");
    },
    async markFailed(id, attempts, error, giveUp) {
      check(
        await db.from("push_outbox").update({ attempts, last_error: error, ...(giveUp ? { sent_at: new Date().toISOString() } : {}) }).eq("id", id),
        "Could not record a failed push",
      );
    },
    async deleteTokens(tokens) {
      if (tokens.length) check(await db.from("push_tokens").delete().in("token", tokens), "Could not remove dead push tokens");
    },
    async purgeSent(beforeIso) {
      check(await db.from("push_outbox").delete().lt("sent_at", beforeIso), "Could not purge old pushes");
    },
  };
}

// ── Running it ───────────────────────────────────────────────────────────────

export function pushEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.PUSH_NOTIFICATIONS_ENABLED === "true";
}

/**
 * Drains the outbox every PUSH_POLL_MS (default 10 s) and deletes old sent
 * rows once an hour. Off unless PUSH_NOTIFICATIONS_ENABLED=true. Logs counts
 * only, never user ids, tokens or message text.
 */
export function startPushWorker(
  log: { info: (obj: object, msg: string) => void },
  makeStore: () => PushStore,
  env: NodeJS.ProcessEnv = process.env,
): () => void {
  if (!pushEnabled(env)) return () => {};
  const store = makeStore();
  const pollMs = Math.max(2_000, Number(env.PUSH_POLL_MS) || DEFAULT_POLL_MS);
  let running = false;
  let lastPurge = 0;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const r = await drainOutbox(store);
      if (r.sent || r.failed || r.tokensRemoved) log.info(r, "Push notifications sent");
      if (Date.now() - lastPurge > 60 * 60 * 1000) {
        lastPurge = Date.now();
        await store.purgeSent(new Date(Date.now() - KEEP_SENT_MS).toISOString());
      }
    } catch (err) {
      console.warn("[push] worker pass failed:", err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), pollMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
