/**
 * Experiment execution (#1118 part 3). Sends the planned Soldgraph searches
 * through the existing client (its budget accounting, limiter, retries and
 * idempotency keys), at most 2 at a time, and hands every result to
 * `record` (the CLI appends it to a private file). Writes nothing to any
 * database: the client is built with an in-memory usage store whose hard
 * stop is --max-credits.
 *
 * First searches run first (200-row before 40-row); fallbacks are only
 * queued once the first searches are done, and only for queries whose first
 * search found no rows. A (country, q) already sent with another count waits
 * SAME_QUERY_SPACING_MS, and no request is ever sent twice.
 */
import { BudgetExceededError, ProviderDisabledError, ProviderUnavailableError } from "../../soldgraph/errors";
import type { SoldgraphClient } from "../../soldgraph/client";
import { SOLDGRAPH_EBAY_SOLD_ROUTE, EBAY_SOLD_ITEM_LOCATION } from "../adapters/soldgraph-ebay-sold";
import { CallScheduler, MAX_CONCURRENCY, callKey, type ExperimentPlan, type PlannedCall, type Scenario } from "./core";

export interface CallResult {
  key: string;
  country: "us" | "uk";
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

/** Fields never kept from a provider row (images, seller details). */
const DROP_ROW_KEY = /image|img|photo|thumb|picture|seller|feedback|username|store_name/i;

/** A raw row without image or seller fields (the adapter never reads them). */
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
  record(r: CallResult): Promise<void>;
  observed?(key: string): boolean | null;
  log?(line: string): void;
}

export interface RunOptions {
  /** Never send more than this many requests (the client's hard stop is set to it too). */
  maxCredits: number;
  concurrency?: number;
  /** Results already on file (a resumed run): not sent again. */
  previous?: ReadonlyMap<string, CallResult>;
  /** Stop after this many consecutive failed searches. */
  maxConsecutiveFailures?: number;
}

export interface RunSummary {
  sent: number;
  ok: number;
  failed: number;
  reused: number;
  fallbacksNeeded: number;
  fallbacksSkipped: number;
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

export async function runExperiment(plan: ExperimentPlan, deps: RunDeps, opts: RunOptions): Promise<RunSummary> {
  const log = deps.log ?? (() => {});
  const concurrency = Math.max(1, Math.min(MAX_CONCURRENCY, opts.concurrency ?? MAX_CONCURRENCY));
  const results = new Map<string, CallResult>(opts.previous ?? []);
  const done = (c: PlannedCall) => results.get(c.key)?.ok === true;
  const summary: RunSummary = { sent: 0, ok: 0, failed: 0, reused: 0, fallbacksNeeded: 0, fallbacksSkipped: 0 };
  let consecutiveFailures = 0;
  const maxFailures = opts.maxConsecutiveFailures ?? 10;

  const first = plan.calls.filter(c => !c.conditional);
  summary.reused = plan.calls.filter(done).length;
  const scheduler = new CallScheduler(first.filter(c => !done(c)));
  // A resumed run keeps the spacing from what was already sent.
  for (const c of plan.calls) {
    const prev = results.get(c.key);
    if (prev) scheduler.markSent(c, Date.parse(prev.startedAt));
  }

  async function send(c: PlannedCall): Promise<void> {
    const started = deps.now();
    let r: CallResult;
    try {
      const res = await deps.client.search<unknown>(SOLDGRAPH_EBAY_SOLD_ROUTE, searchParams(c), { maxPages: 1 });
      r = {
        ...base(c, started, deps.now()), ok: true, rows: res.rows.map(sanitiseRow), rowCount: res.rows.length,
        truncated: res.truncated, requestIds: res.requestIds, cacheHit: deps.observed?.(c.key) ?? null,
      };
      summary.ok += 1;
      consecutiveFailures = 0;
    } catch (err) {
      const name = err instanceof Error ? err.name : "Error";
      r = { ...base(c, started, deps.now()), ok: false, error: name, rows: [], rowCount: 0, truncated: false, requestIds: [], cacheHit: null };
      summary.failed += 1;
      consecutiveFailures += 1;
      if (err instanceof BudgetExceededError) summary.stoppedBy ??= "budget";
      else if (err instanceof ProviderUnavailableError) summary.stoppedBy ??= "quota";
      else if (err instanceof ProviderDisabledError) summary.stoppedBy ??= "disabled";
      else if (consecutiveFailures >= maxFailures) summary.stoppedBy ??= "failures";
    }
    results.set(c.key, r);
    await deps.record(r);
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
        if (summary.sent >= opts.maxCredits) {
          summary.stoppedBy = "cap";
          return;
        }
        summary.sent += 1;
        await send(n.call);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }

  log(`first searches: ${scheduler.pending} to send (${summary.reused} already on file)`);
  await drain(scheduler);
  if (!summary.stoppedBy) {
    const needed = neededFallbacks(plan, results);
    const fallbacks = plan.calls.filter(c => c.conditional && needed.has(c.key) && !done(c));
    summary.fallbacksNeeded = fallbacks.length;
    summary.fallbacksSkipped = plan.calls.filter(c => c.conditional && !needed.has(c.key)).length;
    log(`fallbacks: ${fallbacks.length} needed, ${summary.fallbacksSkipped} not needed`);
    scheduler.add(fallbacks);
    await drain(scheduler);
  }
  return summary;
}

function base(c: PlannedCall, started: number, ended: number) {
  return {
    key: c.key, country: c.country, q: c.q, count: c.count, rank: c.rank, conditional: c.conditional,
    scenarios: c.scenarios, pinhuntIds: c.pinhuntIds, startedAt: new Date(started).toISOString(), latencyMs: Math.max(0, ended - started),
  };
}
