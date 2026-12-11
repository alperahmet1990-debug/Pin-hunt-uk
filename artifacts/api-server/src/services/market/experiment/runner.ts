/**
 * Experiment execution (#1118 part 3). Sends the planned Soldgraph searches
 * through the existing client (its budget accounting, limiter, retries and
 * idempotency keys), at most 2 at a time. Every request is written to the
 * crash-safe ledger (ledger.ts) as an intent before it is sent and as done
 * after; the ledger is where results and cumulative spend live. Writes
 * nothing to any database: the client is built with an in-memory usage
 * store whose hard stop is what --max-credits leaves.
 *
 * First searches run first (200-row before 40-row); fallbacks are only
 * queued once the first searches are done, and only for queries whose first
 * search found no rows. A (country, q) already sent with another count waits
 * SAME_QUERY_SPACING_MS, and no request is ever sent twice.
 */
import { BudgetExceededError, ProviderDisabledError, ProviderUnavailableError } from "../../soldgraph/errors";
import type { SoldgraphClient } from "../../soldgraph/client";
import { SOLDGRAPH_EBAY_SOLD_ROUTE, EBAY_SOLD_ITEM_LOCATION } from "../adapters/soldgraph-ebay-sold";
import { CallScheduler, MAX_CONCURRENCY, callKey, type ExperimentCountry, type ExperimentPlan, type PlannedCall, type Scenario } from "./core";
import type { Ledger, LedgerState } from "./ledger";

export interface CallResult {
  key: string;
  country: ExperimentCountry;
  q: string;
  count: 200 | null;
  rank: 1 | 2;
  conditional: boolean;
  scenarios: Scenario[];
  pinhuntIds: string[];
  startedAt: string;
  latencyMs: number;
  ok: boolean;
  /** Error class name only (never a message: it could echo request data). */
  error?: string;
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
  requestIds: string[];
  /** What Soldgraph said about its cache for this request; null = not reported. */
  cacheHit: boolean | null;
}

/**
 * Fields never kept from a provider row: seller details. Listing image URLs
 * ARE kept, for the maintainer's private validation page only (RIGHTS.md
 * allows private review); results stay in --out, outside the repository.
 */
const DROP_ROW_KEY = /seller|feedback|username|store_name/i;

/** A raw row without seller fields (the adapter never reads them). */
export function sanitiseRow(row: unknown): Record<string, unknown> {
  if (typeof row !== "object" || row === null || Array.isArray(row)) return {};
  return Object.fromEntries(Object.entries(row as Record<string, unknown>).filter(([k]) => !DROP_ROW_KEY.test(k)));
}

/** The params production sends for an eBay sold search (adapter order: fixed params, then q and country). */
export function searchParams(c: Pick<PlannedCall, "country" | "q" | "count">): Record<string, string | number> {
  return {
    item_location: EBAY_SOLD_ITEM_LOCATION[c.country],
    ...(c.count !== null ? { count: c.count } : {}),
    q: c.q,
    country: c.country,
  };
}

// ─── Cache observation ───────────────────────────────────────────────────────

/** A cache flag in a Soldgraph body or header, if it states one. */
export function cacheFlag(body: unknown, header: string | null): boolean | null {
  const read = (o: unknown): boolean | null => {
    if (typeof o !== "object" || o === null) return null;
    const r = o as Record<string, unknown>;
    for (const k of ["cached", "cache_hit", "from_cache", "is_cached"]) if (typeof r[k] === "boolean") return r[k] as boolean;
    if (typeof r.cache === "string") return /hit/i.test(r.cache);
    return null;
  };
  const b = read(body) ?? read((body as Record<string, unknown> | null)?.result) ?? read((body as Record<string, unknown> | null)?.meta);
  if (b !== null) return b;
  if (header) return /hit/i.test(header);
  return null;
}

/**
 * Wrap fetch to note, per search, whether Soldgraph reported a cache hit.
 * Reads a clone of the response; the client still gets the original.
 */
export function observingFetch(base: typeof fetch): { fetch: typeof fetch; observed(key: string): boolean | null } {
  const seen = new Map<string, boolean | null>();
  const wrapped = (async (input: string | URL | Request, init?: RequestInit) => {
    const res = await base(input, init);
    try {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const q = u.searchParams.get("q");
      if (q !== null) {
        const country = u.searchParams.get("country") ?? "";
        const count = u.searchParams.get("count");
        const key = callKey(country, count === null ? null : Number(count), q);
        let body: unknown = null;
        try {
          body = await res.clone().json();
        } catch {
          body = null;
        }
        seen.set(key, cacheFlag(body, res.headers.get("x-cache") ?? res.headers.get("x-soldgraph-cache")));
      }
    } catch {
      // Observation only: never affects the request.
    }
    return res;
  }) as typeof fetch;
  return { fetch: wrapped, observed: key => seen.get(key) ?? null };
}

