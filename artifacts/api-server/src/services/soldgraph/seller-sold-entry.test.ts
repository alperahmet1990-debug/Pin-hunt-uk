import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BudgetExceededError, ProviderDisabledError } from "./errors";
import { SELLER_SOLD_PROVIDER, createSellerSoldClient, sellerSoldEnabled, sellerSoldRatePerMinute } from "./seller-sold-entry";

const ON = { SOLDGRAPH_ENABLED: "true", SELLER_SOLD_SYNC_ENABLED: "true" } as NodeJS.ProcessEnv;

/** A Supabase stand-in whose budget reservation answers like reserve_provider_credit with no budget row. */
function fakeDb(answer: { allowed: boolean; used_credits: number; limit_credits: number; hard_stop: boolean }) {
  const rpc = vi.fn(async () => ({ data: [answer], error: null }));
  const from = vi.fn(() => { throw new Error("no table access expected"); });
  return { db: { rpc, from } as unknown as SupabaseClient, rpc, from };
}

afterEach(() => vi.unstubAllEnvs());

describe("seller sold-history Soldgraph client", () => {
  it("needs both kill switches", () => {
    expect(sellerSoldEnabled(ON)).toBe(true);
    expect(sellerSoldEnabled({ ...ON, SOLDGRAPH_ENABLED: "false" })).toBe(false);
    expect(sellerSoldEnabled({ ...ON, SELLER_SOLD_SYNC_ENABLED: undefined })).toBe(false);
    expect(sellerSoldEnabled({} as NodeJS.ProcessEnv)).toBe(false);
  });

  it("refuses to build a client when either switch is off, without touching the database", () => {
    const { db, rpc, from } = fakeDb({ allowed: true, used_credits: 0, limit_credits: 10, hard_stop: true });
    expect(() => createSellerSoldClient(db, { env: { ...ON, SELLER_SOLD_SYNC_ENABLED: "false" } })).toThrow(ProviderDisabledError);
    expect(() => createSellerSoldClient(db, { env: { ...ON, SOLDGRAPH_ENABLED: "false" } })).toThrow(ProviderDisabledError);
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
  });

  it("reserves on its own ledger with a default budget of 0 and makes no request when that is refused", async () => {
    vi.stubEnv("SOLDGRAPH_ENABLED", "true");
    vi.stubEnv("SOLDGRAPH_API_KEY", "test-key");
    const { db, rpc } = fakeDb({ allowed: false, used_credits: 0, limit_credits: 0, hard_stop: true });
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    const client = createSellerSoldClient(db, { env: ON, fetch: fetchSpy as unknown as typeof fetch });
    await expect(client.search("ebay/sold", { seller: "qualitypins4u", count: 200 }, { maxPages: 1 })).rejects.toBeInstanceOf(BudgetExceededError);
    expect(fetchSpy).not.toHaveBeenCalled();
    const reserve = rpc.mock.calls.find((c) => (c as unknown[])[0] === "reserve_provider_credit") as unknown[] | undefined;
    expect(reserve).toBeDefined();
    expect(reserve![1]).toMatchObject({ p_provider: SELLER_SOLD_PROVIDER, p_default_limit: 0, p_default_hard_stop: true });
    expect(SELLER_SOLD_PROVIDER).toBe("soldgraph_seller_images");
    expect(SELLER_SOLD_PROVIDER).toMatch(/^[a-z0-9_]{2,40}$/); // provider_budgets.provider check (migration 049)
  });

  it("clamps the request rate to 1–60 a minute", () => {
    const { db } = fakeDb({ allowed: true, used_credits: 0, limit_credits: 10, hard_stop: true });
    expect(() => createSellerSoldClient(db, { env: ON, ratePerMinute: 10_000 })).not.toThrow();
    expect(() => createSellerSoldClient(db, { env: ON, ratePerMinute: 0 })).not.toThrow();
    expect(sellerSoldRatePerMinute()).toBe(30);
    expect(sellerSoldRatePerMinute(45.7)).toBe(45);
    expect(sellerSoldRatePerMinute(10_000)).toBe(60);
    expect(sellerSoldRatePerMinute(0)).toBe(1);
    expect(sellerSoldRatePerMinute(Number.NaN)).toBe(30);
  });
});
