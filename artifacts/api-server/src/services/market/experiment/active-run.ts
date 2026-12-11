/**
 * Gated execution of the active-listing experiment (active.ts). Sends the
 * planned eBay Browse searches one at a time, ≤ ACTIVE_CALLS_PER_SECOND,
 * through an injected `search` (production: services/ebay.ts
 * searchItemSummariesRaw). Every call is written to a crash-safe ledger in
 * --out as an intent BEFORE it is sent and as done after, with the items
 * already sanitised (seller username → salted hash). Nothing touches a
 * database.
 *
 * Browse is free, so the ledger counts calls, not money: each intent is one
 * call against --max-calls and the day's share of eBay's daily allowance,
 * whether or not it finished. A search is a read, so an unconfirmed intent
 * is simply sent again on resume (one more call counted).
 */
import fs from "node:fs";
import { appendDurable, parseLedger } from "./ledger";
import {
  ACTIVE_CALLS_PER_SECOND,
  ACTIVE_DAILY_SHARE,
  browseParams,
  sanitiseBrowseItem,
  type ActiveItem,
  type ActivePlan,
  type ActivePlannedCall,
} from "./active";

export interface ActiveCallResult {
  key: string;
  startedAt: string;
  latencyMs: number;
  ok: boolean;
  /** Error class / short status only, never a message that could echo the query. */
  error?: string;
  items: ActiveItem[];
  rowCount: number;
  /** eBay's `total` (an estimate of all matching listings). */
  total: number | null;
}

export type ActiveLedgerEntry =
  | { type: "intent"; at: string; key: string; market: string; q: string; limit: number }
  | { type: "done"; at: string; key: string; result: ActiveCallResult };

export interface ActiveLedgerState {
  /** Calls made: one per intent. */
  calls: number;
  callsByDay: Map<string, number>;
  results: Map<string, ActiveCallResult>;
}

export function activeLedgerState(entries: readonly ActiveLedgerEntry[]): ActiveLedgerState {
  const callsByDay = new Map<string, number>();
  const results = new Map<string, ActiveCallResult>();
  let calls = 0;
  for (const e of entries) {
    if (e.type === "intent") {
      calls += 1;
      const day = e.at.slice(0, 10);
      callsByDay.set(day, (callsByDay.get(day) ?? 0) + 1);
    } else {
      const prev = results.get(e.key);
      if (!prev || !prev.ok || e.result.ok) results.set(e.key, e.result);
    }
  }
  return { calls, callsByDay, results };
}

export interface ActiveLedger {
  readonly state: ActiveLedgerState;
  push(e: ActiveLedgerEntry): void;
}

export class MemoryActiveLedger implements ActiveLedger {
  readonly entries: ActiveLedgerEntry[];
  state: ActiveLedgerState;
  constructor(entries: ActiveLedgerEntry[] = []) {
    this.entries = [...entries];
    this.state = activeLedgerState(this.entries);
  }
  push(e: ActiveLedgerEntry): void {
    this.entries.push(e);
    this.state = activeLedgerState(this.entries);
  }
}

/** Append-only JSON lines, fsync'd per line (same durability as the Soldgraph ledger). */
export class FileActiveLedger extends MemoryActiveLedger {
  constructor(private readonly file: string) {
    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    super(parseLedger(text) as unknown as ActiveLedgerEntry[]);
    if (text.length > 0 && !text.endsWith("\n")) {
      const buf = fs.readFileSync(file);
      fs.truncateSync(file, buf.lastIndexOf(0x0a) + 1);
    }
  }
  override push(e: ActiveLedgerEntry): void {
    appendDurable(this.file, JSON.stringify(e) + "\n");
    super.push(e);
  }
}

/** Planned calls with no ok result. */
export function remainingActiveCalls(plan: ActivePlan, state: Pick<ActiveLedgerState, "results">): ActivePlannedCall[] {
  return plan.calls.filter(c => state.results.get(c.key)?.ok !== true);
}

/** Fallback keys that must run: a pin's first search finished ok with no rows. */
export function neededActiveFallbacks(plan: ActivePlan, results: ReadonlyMap<string, ActiveCallResult>): Set<string> {
  const out = new Set<string>();
  for (const pp of plan.pinPlans) {
    if (!pp.fallbackKey || !pp.q1Key) continue;
    const r = results.get(pp.q1Key);
    if (r?.ok && r.rowCount === 0) out.add(pp.fallbackKey);
  }
  return out;
}

