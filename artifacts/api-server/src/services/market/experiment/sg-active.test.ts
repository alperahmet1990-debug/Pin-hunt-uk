/**
 * Soldgraph active-listing experiment: plan, gate, runner routes, row
 * mapping, budget SQL. Fixtures and mocks only: nothing is sent anywhere.
 */
import { describe, expect, it, vi } from "vitest";
import type { SoldgraphClient, SoldgraphSearchResult } from "../../soldgraph/client";
import { fixtureSample } from "./fixture";
import { runGateRefusals, HARD_CREDIT_CEILING } from "./core";
import { MemoryLedger } from "./ledger";
import { runExperiment, type CallResult } from "./runner";
import { recordUsageRows, EXPERIMENT_ROUTE } from "./server-usage";
import {
  SG_ACTIVE_CREDIT_CEILING,
  planSoldgraphActive,
  sanitiseSgActiveRow,
  sgCallKey,
  sgChannelPlans,
  sgResultsForChannel,
  sgRowToItem,
} from "./sg-active";
import { ACTIVE_EXPERIMENT_KEY_PREFIX, ACTIVE_EXPERIMENT_ROUTE, budgetProposalSql, creditsSince } from "./budget";

const sample = fixtureSample();
const NOW = Date.UTC(2026, 11, 11, 12);

describe("plan", () => {
  const plan = planSoldgraphActive(sample.pins, { seed: "t" });
  const withSold = planSoldgraphActive(sample.pins, { seed: "t", ukSold: true });

  it("has E1/E2/V1/V2 by default; U1 only with ukSold", () => {
    expect(plan.scenarios).toEqual(["E1", "E2", "V1", "V2"]);
    expect(withSold.scenarios).toEqual(["E1", "E2", "V1", "V2", "U1"]);
    expect(plan.calls.some(c => c.route === "ebay/sold")).toBe(false);
  });

  it("is deterministic, never repeats a request and counts 1 credit per request", () => {
    expect(planSoldgraphActive(sample.pins, { seed: "t" }).calls.map(c => c.key)).toEqual(plan.calls.map(c => c.key));
    expect(new Set(plan.calls.map(c => c.key)).size).toBe(plan.calls.length);
    expect(plan.totals.worstCase).toBe(plan.calls.length);
    expect(plan.totals.unconditional + plan.totals.conditional).toBe(plan.totals.worstCase);
    // Requests shared between scenarios are sent once: the total is at most the per-scenario sum.
    expect(plan.totals.worstCase).toBeLessThanOrEqual(plan.byScenario.reduce((n, b) => n + b.worstCase, 0));
  });

  it("sends production's params per route", () => {
    const ebay = plan.calls.find(c => c.route === "ebay/listings")!;
    expect(ebay.params).toMatchObject({ buying_format: "buy_it_now", item_location: "domestic", count: 200, q: ebay.q, country: ebay.country });
    const vinted = plan.calls.filter(c => c.route === "vinted/listings");
    expect(vinted.every(c => !("count" in (c.params ?? {})) && !/(^|\s)-\w/.test(c.q))).toBe(true);
    expect(new Set(vinted.map(c => c.country))).toEqual(new Set(["uk", "fr"]));
    const sold = withSold.calls.filter(c => c.route === "ebay/sold");
    expect(sold.length).toBeGreaterThan(0);
    expect(sold.every(c => c.country === "uk" && c.params?.count === 200 && c.params?.item_location)).toBe(true);
  });

  it("E2 fallbacks are conditional; Vinted FR covers Paris pins only", () => {
    expect(plan.byScenario.find(b => b.scenario === "E2")!.conditional).toBeGreaterThan(0);
    expect(plan.byScenario.find(b => b.scenario === "E1")!.conditional).toBe(0);
    const v2 = plan.byScenario.find(b => b.scenario === "V2")!;
    expect(Object.keys(v2.byMarket)).toEqual(["FR"]);
    expect(withSold.totals.worstCase).toBeGreaterThan(plan.totals.worstCase);
  });
});

