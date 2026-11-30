/**
 * Soldgraph client for the authorised-seller sold-history sync
 * (scripts/seller-images.mjs sold-probe / sold-sync / sold-pilot, migration 093).
 * Bundled for the script by scripts/lib/market-refresh-loader.mjs, like the
 * market refresh.
 *
 * Spend control, on top of the shared client's (rate limit, retries that are
 * never charged twice, atomic budget reservation before every billable call):
 *   - two kill switches: SOLDGRAPH_ENABLED (shared with valuation) AND
 *     SELLER_SOLD_SYNC_ENABLED must both be "true";
 *   - its own ledger and budget: provider_usage / provider_budgets rows under
 *     "soldgraph_seller_images", never valuation's "soldgraph";
 *   - no budget row for the month means a budget of 0: nothing is spent until
 *     the maintainer sets one (provider_budgets).
 * Building a client makes no network call.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSoldgraphClient, type SoldgraphClient } from "./client";
import { ProviderDisabledError } from "./errors";
import { SupabaseUsageStore, type SoldgraphLedger } from "./supabase-usage-store";

export const SELLER_SOLD_PROVIDER = "soldgraph_seller_images" satisfies SoldgraphLedger;
export const SELLER_SOLD_KILL_SWITCH_ENV = "SELLER_SOLD_SYNC_ENABLED";

export function sellerSoldEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SOLDGRAPH_ENABLED === "true" && env[SELLER_SOLD_KILL_SWITCH_ENV] === "true";
}

/** Requests per rolling minute: default 30, clamped to 1..60. */
export function sellerSoldRatePerMinute(requested?: number): number {
  const n = Number.isFinite(requested) ? Math.floor(requested as number) : 30;
  return Math.min(60, Math.max(1, n));
}

export interface SellerSoldClientOptions {
  /** Requests per rolling minute (default 30, at most 60). */
  ratePerMinute?: number;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
}

export function createSellerSoldClient(db: SupabaseClient, opts: SellerSoldClientOptions = {}): SoldgraphClient {
  const env = opts.env ?? process.env;
  if (!sellerSoldEnabled(env)) throw new ProviderDisabledError("disabled");
  const rate = sellerSoldRatePerMinute(opts.ratePerMinute);
  return createSoldgraphClient({
    usageStore: new SupabaseUsageStore(db, SELLER_SOLD_PROVIDER),
    defaultBudget: { limitCredits: 0, hardStop: true },
    ratePerMinute: rate,
    pageCap: 1,
    deadlineMs: 120_000,
    ...(opts.fetch ? { fetch: opts.fetch } : {}),
  });
}
