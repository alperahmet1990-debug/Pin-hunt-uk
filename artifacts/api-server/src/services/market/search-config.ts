/**
 * Server-side search settings for the Soldgraph eBay sold searches (#1118).
 * Every setting defaults to today's behaviour when unset or invalid.
 *
 *   SOLDGRAPH_SOLD_COUNT   40 | 60 | 120 | 200. Rows per search page. Unset or
 *                          anything else: no `count` is sent, so Soldgraph
 *                          returns its default 40. One credit at any size.
 *   MARKET_NEAR_MISS_CAP   Most near-miss rejections stored per pin and source
 *                          in one refresh. Unset: no cap with the default page
 *                          size (today), 20 when SOLDGRAPH_SOLD_COUNT is above
 *                          40 (so market_listings doesn't grow ~5×). Accepted
 *                          rows are never capped.
 *   MARKET_QUERY_STRATEGY  "title" (default, shortKeywordQuery) | "enriched"
 *                          (queries.ts enrichedQuery: set and maker words,
 *                          LE n, minus-words, title-query fallback).
 *
 * Pure: reads only the env object it is given.
 */

export const SOLDGRAPH_SOLD_COUNTS = [40, 60, 120, 200] as const;
export type SoldgraphSoldCount = (typeof SOLDGRAPH_SOLD_COUNTS)[number];
/** What Soldgraph returns when `count` is omitted. */
export const SOLDGRAPH_DEFAULT_SOLD_COUNT: SoldgraphSoldCount = 40;

export const MARKET_QUERY_STRATEGIES = ["title", "enriched"] as const;
export type MarketQueryStrategy = (typeof MARKET_QUERY_STRATEGIES)[number];

/** Default near-miss cap once pages are deeper than Soldgraph's default 40 rows. */
export const DEFAULT_DEEP_NEAR_MISS_CAP = 20;

export interface MarketSearchConfig {
  /** `count` to send; null = send none (Soldgraph's default, 40). */
  soldCount: SoldgraphSoldCount | null;
  queryStrategy: MarketQueryStrategy;
  /** Near-misses kept per pin and source; null = no cap. */
  nearMissCap: number | null;
}

export const DEFAULT_MARKET_SEARCH_CONFIG: Readonly<MarketSearchConfig> = Object.freeze({
  soldCount: null,
  queryStrategy: "title",
  nearMissCap: null,
});

type Env = Record<string, string | undefined>;

/** SOLDGRAPH_SOLD_COUNT, or null (omit the parameter) when unset or not one of 40/60/120/200. */
export function soldgraphSoldCount(env: Env): SoldgraphSoldCount | null {
  const raw = String(env.SOLDGRAPH_SOLD_COUNT ?? "").trim();
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return (SOLDGRAPH_SOLD_COUNTS as readonly number[]).includes(n) ? (n as SoldgraphSoldCount) : null;
}

/** MARKET_QUERY_STRATEGY; "title" unless exactly "enriched" (case-insensitive). */
export function marketQueryStrategy(env: Env): MarketQueryStrategy {
  return String(env.MARKET_QUERY_STRATEGY ?? "").trim().toLowerCase() === "enriched" ? "enriched" : "title";
}

/**
 * Near-miss cap: MARKET_NEAR_MISS_CAP when it is a whole number ≥ 0;
 * otherwise 20 when the page is deeper than 40 rows, else null (no cap, as today).
 */
export function nearMissCap(env: Env, soldCount: SoldgraphSoldCount | null = soldgraphSoldCount(env)): number | null {
  const raw = String(env.MARKET_NEAR_MISS_CAP ?? "").trim();
  if (/^\d+$/.test(raw)) return Number(raw);
  return soldCount !== null && soldCount > SOLDGRAPH_DEFAULT_SOLD_COUNT ? DEFAULT_DEEP_NEAR_MISS_CAP : null;
}

export function marketSearchConfig(env: Env): MarketSearchConfig {
  const soldCount = soldgraphSoldCount(env);
  return { soldCount, queryStrategy: marketQueryStrategy(env), nearMissCap: nearMissCap(env, soldCount) };
}