export interface ActiveRunDeps {
  search(marketplace: ActivePlannedCall["marketplace"], params: Record<string, string>): Promise<{ itemSummaries: unknown[]; total: number | null }>;
  ledger: ActiveLedger;
  /** Per --out folder secret for seller hashes (never printed or shared). */
  salt: string;
  now(): number;
  sleep(ms: number): Promise<void>;
  log?(line: string): void;
}

export interface ActiveRunOptions {
  /** Cumulative cap on calls across every run on this ledger. */
  maxCalls: number;
  /** Calls allowed per UTC day (default ACTIVE_DAILY_SHARE). */
  dailyShare?: number;
  maxConsecutiveFailures?: number;
}

export interface ActiveRunSummary {
  sent: number;
  ok: number;
  failed: number;
  reused: number;
  fallbacksNeeded: number;
  fallbacksSkipped: number;
  calls: number;
  stoppedBy?: "cap" | "daily_share" | "failures" | "auth";
}

export async function runActive(plan: ActivePlan, deps: ActiveRunDeps, opts: ActiveRunOptions): Promise<ActiveRunSummary> {
  const log = deps.log ?? (() => {});
  const L = deps.ledger;
  const share = opts.dailyShare ?? ACTIVE_DAILY_SHARE;
  const gap = Math.ceil(1000 / ACTIVE_CALLS_PER_SECOND);
  const maxFail = opts.maxConsecutiveFailures ?? 10;
  const done = (c: ActivePlannedCall) => L.state.results.get(c.key)?.ok === true;
  const s: ActiveRunSummary = { sent: 0, ok: 0, failed: 0, reused: plan.calls.filter(done).length, fallbacksNeeded: 0, fallbacksSkipped: 0, calls: L.state.calls };
  let fails = 0;
  let last = 0;

  async function send(c: ActivePlannedCall): Promise<boolean> {
    if (L.state.calls + 1 > opts.maxCalls) {
      s.stoppedBy = "cap";
      return false;
    }
    const day = new Date(deps.now()).toISOString().slice(0, 10);
    if ((L.state.callsByDay.get(day) ?? 0) + 1 > share) {
      s.stoppedBy = "daily_share";
      return false;
    }
    const wait = last + gap - deps.now();
    if (wait > 0) await deps.sleep(wait);
    const started = deps.now();
    last = started;
    L.push({ type: "intent", at: new Date(started).toISOString(), key: c.key, market: c.market, q: c.q, limit: c.limit });
    s.sent += 1;
    let result: ActiveCallResult;
    try {
      const r = await deps.search(c.marketplace, browseParams(c));
      const items = r.itemSummaries.map(x => sanitiseBrowseItem(x, deps.salt)).filter((x): x is ActiveItem => x !== null);
      result = { key: c.key, startedAt: new Date(started).toISOString(), latencyMs: deps.now() - started, ok: true, items, rowCount: r.itemSummaries.length, total: r.total };
      s.ok += 1;
      fails = 0;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      const status = /HTTP (\d{3})/.exec(msg)?.[1];
      result = { key: c.key, startedAt: new Date(started).toISOString(), latencyMs: deps.now() - started, ok: false, error: status ? `HTTP ${status}` : (err instanceof Error ? err.name : "Error"), items: [], rowCount: 0, total: null };
      s.failed += 1;
      fails += 1;
      if (status === "401" || status === "403") s.stoppedBy = "auth";
      else if (status === "429") s.stoppedBy = "daily_share";
      else if (fails >= maxFail) s.stoppedBy = "failures";
    }
    L.push({ type: "done", at: new Date(deps.now()).toISOString(), key: c.key, result });
    return !s.stoppedBy;
  }

  const first = plan.calls.filter(c => !c.conditional && !done(c)).sort((a, b) => a.key.localeCompare(b.key));
  log(`first searches: ${first.length} to send (${s.reused} already done, ${L.state.calls} calls on the ledger)`);
  for (const c of first) if (!(await send(c))) break;
  if (!s.stoppedBy) {
    const needed = neededActiveFallbacks(plan, L.state.results);
    const fb = plan.calls.filter(c => c.conditional && needed.has(c.key) && !done(c));
    s.fallbacksNeeded = fb.length;
    s.fallbacksSkipped = plan.calls.filter(c => c.conditional && !needed.has(c.key)).length;
    log(`fallbacks: ${fb.length} needed, ${s.fallbacksSkipped} not needed`);
    for (const c of fb) if (!(await send(c))) break;
  }
  s.calls = L.state.calls;
  return s;
}
