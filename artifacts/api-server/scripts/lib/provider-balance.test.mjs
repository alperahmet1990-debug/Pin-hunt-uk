import { describe, expect, it, vi } from "vitest";
import { allBalances, browseRates, pixianBalance, soldgraphBalance } from "./provider-balance.mjs";

const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });

describe("provider balances", () => {
  it("reports not configured without keys, and makes no request", async () => {
    const f = vi.fn();
    const r = await allBalances({}, f);
    expect(r.pixian).toEqual({ configured: false });
    expect(r.soldgraph).toEqual({ configured: false });
    expect(r.ebayBrowse).toEqual({ configured: false });
    expect(f).not.toHaveBeenCalled();
  });

  it("keeps only the balance fields", async () => {
    const f = vi.fn(async () => reply(200, { credits: 12.5, state: "active", creditPack: "1000", useBefore: "2027-01-01T00:00:00Z", extra: "x" }));
    expect(await pixianBalance({ id: "i", secret: "s", fetchImpl: f })).toEqual({ configured: true, credits: 12.5, state: "active", creditPack: "1000", useBefore: "2027-01-01T00:00:00Z" });
    const g = vi.fn(async () => reply(200, { plan: "pro", used: 10, limit: 100, remaining: 90, extra_requests: 0, window: "rolling_30_days", rate_limit_per_minute: 60, shared_allowance: false }));
    expect(await soldgraphBalance({ key: "k", fetchImpl: g })).toEqual({ configured: true, plan: "pro", used: 10, limit: 100, remaining: 90, extra_requests: 0, window: "rolling_30_days", rate_limit_per_minute: 60 });
  });

  it("never puts a key in the output", async () => {
    const f = vi.fn(async () => reply(401, { message: "bad key sg_secret" }));
    const r = await allBalances({ PIXIAN_API_ID: "pid", PIXIAN_API_SECRET: "psecret", SOLDGRAPH_API_KEY: "sg_secret", EBAY_CLIENT_ID: "eid", EBAY_CLIENT_SECRET: "esecret" }, f);
    const text = JSON.stringify(r);
    for (const secret of ["pid", "psecret", "sg_secret", "eid", "esecret"]) expect(text).not.toContain(secret);
    expect(r.pixian.error).toBe("HTTP 401");
  });

  it("flattens eBay's rate-limit report", () => {
    expect(browseRates({ rateLimits: [{ resources: [{ name: "buy.browse", rates: [{ count: 10, limit: 5000, remaining: 4990, reset: "2026-12-05T08:00:00Z", timeWindow: 86400 }] }] }] }))
      .toEqual([{ resource: "buy.browse", count: 10, limit: 5000, remaining: 4990, reset: "2026-12-05T08:00:00Z" }]);
    expect(browseRates({})).toEqual([]);
  });
});
