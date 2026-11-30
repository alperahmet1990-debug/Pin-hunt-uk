import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetExceededError, ProviderDisabledError } from "./errors";
import {
  SELLER_SOLD_PROVIDER,
  createSellerSoldClient,
  sellerSoldEnabled,
  sellerSoldRatePerMinute,
} from "./seller-sold-entry";

const ON = { SOLDGRAPH_ENABLED: "true", SELLER_SOLD_SYNC_ENABLED: "true" };

/**
 * A database whose provider_budgets has no row: reserve_provider_credit falls back to
 * the caller's default budget, as the SQL function does (migration 049).
 */
function noBudgetDb() {
  const rpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    if (fn === "reserve_provider_credit") {
      const limit = Number(args.p_default_limit);
      const allowed = Number(args.p_credits) <= limit || args.p_default_hard_stop === false;
      return { data: [{ allowed, used_credits: 0, limit_credits: limit, hard_stop: args.p_default_hard_stop }], error: null };
    }
    return { data: [{ credits: 0, requests: 0 }], error: null };
  });
  const builder = { select: () => builder, eq: () => builder, maybeSingle: async () => ({ data: null, error: null }) };
  const db = { rpc, from: vi.fn(() => builder) } as unknown as SupabaseClient;
  return { db, rpc };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("seller sold-history Soldgraph client", () => {
  it("needs both kill switches", () => {
    expect(sellerSoldEnabled(ON)).toBe(true);
    expect(sellerSoldEnabled({ SOLDGRAPH_ENABLED: "true" })).toBe(false);
    expect(sellerSoldEnabled({ SELLER_SOLD_SYNC_ENABLED: "true" })).toBe(false);
    expect(sellerSoldEnabled({ SOLDGRAPH_ENABLED: "true", SELLER_SOLD_SYNC_ENABLED: "1" })).toBe(false);
  });

  it("refuses to build a client unless both kill switches are on", () => {
    const { db } = noBudgetDb();
    for (const env of [{}, { SOLDGRAPH_ENABLED: "true" }, { SELLER_SOLD_SYNC_ENABLED: "true" }]) {
      expect(() => createSellerSoldClient(db, { env })).toThrow(ProviderDisabledError);
    }
    expect(() => createSellerSoldClient(db, { env: ON })).not.toThrow();
  });

  it("with no budget row the budget is 0: the first billable call is refused, on its own ledger, before any network call", async () => {
    vi.stubEnv("SOLDGRAPH_ENABLED", "true");
    vi.stubEnv("SOLDGRAPH_API_KEY", "sg_test_dummy");
    const { db, rpc } = noBudgetDb();
    const fetchMock = vi.fn();
    const client = createSellerSoldClient(db, { env: ON, fetch: fetchMock as unknown as typeof fetch });

    await expect(client.search("ebay/sold", { seller: "qualitypins4u" })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(fetchMock).not.toHaveBeenCalled();

    const reserve = rpc.mock.calls.find(([fn]) => fn === "reserve_provider_credit");
    expect(reserve?.[1]).toMatchObject({ p_provider: SELLER_SOLD_PROVIDER, p_default_limit: 0, p_default_hard_stop: true });
    for (const [, args] of rpc.mock.calls) expect(args.p_provider).toBe("soldgraph_seller_images");
  });

  it("uses 30 requests a minute by default and never more than 60", () => {
    expect(sellerSoldRatePerMinute()).toBe(30);
    expect(sellerSoldRatePerMinute(45.7)).toBe(45);
    expect(sellerSoldRatePerMinute(500)).toBe(60);
    expect(sellerSoldRatePerMinute(0)).toBe(1);
    expect(sellerSoldRatePerMinute(Number.NaN)).toBe(30);
  });
});
