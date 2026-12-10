/**
 * Admin push alerts (#930), sent through the push outbox (#34, migration 116):
 *
 *   Boards matched   When the boards an admin dropped have all finished
 *                    (none of theirs still queued or processing), one push
 *                    to that admin for every board finished since their last
 *                    such push: never one per board. Checked BATCH_SETTLE_MS
 *                    after that admin's latest board finishes (one timer per
 *                    uploader), so the gaps between uploads in a drop don't
 *                    split it. Collectors' boards are dropped at once, with
 *                    no timer.
 *   Review queue     Every QUEUE_CHECK_MS, the review queue each admin can
 *                    see (the App Creator sees more lanes, as on Admin home)
 *                    is counted; above QUEUE_THRESHOLD, one push, at most once
 *                    a day (UK date) per person.
 *
 * Both are queued with a dedupe key, so a repeat check never sends twice.
 * Off unless PUSH_NOTIFICATIONS_ENABLED=true. Logs counts only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { PROCESSING_STATUSES } from "../boardScan/store";
import { visibleLanes } from "../adminReview/lanes";
import { pushEnabled } from "./outbox";

export const QUEUE_THRESHOLD = 25;
export const QUEUE_CHECK_MS = 30 * 60 * 1000;
export const BATCH_SETTLE_MS = 60 * 1000;
/** Board ids per count query. */
export const PIN_COUNT_CHUNK = 100;
/** With no earlier batch push, boards finished in the last day count. */
export const FIRST_BATCH_WINDOW_MS = 24 * 60 * 60 * 1000;
// (uploaded in the last day)

export interface AdminProfile { id: string; isAppCreator: boolean }
export interface FinishedBoard { id: string; status: string; createdAt: string }
export interface AdminPush { recipientId: string; title: string; body: string; data: Record<string, unknown>; dedupeKey: string }

export interface AdminAlertStore {
  admins(): Promise<AdminProfile[]>;
  board(scanId: string): Promise<{ id: string; createdBy: string; mode: string } | null>;
  processingBoards(uploader: string): Promise<number>;
  lastBatchPushAt(uploader: string): Promise<string | null>;
  /**
   * The uploader's finished boards uploaded after sinceIso. Upload time, not
   * finish time: reviewing a board later changes its updated_at, and every
   * board uploaded before a batch push had already finished (the push waits
   * until none is processing), so it was in that push.
   */
  finishedBoardsSince(uploader: string, sinceIso: string): Promise<FinishedBoard[]>;
  pinCounts(scanIds: string[]): Promise<{ found: number; matched: number }>;
  /** Review queue totals: what the App Creator sees, and what other admins see. */
  queueTotals(): Promise<{ appCreator: number; admin: number }>;
  /** Insert unless a row with this dedupe key exists. */
  queue(push: AdminPush): Promise<void>;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ── Pure builders ────────────────────────────────────────────────────────────

export function boardBatchPush(uploader: string, boards: FinishedBoard[], pins: { found: number; matched: number }): AdminPush {
  const failed = boards.filter((b) => b.status === "failed").length;
  const done = boards.length - failed;
  const title = done === 0
    ? `${plural(boards.length, "board")} couldn't be read`
    : `${plural(boards.length, "board")} matched`;
  const parts = [
    done > 0 ? `${plural(pins.found, "pin")} found, ${pins.matched} matched.` : null,
    failed > 0 ? `${plural(failed, "board")} failed.` : null,
    done > 0 ? "Ready to review." : "Open Board Scans to try again.",
  ].filter(Boolean);
  const last = [...boards].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).at(-1)!;
  return {
    recipientId: uploader,
    title,
    body: parts.join(" "),
    data: { screen: "admin-review", lane: "board_photos" },
    dedupeKey: `boards-done:${uploader}:${last.id}`,
  };
}

/** The day in the UK, so "once a day" means a UK day. */
export function ukDay(now: number): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