// ─── Run ─────────────────────────────────────────────────────────────────────

export interface RunDeps {
  client: SoldgraphClient;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Crash-safe record of every request (ledger.ts). The single source of results and spend. */
  ledger: Ledger;
  /** A fresh Idempotency-Key for a new request. */
  newKey(): string;
  /** Credits the client counted for a key (its usage store), if known. */
  creditsFor?(idempotencyKey: string): number | null;
  observed?(key: string): boolean | null;
  /** Row sanitiser (default sanitiseRow: seller fields dropped). */
  sanitise?(row: unknown): Record<string, unknown>;
  log?(line: string): void;
}

export interface RunOptions {
  /** Cumulative cap across every run on this ledger: spent (ledger) + 1 must fit before each new request. */
  maxCredits: number;
  concurrency?: number;
  /** Re-send intents with no done entry, under their recorded Idempotency-Key. */
  retryUnconfirmed?: boolean;
  /** Stop after this many consecutive failed searches. */
  maxConsecutiveFailures?: number;
}

export interface RunSummary {
  sent: number;
  ok: number;
  failed: number;
  reused: number;
  /** Retries of unconfirmed intents (same Idempotency-Key). */
  retried: number;
  /** Unconfirmed intents left alone (counted as spent; see --retry-unconfirmed). */
  unconfirmedSkipped: number;
  fallbacksNeeded: number;
  fallbacksSkipped: number;
  /** Ledger total after the run, all runs included. */
  creditsSpent: number;
  stoppedBy?: "budget" | "quota" | "disabled" | "cap" | "failures";
}

/** Fallback keys that must run: a pin's first search finished with no rows. */
export function neededFallbacks(plan: ExperimentPlan, results: ReadonlyMap<string, CallResult>): Set<string> {
  const out = new Set<string>();
  for (const pp of plan.pinPlans) {
    if (!pp.fallbackKey || !pp.q1Key) continue;
    const q1 = results.get(pp.q1Key);
    if (q1?.ok && q1.rowCount === 0) out.add(pp.fallbackKey);
  }
  return out;
}

/** Planned calls a run may still send (worst case: every fallback): no ok result, and not left unconfirmed. */
export function remainingCalls(plan: ExperimentPlan, state: Pick<LedgerState, "results" | "unconfirmed">, retryUnconfirmed: boolean): PlannedCall[] {
  return plan.calls.filter(c => state.results.get(c.key)?.ok !== true && (retryUnconfirmed || !state.unconfirmed.has(c.key)));
}

/**
 * Credits for a finished attempt: the client's own count when known; else 0
 * only when no request can have left (budget refusal, kill switch), 1 otherwise.
 */
export function attemptCredits(err: unknown, fromClient: number | null | undefined): number {
  if (typeof fromClient === "number" && fromClient >= 0) return fromClient;
  if (err instanceof BudgetExceededError || err instanceof ProviderDisabledError) return 0;
  return 1;
}