describe("gate", () => {
  const base = {
    execute: true, approvedBy: "Maintainer", maxCredits: 1700, plannedWorstCase: 1623, now: NOW, apiKeyPresent: true, outInsideRepo: false,
    usage: { checkedAt: new Date(NOW - 10 * 60_000).toISOString(), remaining: 50, extra_requests: 3690 },
    ceiling: SG_ACTIVE_CREDIT_CEILING,
  };

  it("allows a fresh, approved, capped run within its own ceiling", () => {
    expect(runGateRefusals(base)).toEqual([]);
    // #1131's default ceiling would refuse the same plan.
    expect(runGateRefusals({ ...base, ceiling: undefined }).join(" ")).toContain(`hard ceiling of ${HARD_CREDIT_CEILING}`);
  });

  it("refuses stale usage, missing approval, a low cap and too few requests left", () => {
    const r = runGateRefusals({
      ...base, approvedBy: null, maxCredits: 1000,
      usage: { checkedAt: new Date(NOW - 2 * 3_600_000).toISOString(), remaining: 0, extra_requests: 100 },
    }).join("\n");
    expect(r).toMatch(/approved-by/);
    expect(r).toMatch(/below the plan's worst case/);
    expect(r).toMatch(/more than 1 hour old/);
    expect(r).toMatch(/only 100 Soldgraph requests left/);
    expect(runGateRefusals({ ...base, maxCredits: 2600 }).join(" ")).toMatch(/above the hard ceiling of 2500/);
  });
});

describe("runner on Soldgraph routes (mock client)", () => {
  it("sends each call to its own route with its own params, hashes sellers, never a key twice", async () => {
    const plan = planSoldgraphActive(sample.pins.slice(0, 6), { seed: "t" });
    const sent: Array<{ route: string; params: Record<string, unknown> }> = [];
    const search = vi.fn(async (route: string, params?: unknown): Promise<SoldgraphSearchResult<unknown>> => {
      sent.push({ route, params: params as Record<string, unknown> });
      return { rows: [{ id: "123456789012", title: "Pin", displayed_price: { amount: 10, currency: "GBP" }, seller_username: "Someone", seller_feedback: 99 }], pages: 1, truncated: false, requestIds: ["r"] };
    });
    const ledger = new MemoryLedger();
    let t = NOW;
    let k = 0;
    const summary = await runExperiment(plan, {
      client: { search } as unknown as SoldgraphClient, ledger, newKey: () => `k${++k}`, now: () => (t += 1000), sleep: async ms => void (t += ms),
      sanitise: row => sanitiseSgActiveRow(row, "salt-1234567890abcdef"),
    }, { maxCredits: 1000 });
    expect(summary.stoppedBy).toBeUndefined();
    expect(new Set(sent.map(s => sgCallKey(s.route, String(s.params.country), String(s.params.q)))).size).toBe(sent.length);
    expect(new Set(sent.map(s => s.route))).toEqual(new Set(["ebay/listings", "vinted/listings"]));
    const rows = [...ledger.state.results.values()].flatMap(r => r.rows);
    expect(JSON.stringify(rows)).not.toMatch(/Someone|seller_username|seller_feedback/);
    expect(rows[0].pinhunt_seller_hash).toMatch(/^[0-9a-f]{16}$/);
    // Every intent records its route.
    expect(summary.sent).toBe(ledger.state.attempts);
  });
});

describe("rows → Browse-shaped items for the analysis", () => {
  it("maps eBay active rows (item price only, best offer, auction, variation, region)", () => {
    const it1 = sgRowToItem({ id: "123456789012", title: "Stitch pin", displayed_price: { amount: 12.5, currency: "GBP" }, displayed_shipping: { amount: 2, currency: "GBP" }, best_offer: true, location_text: "Located in United Kingdom", pinhunt_seller_hash: "abcd" }, "ebay", "uk")!;
    expect(it1).toMatchObject({ legacyId: "123456789012", price: 12.5, currency: "GBP", shipping: 2, buyingOptions: ["FIXED_PRICE", "BEST_OFFER"], sellerKey: "abcd", variation: false });
    expect(sgRowToItem({ id: "1", title: "x", format: "auction", displayed_price: { amount: 1, currency: "GBP" } }, "ebay", "uk")!.buyingOptions).toEqual(["AUCTION"]);
    expect(sgRowToItem({ id: "1", title: "x", displayed_price_range: { low: 1, high: 2 } }, "ebay", "uk")!.variation).toBe(true);
    expect(sgRowToItem({ title: "no id" }, "ebay", "uk")).toBeNull();
  });

  it("maps Vinted rows as offer-able, no seller, price before the buyer-protection fee", () => {
    const v = sgRowToItem({ id: "v9", title: "Pin", price: { amount: 8, currency: "GBP" }, total_item_price: { amount: 9.1, currency: "GBP" } }, "vinted", "uk")!;
    expect(v).toMatchObject({ itemId: "v9", legacyId: null, price: 8, buyingOptions: ["FIXED_PRICE", "BEST_OFFER"], sellerKey: null });
  });

  it("puts results back under the channel plan's keys", () => {
    const ch = sgChannelPlans(sample.pins.slice(0, 3), { seed: "t" });
    const c = ch.ebay!.calls[0];
    const country = (c.market === "UK" ? "uk" : c.market === "US" ? "us" : "fr") as "uk" | "us" | "fr";
    const results = new Map<string, CallResult>([[sgCallKey("ebay/listings", country, c.q), {
      key: "x", country, q: c.q, count: 200 as const, rank: 1 as const, conditional: false, scenarios: [], pinhuntIds: [], startedAt: new Date(NOW).toISOString(),
      latencyMs: 1, ok: true, rows: [{ id: "5", title: "t", displayed_price: { amount: 3, currency: "GBP" } }], rowCount: 1, truncated: false, requestIds: [], cacheHit: null,
    }]]);
    const mapped = sgResultsForChannel(ch.ebay!, "ebay", results);
    expect(mapped.get(c.key)).toMatchObject({ ok: true, rowCount: 1, items: [{ itemId: "5" }] });
  });
});

describe("budget proposal SQL (prepare only)", () => {
  const intent = (k: string, at: string) => ({ type: "intent" as const, at, key: k, scenarios: [], pinhuntIds: [], country: "uk" as const, q: "q", count: 200 as const, page: 1 as const, idempotencyKey: k });
  const done = (k: string, at: string) => ({ type: "done" as const, at, key: k, idempotencyKey: k, credits: 1, result: {} as never });
  const sold = [intent("a1", "2026-12-11T15:02:00Z"), done("a1", "2026-12-11T15:02:01Z"), intent("a2", "2026-12-11T15:03:00Z")];
  const active = [intent("b1", "2026-12-12T10:00:00Z"), done("b1", "2026-12-12T10:00:01Z")];
  const usage = { checkedAt: "2026-12-11T15:01:56Z", remaining: 50, extra_requests: 5000 };
  const sql = budgetProposalSql({
    target: "production", generatedAt: "2026-12-12T00:00:00Z", usage,
    soldExperiment: recordUsageRows(sold), activeExperiment: recordUsageRows(active, ACTIVE_EXPERIMENT_KEY_PREFIX),
    spentSinceSnapshot: creditsSince(sold, usage.checkedAt) + creditsSince(active, usage.checkedAt),
  });

  it("has three guarded, separate, re-runnable sections", () => {
    expect((sql.match(/^begin;$/gm) ?? []).length).toBe(3);
    expect((sql.match(/^commit;$/gm) ?? []).length).toBe(3);
    expect((sql.match(/is distinct from 'production'/g) ?? []).length).toBe(3);
    expect((sql.match(/if exists \(select 1 from storage\.buckets where id = 'pinhunt-staging-marker'\)/g) ?? []).length).toBe(3);
    // Usage inserts only add what is not yet recorded, and never twice.
    expect((sql.match(/where d\.delta > 0/g) ?? []).length).toBe(2);
    expect((sql.match(/on conflict \(provider, idempotency_key\) do nothing/g) ?? []).length).toBe(2);
    expect(sql).toContain(`'${EXPERIMENT_ROUTE}'`);
    expect(sql).toContain(`'${ACTIVE_EXPERIMENT_ROUTE}'`);
    // The budget is an upsert to a fixed value: re-running sets the same limit.
    expect(sql).toMatch(/on conflict \(provider, month\) do update\s+set limit_credits = excluded\.limit_credits/);
    expect(sql).not.toMatch(/limit_credits\s*=\s*provider_budgets\.limit_credits\s*\+/);
    // Nothing destructive outside comments (rollbacks are comment lines only).
    const code = sql.split("\n").filter(l => !l.trim().startsWith("--")).join("\n");
    expect(code).not.toMatch(/\b(delete|truncate|drop)\b/i);
  });

  it("proposes allowance-aligned limits for 2026-12 and 2027-01 from the snapshot minus later ledger spend", () => {
    expect(creditsSince(sold, usage.checkedAt)).toBe(2); // a1 done (1) + a2 unconfirmed (1)
    expect(sql).toContain("('2026-12', 5047)");
    expect(sql).toContain("('2027-01', 5047)");
    expect(sql).toMatch(/PROPOSED/);
  });

  it("is the same text for the same inputs (idempotent file)", () => {
    const again = budgetProposalSql({
      target: "production", generatedAt: "2026-12-12T00:00:00Z", usage,
      soldExperiment: recordUsageRows(sold), activeExperiment: recordUsageRows(active, ACTIVE_EXPERIMENT_KEY_PREFIX),
      spentSinceSnapshot: 3,
    });
    expect(again).toBe(sql);
  });

  it("refuses without a usage snapshot or with a bad month", () => {
    expect(() => budgetProposalSql({ target: "staging", generatedAt: "x", usage: null, soldExperiment: [], activeExperiment: [] })).toThrow(/usage/);
    expect(() => budgetProposalSql({ target: "staging", generatedAt: "x", usage, soldExperiment: [], activeExperiment: [], months: ["2026-13"] })).toThrow(/month/);
  });
});