export function queuePushes(admins: AdminProfile[], totals: { appCreator: number; admin: number }, now: number, threshold = QUEUE_THRESHOLD): AdminPush[] {
  const day = ukDay(now);
  return admins.flatMap((a) => {
    const total = a.isAppCreator ? totals.appCreator : totals.admin;
    if (total <= threshold) return [];
    return [{
      recipientId: a.id,
      title: "Review queue is building up",
      body: `${total} items are waiting for review.`,
      data: { screen: "admin-review" },
      dedupeKey: `review-queue:${day}:${a.id}`,
    }];
  });
}

// ── Checks ───────────────────────────────────────────────────────────────────

/** After a board finishes: queue its uploader's batch push if nothing of theirs is still processing. */
export async function checkBoardBatch(store: AdminAlertStore, scanId: string, now = Date.now()): Promise<AdminPush | null> {
  const board = await store.board(scanId);
  if (!board || board.mode !== "catalogue_capture") return null;
  // Only someone who is an admin now: a demoted uploader gets no admin pushes.
  if (!(await store.admins()).some((a) => a.id === board.createdBy)) return null;
  if ((await store.processingBoards(board.createdBy)) > 0) return null;
  const since = (await store.lastBatchPushAt(board.createdBy)) ?? new Date(now - FIRST_BATCH_WINDOW_MS).toISOString();
  const boards = await store.finishedBoardsSince(board.createdBy, since);
  if (!boards.length) return null;
  const push = boardBatchPush(board.createdBy, boards, await store.pinCounts(boards.map((b) => b.id)));
  await store.queue(push);
  return push;
}

export async function checkReviewQueue(store: AdminAlertStore, now = Date.now()): Promise<AdminPush[]> {
  const [admins, totals] = await Promise.all([store.admins(), store.queueTotals()]);
  const pushes = queuePushes(admins, totals, now);
  for (const p of pushes) await store.queue(p);
  return pushes;
}

// ── Supabase store ───────────────────────────────────────────────────────────

function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T | null {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data;
}

export function supabaseAdminAlertStore(db: SupabaseClient, env: NodeJS.ProcessEnv = process.env): AdminAlertStore {
  const total = async (isAppCreator: boolean) => {
    let sum = 0;
    for (const lane of visibleLanes(isAppCreator, env)) {
      try {
        sum += await lane.count(db);
      } catch {
        // A lane that can't be counted doesn't stop the others (as on the summary).
      }
    }
    return sum;
  };
  return {
    async admins() {
      const rows = (must(await db.from("profiles").select("id, is_admin, is_app_creator").or("is_admin.eq.true,is_app_creator.eq.true"), "Could not list admins") ?? []) as
        Array<{ id: string; is_app_creator?: boolean }>;
      if (!rows.length) return [];
      // A suspended account (050) gets no admin pushes. If this can't be read,
      // nobody is sent one.
      const suspended = (must(await db.from("user_suspensions").select("user_id").in("user_id", rows.map((r) => r.id)), "Could not read suspensions") ?? []) as
        Array<{ user_id: string }>;
      const out = new Set(suspended.map((r) => r.user_id));
      return rows.filter((r) => !out.has(r.id)).map((r) => ({ id: r.id, isAppCreator: r.is_app_creator === true }));
    },
    async board(scanId) {
      const row = must(await db.from("board_scans").select("id, created_by, mode").eq("id", scanId).maybeSingle(), "Could not read the board") as
        { id: string; created_by: string; mode: string } | null;
      return row ? { id: row.id, createdBy: row.created_by, mode: row.mode } : null;
    },
    async processingBoards(uploader) {
      const { count, error } = await db.from("board_scans").select("id", { count: "exact", head: true })
        .eq("created_by", uploader).eq("mode", "catalogue_capture").in("status", [...PROCESSING_STATUSES]);
      if (error || typeof count !== "number") throw new Error(`Could not count boards: ${error?.message ?? "no count"}`);
      return count;
    },
    async lastBatchPushAt(uploader) {
      const rows = must(await db.from("push_outbox").select("created_at").like("dedupe_key", `boards-done:${uploader}:%`)
        .order("created_at", { ascending: false }).limit(1), "Could not read earlier pushes") as Array<{ created_at: string }> | null;
      return rows?.[0]?.created_at ?? null;
    },
    async finishedBoardsSince(uploader, sinceIso) {
      const rows = must(await db.from("board_scans").select("id, status, created_at")
        .eq("created_by", uploader).eq("mode", "catalogue_capture").in("status", ["ready", "partial", "failed"])
        .gt("created_at", sinceIso).order("created_at", { ascending: true }).limit(500), "Could not list finished boards") as
        Array<{ id: string; status: string; created_at: string }> | null;
      return (rows ?? []).map((r) => ({ id: r.id, status: r.status, createdAt: r.created_at }));
    },
    async pinCounts(scanIds) {
      // decision is NOT NULL, default 'undecided' (083), so the neq filter
      // never drops an unreviewed item.
      // A failed count throws rather than queueing a wrong "0 pins" push that
      // its dedupe key would then keep. Ids go in chunks to keep URLs short.
      let found = 0;
      let matched = 0;
      for (let i = 0; i < scanIds.length; i += PIN_COUNT_CHUNK) {
        const ids = scanIds.slice(i, i + PIN_COUNT_CHUNK);
        const base = () => db.from("board_scan_items").select("id", { count: "exact", head: true }).in("scan_id", ids).neq("decision", "excluded");
        const [f, m] = await Promise.all([base(), base().eq("match_status", "suggested")]);
        must(f, "Could not count board pins");
        must(m, "Could not count matched board pins");
        found += f.count ?? 0;
        matched += m.count ?? 0;
      }
      return { found, matched };
    },
    async queueTotals() {
      const [appCreator, admin] = await Promise.all([total(true), total(false)]);
      return { appCreator, admin };
    },
    async queue(p) {
      must(await db.from("push_outbox").upsert(
        { recipient_id: p.recipientId, actor_id: null, kind: "admin", title: p.title.slice(0, 80), body: p.body.slice(0, 200), data: p.data, dedupe_key: p.dedupeKey },
        { onConflict: "dedupe_key", ignoreDuplicates: true },
      ), "Could not queue an admin push");
    },
  };
}