export async function runExperiment(plan: ExperimentPlan, deps: RunDeps, opts: RunOptions): Promise<RunSummary> {
  const log = deps.log ?? (() => {});
  const ledger = deps.ledger;
  const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, opts.concurrency ?? MAX_CONCURRENCY));
  const done = (c: PlannedCall) => ledger.state.results.get(c.key)?.ok === true;
  const unconfirmedAtStart = new Map(ledger.state.unconfirmed);
  const summary: RunSummary = {
    sent: 0, ok: 0, failed: 0, reused: 0, retried: 0, unconfirmedSkipped: 0,
    fallbacksNeeded: 0, fallbacksSkipped: 0, creditsSpent: ledger.state.spent,
  };
  let consecutiveFailures = 0;
  const maxFailures = opts.maxConsecutiveFailures ?? 10;

  // Left alone unless --retry-unconfirmed: they are spent, and their outcome is unknown.
  const skip = (c: PlannedCall) => done(c) || (!opts.retryUnconfirmed && unconfirmedAtStart.has(c.key));
  summary.reused = plan.calls.filter(done).length;
  summary.unconfirmedSkipped = opts.retryUnconfirmed ? 0 : plan.calls.filter(c => !done(c) && unconfirmedAtStart.has(c.key)).length;

  const first = plan.calls.filter(c => !c.conditional);
  const scheduler = new CallScheduler(first.filter(c => !skip(c)));
  // A resumed run keeps the spacing from what was already sent (or may have been).
  for (const c of plan.calls) {
    const prev = ledger.state.results.get(c.key);
    const intent = unconfirmedAtStart.get(c.key);
    const at = prev ? Date.parse(prev.startedAt) : intent ? Date.parse(intent.at) : NaN;
    if (Number.isFinite(at)) scheduler.markSent(c, at);
  }

  async function send(c: PlannedCall): Promise<void> {
    const pending = opts.retryUnconfirmed ? unconfirmedAtStart.get(c.key) : undefined;
    const idempotencyKey = pending?.idempotencyKey ?? deps.newKey();
    const started = deps.now();
    if (pending) {
      unconfirmedAtStart.delete(c.key);
      summary.retried += 1;
    } else {
      // Durable before anything leaves this machine.
      ledger.intent({
        key: c.key, scenarios: c.scenarios, pinhuntIds: c.pinhuntIds, country: c.country, q: c.q, count: c.count,
        page: 1, idempotencyKey, ...(c.route ? { route: c.route } : {}),
      }, started);
    }
    let r: CallResult;
    let error: unknown = null;
    try {
      const res = await deps.client.search<unknown>(c.route ?? SOLDGRAPH_EBAY_SOLD_ROUTE, c.params ?? searchParams(c), { maxPages: 1, idempotencyKey });
      r = {
        ...base(c, started, deps.now()), ok: true, rows: res.rows.map(row => (deps.sanitise ?? sanitiseRow)(row)), rowCount: res.rows.length,
        truncated: res.truncated, requestIds: res.requestIds, cacheHit: deps.observed?.(c.key) ?? null,
      };
      summary.ok += 1;
      consecutiveFailures = 0;
    } catch (err) {
      error = err;
      const name = err instanceof Error ? err.name : "Error";
      r = { ...base(c, started, deps.now()), ok: false, error: name, rows: [], rowCount: 0, truncated: false, requestIds: [], cacheHit: null };
      summary.failed += 1;
      consecutiveFailures += 1;
      if (err instanceof BudgetExceededError) summary.stoppedBy ??= "budget";
      else if (err instanceof ProviderUnavailableError) summary.stoppedBy ??= "quota";
      else if (err instanceof ProviderDisabledError) summary.stoppedBy ??= "disabled";
      else if (consecutiveFailures >= maxFailures) summary.stoppedBy ??= "failures";
    }
    ledger.done({ key: c.key, idempotencyKey, credits: attemptCredits(error, deps.creditsFor?.(idempotencyKey)), result: r }, deps.now());
  }

  async function drain(s: CallScheduler): Promise<void> {
    const worker = async () => {
      for (;;) {
        if (summary.stoppedBy) return;
        const n = s.next(deps.now());
        if (!n) return;
        if ("waitUntil" in n) {
          await deps.sleep(Math.max(250, n.waitUntil - deps.now()));
          continue;
        }
        // A retry re-uses a credit already counted; a new request needs one more.
        const isRetry = opts.retryUnconfirmed === true && unconfirmedAtStart.has(n.call.key);
        if (!isRetry && ledger.state.spent + 1 > opts.maxCredits) {
          summary.stoppedBy = "cap";
          return;
        }
        summary.sent += 1;
        await send(n.call);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }

  log(`first searches: ${scheduler.pending} to send (${summary.reused} already done, ${summary.unconfirmedSkipped} unconfirmed left as spent, ${ledger.state.spent} credits on the ledger)`);
  await drain(scheduler);
  if (!summary.stoppedBy) {
    const needed = neededFallbacks(plan, ledger.state.results);
    const fallbacks = plan.calls.filter(c => c.conditional && needed.has(c.key) && !skip(c));
    summary.fallbacksNeeded = fallbacks.length;
    summary.fallbacksSkipped = plan.calls.filter(c => c.conditional && !needed.has(c.key)).length;
    log(`fallbacks: ${fallbacks.length} needed, ${summary.fallbacksSkipped} not needed`);
    scheduler.add(fallbacks);
    await drain(scheduler);
  }
  summary.creditsSpent = ledger.state.spent;
  return summary;
}

function base(c: PlannedCall, started: number, ended: number) {
  return {
    key: c.key, country: c.country, q: c.q, count: c.count, rank: c.rank, conditional: c.conditional,
    scenarios: c.scenarios, pinhuntIds: c.pinhuntIds, startedAt: new Date(started).toISOString(), latencyMs: Math.max(0, ended - started),
  };
}