// ── Running it ───────────────────────────────────────────────────────────────

/**
 * Starts the daily queue check and returns the hook the board pipeline calls
 * when a board finishes. Both do nothing unless PUSH_NOTIFICATIONS_ENABLED=true.
 */
export function startAdminAlerts(
  log: { info: (obj: object, msg: string) => void },
  makeStore: () => AdminAlertStore,
  env: NodeJS.ProcessEnv = process.env,
  opts: { settleMs?: number; queueCheckMs?: number } = {},
): { onBoardFinished: (scanId: string) => void; stop: () => void } {
  if (!pushEnabled(env)) return { onBoardFinished: () => {}, stop: () => {} };
  const store = makeStore();
  // One pending check per uploader: each of their finished boards restarts it.
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  let stopped = false;
  const onBoardFinished = (scanId: string) => {
    store.board(scanId)
      .then((board) => {
        if (stopped || !board || board.mode !== "catalogue_capture") return;
        const uploader = board.createdBy;
        const prev = timers.get(uploader);
        if (prev) clearTimeout(prev);
        const t = setTimeout(() => {
          timers.delete(uploader);
          checkBoardBatch(store, scanId)
            .then((p) => { if (p) log.info({ push: p.title }, "Board batch push queued"); })
            .catch((err) => console.warn("[push] board batch check failed", err instanceof Error ? err.name : typeof err));
        }, opts.settleMs ?? BATCH_SETTLE_MS);
        t.unref?.();
        timers.set(uploader, t);
      })
      .catch((err) => console.warn("[push] board lookup failed", err instanceof Error ? err.name : typeof err));
  };
  const runQueue = () => {
    checkReviewQueue(store)
      .then((p) => { if (p.length) log.info({ recipients: p.length }, "Review queue pushes queued"); })
      .catch((err) => console.warn("[push] review queue check failed", err instanceof Error ? err.name : typeof err));
  };
  runQueue();
  const interval = setInterval(runQueue, opts.queueCheckMs ?? QUEUE_CHECK_MS);
  interval.unref?.();
  return {
    onBoardFinished,
    stop: () => {
      stopped = true;
      clearInterval(interval);
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    },
  };
}
