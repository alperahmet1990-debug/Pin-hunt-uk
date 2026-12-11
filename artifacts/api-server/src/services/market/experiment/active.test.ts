/**
 * Active-listing experiment: rounding policy, estimators (discount grid,
 * spread rule, postage), seller dedupe, auction / variation / bundle
 * exclusion, sanitising, plan counts, the gate, the runner (fake search)
 * and the analysis against sold truth. No network.
 */
import { describe, expect, it } from "vitest";
import type { CataloguePin } from "@workspace/pin-repository";
import { fixturePin } from "../__fixtures__/load";
import type { SamplePin } from "./core";
import { fixtureSample } from "./fixture";
import { formatEstimate, roundEstimate, roundedTotal, roundingImpact } from "./rounding";
import {
  ACTIVE_HARD_CALL_CEILING,
  activeExclusion,
  activeGateRefusals,
  browseParams,
  estimateAsking,
  evaluateActive,
  formatActivePlan,
  marketsFor,
  onePerSeller,
  planActive,
  refreshCallsPerMonth,
  sanitiseBrowseItem,
  spreadConflict,
  trimAsking,
  type ActiveGateInput,
  type ActiveItem,
  type AskingPoint,
  type EstimatorConfig,
} from "./active";
import { MemoryActiveLedger, runActive, type ActiveCallResult } from "./active-run";
import { activeValidationRows, analyseActive, formatActiveReport } from "./active-analyse";

const NOW = Date.UTC(2026, 11, 11, 12);
const sp = (p: CataloguePin, market: "US" | "UK" = "US", tags: string[] = []): SamplePin => ({
  pinhuntId: p.id, uuid: "", market, stratum: "popular", tags: ["popular", ...tags], searchedBefore: false, pin: p,
});

// ─── Rounding ────────────────────────────────────────────────────────────────

describe("rounding policy", () => {
  it("rounds the maintainer's examples", () => {
    const cases: Array<[number, number]> = [[8.49, 8], [17.95, 18], [29.75, 30], [38.5, 40], [73.2, 75], [127.42, 130], [246.8, 250], [1237.5, 1250]];
    for (const [v, r] of cases) expect(roundEstimate(v), String(v)).toBe(r);
  });
  it("never shows a positive value as 0", () => {
    expect(roundEstimate(0.01)).toBe(1);
    expect(roundEstimate(0.49)).toBe(1);
    expect(formatEstimate(0.4, "GBP")).toBe("under £1");
    expect(formatEstimate(0.99, "USD")).toBe("under $1");
    expect(formatEstimate(1.2, "EUR")).toBe("~€1");
    expect(roundEstimate(0)).toBeNull();
    expect(roundEstimate(-3)).toBeNull();
    expect(roundEstimate(NaN)).toBeNull();
    expect(formatEstimate(null, "GBP")).toBeNull();
  });
  it("uses the same bands in every currency, with a ~ prefix", () => {
    expect(formatEstimate(38.5, "GBP")).toBe("~£40");
    expect(formatEstimate(38.5, "USD")).toBe("~$40");
    expect(formatEstimate(1237.5, "EUR")).toBe("~€1,250");
    expect(formatEstimate(19.5, "GBP")).toBe("~£20");
    expect(formatEstimate(99, "GBP")).toBe("~£100");
  });
  it("rounds totals once from unrounded values", () => {
    const v = [8.49, 8.49, 8.49, 8.49];
    expect(roundedTotal(v)).toBe(35); // 33.96 → 35
    const r = roundingImpact(v);
    expect(r.sumOfRounded).toBe(32);
    expect(r.totalDiscrepancy).toBe(-3);
    expect(r.changed).toBe(4);
    expect(roundingImpact([19.6]).crossesBand).toBe(1);
  });
});

// ─── Estimators ──────────────────────────────────────────────────────────────

const P = (price: number, bestOffer = false, shipping: number | null = null): AskingPoint => ({ price, shipping, bestOffer });
const cfg = (o: Partial<EstimatorConfig> = {}): EstimatorConfig => ({ method: "proposal", discount: 0.15, spread: "ratio2", postage: "exclude", ...o });

describe("estimators", () => {
  it("0 → insufficient, 1 → indicative asking only", () => {
    expect(estimateAsking([], cfg()).basis).toBe("insufficient");
    const one = estimateAsking([P(12)], cfg());
    expect(one).toMatchObject({ basis: "asking_indicative", value: null, indicative: 12 });
  });
  it("2 → mean less the discount; ≥3 → median less the discount", () => {
    expect(estimateAsking([P(10), P(14)], cfg()).value).toBe(10.2); // 12 × 0.85
    expect(estimateAsking([P(10), P(12), P(30)], cfg()).value).toBe(10.2); // median 12
    expect(estimateAsking([P(10), P(12), P(14), P(16)], cfg()).value).toBe(11.05); // median 13
  });
  it("covers the discount grid", () => {
    const pts = [P(20), P(20)];
    expect([0, 0.1, 0.15, 0.2, 0.25].map(d => estimateAsking(pts, cfg({ discount: d })).value)).toEqual([20, 18, 17, 16, 15]);
  });
  it("v22 discounts only Best Offer listings and takes the mean", () => {
    expect(estimateAsking([P(10, true), P(20, false)], cfg({ method: "v22" })).value).toBe(14.25); // (8.5 + 20) / 2
  });
  it("spread rule: two listings more than 2× apart give no estimate (ratio2), 3× under ratio3", () => {
    expect(spreadConflict([10, 21], "ratio2")).toBe(true);
    expect(spreadConflict([10, 21], "ratio3")).toBe(false);
    expect(spreadConflict([10, 31], "ratio3")).toBe(true);
    expect(spreadConflict([10, 99], "none")).toBe(false);
    const e = estimateAsking([P(10), P(25)], cfg());
    expect(e).toMatchObject({ basis: "asking_indicative", spreadConflict: true, value: null });
    expect(estimateAsking([P(10), P(25)], cfg({ spread: "ratio3" })).basis).toBe("asking_estimate");
  });
  it("trims outliers: 3–4 points at 3× / ⅓ of the median, 5+ by IQR", () => {
    expect(trimAsking([10, 11, 40].map(figure => ({ figure }))).map(p => p.figure)).toEqual([10, 11]);
    expect(trimAsking([10, 11, 12, 13, 200].map(figure => ({ figure }))).map(p => p.figure)).toEqual([10, 11, 12, 13]);
    // Trimmed to 2 that then pass: an estimate from the 2 left.
    expect(estimateAsking([P(10), P(11), P(40)], cfg())).toMatchObject({ basis: "asking_estimate", kept: 2, trimmed: 1 });
  });
  it("postage: excluded by default, added (unknown = 0, counted) when included", () => {
    expect(estimateAsking([P(10, false, 2), P(10, false, null)], cfg()).value).toBe(8.5);
    const inc = estimateAsking([P(10, false, 2), P(10, false, null)], cfg({ postage: "include" }));
    expect(inc.value).toBe(9.35);
    expect(inc.unknownPostage).toBe(1);
  });
});

// ─── Items: sanitise, exclude, dedupe ────────────────────────────────────────

const raw = (id: string, o: Record<string, unknown> = {}) => ({
  itemId: `v1|${id}|0`, legacyItemId: id, title: "Disney Hatbox Ghost pin LE 2000 Haunted Mansion 50th",
  price: { value: "25.00", currency: "USD" }, buyingOptions: ["FIXED_PRICE"], condition: "New", conditionId: "1000",
  itemLocation: { country: "US", postalCode: "123**", city: "X" }, image: { imageUrl: "https://i.ebayimg.com/x.jpg" },
  itemWebUrl: `https://www.ebay.com/itm/${id}`, seller: { username: "dealer1", feedbackScore: 900, feedbackPercentage: "99.9" },
  shippingOptions: [{ shippingCost: { value: "4.50", currency: "USD" } }, { shippingCost: { value: "3.00", currency: "USD" } }],
  ...o,
});

describe("Browse items", () => {
  it("sanitises: seller username hashed with the salt, feedback and location detail dropped", () => {
    const it1 = sanitiseBrowseItem(raw("1"), "salt-a")!;
    expect(it1).toMatchObject({ legacyId: "1", price: 25, currency: "USD", shipping: 3, country: "US", variation: false });
    expect(JSON.stringify(it1)).not.toMatch(/dealer1|feedback|postalCode|city/);
    expect(it1.sellerKey).toMatch(/^[0-9a-f]{16}$/);
    expect(sanitiseBrowseItem(raw("2"), "salt-a")!.sellerKey).toBe(it1.sellerKey);
    expect(sanitiseBrowseItem(raw("2"), "salt-b")!.sellerKey).not.toBe(it1.sellerKey);
    expect(sanitiseBrowseItem({ title: "x" }, "s")).toBeNull();
    expect(sanitiseBrowseItem(raw("3", { seller: {} }), "s")!.sellerKey).toBeNull();
  });
  it("excludes auctions, variations, for-parts, other currencies and other countries", () => {
    const s = (o: Record<string, unknown>) => sanitiseBrowseItem(raw("1", o), "s") as ActiveItem;
    expect(activeExclusion(s({}), "US")).toBeNull();
    expect(activeExclusion(s({ buyingOptions: ["AUCTION", "FIXED_PRICE"] }), "US")).toBe("auction");
    expect(activeExclusion(s({ bidCount: 2 }), "US")).toBe("auction");
    expect(activeExclusion(s({ itemGroupHref: "https://api.ebay.com/x", itemGroupType: "SELLER_DEFINED_VARIATIONS" }), "US")).toBe("variation");
    expect(activeExclusion(s({ conditionId: "7000" }), "US")).toBe("for_parts");
    expect(activeExclusion(s({}), "UK")).toBe("currency_mismatch");
    expect(activeExclusion(s({ price: { value: "20", currency: "GBP" } }), "UK")).toBe("region");
    expect(activeExclusion(s({ price: {} }), "US")).toBe("no_price");
  });
  it("rejects bundles and lots through the matcher, keeps one listing per seller", () => {
    const pin = sp({ ...fixturePin("hatbox"), id: "PHUK-H" });
    const items = [
      sanitiseBrowseItem(raw("1", { price: { value: "30", currency: "USD" } }), "s")!,
      sanitiseBrowseItem(raw("2", { price: { value: "24", currency: "USD" } }), "s")!, // same seller, cheaper
      sanitiseBrowseItem(raw("3", { seller: { username: "other" }, price: { value: "28", currency: "USD" } }), "s")!,
      sanitiseBrowseItem(raw("4", { title: "Lot of 10 Disney pins Hatbox Ghost Haunted Mansion bundle", seller: { username: "z" } }), "s")!,
      sanitiseBrowseItem(raw("1"), "s")!, // duplicate item
    ];
    const o = evaluateActive(pin, "US", "L2", { status: "ok", items, calls: 1, usedFallback: false });
    expect(o.excluded.duplicate).toBe(1);
    expect(o.accepted).toHaveLength(3);
    expect(o.rejected.map(r => r.match.rejectionReason)).toEqual([expect.stringMatching(/bundle|job_lot/)]);
    expect(o.independent.map(m => m.item.legacyId).sort()).toEqual(["2", "3"]);
    expect(onePerSeller([{ item: { sellerKey: null, price: 1 } }, { item: { sellerKey: null, price: 2 } }])).toHaveLength(2);
  });
});

// ─── Plan and gate ───────────────────────────────────────────────────────────

describe("plan", () => {
  it("counts calls per market and scenario, sharing identical searches", () => {
    const hat = sp({ ...fixturePin("hatbox"), id: "PHUK-H" });
    const paris = sp({ ...fixturePin("hatbox"), id: "PHUK-P", origin: "Disneyland Paris" }, "UK");
    expect(marketsFor(hat)).toEqual(["UK", "US"]);
    expect(marketsFor(paris)).toEqual(["UK", "FR"]);
    expect(marketsFor(hat, { ukForAll: false })).toEqual(["US"]);
    const plan = planActive([hat], { seed: "t" });
    // L1 50 + L2 200 share the v1 query text but differ in limit; per market 4 scenarios + fallback.
    const perMarket = plan.totals.byMarket;
    expect(perMarket.US.worstCase).toBe(plan.calls.filter(c => c.market === "US").length);
    expect(plan.totals.worstCase).toBe(perMarket.UK.worstCase + perMarket.US.worstCase + perMarket.FR.worstCase);
    expect(plan.calls.every(c => c.limit === 50 || c.limit === 200)).toBe(true);
    expect(plan.calls.filter(c => c.limit === 50)).toHaveLength(2);
    const two = planActive([hat, sp({ ...fixturePin("hatbox"), id: "PHUK-H2" })], { seed: "t" });
    expect(two.totals.worstCase).toBe(plan.totals.worstCase);
    expect(two.totals.shared).toBeGreaterThan(0);
    expect(browseParams({ q: "x", limit: 200, market: "UK" })).toEqual({ q: "x", limit: "200", filter: "buyingOptions:{FIXED_PRICE},itemLocationCountry:GB" });
  });
  it("plans the fixture sample offline under the ceiling", () => {
    const plan = planActive(fixtureSample().pins, { seed: "fixture" });
    expect(plan.totals.worstCase).toBeLessThanOrEqual(ACTIVE_HARD_CALL_CEILING);
    expect(formatActivePlan(plan, "fixture").join("\n")).toMatch(/Approval gate/);
  });
});

describe("gate", () => {
  const ok: ActiveGateInput = { execute: true, approvedBy: "Alex Example", maxCalls: 1500, plannedWorstCase: 1200, credentialsPresent: true, sandbox: false, outInsideRepo: false };
  it("allows a complete approval", () => expect(activeGateRefusals(ok)).toEqual([]));
  it("refuses each missing condition", () => {
    expect(activeGateRefusals({ ...ok, execute: false })[0]).toMatch(/--execute/);
    expect(activeGateRefusals({ ...ok, approvedBy: "" })[0]).toMatch(/approved-by/);
    expect(activeGateRefusals({ ...ok, maxCalls: null })[0]).toMatch(/max-calls/);
    expect(activeGateRefusals({ ...ok, maxCalls: 1000 })[0]).toMatch(/below the plan's worst case/);
    expect(activeGateRefusals({ ...ok, maxCalls: 1500, alreadyCalled: 600, remainingWorstCase: 1000 })[0]).toMatch(/already called/);
    expect(activeGateRefusals({ ...ok, maxCalls: ACTIVE_HARD_CALL_CEILING + 1 }).join()).toMatch(/hard ceiling/);
    expect(activeGateRefusals({ ...ok, credentialsPresent: false })[0]).toMatch(/EBAY_CLIENT_ID/);
    expect(activeGateRefusals({ ...ok, sandbox: true })[0]).toMatch(/sandbox/);
    expect(activeGateRefusals({ ...ok, outInsideRepo: true })[0]).toMatch(/outside the repository/);
  });
});

// ─── Runner and analysis (fake search) ───────────────────────────────────────

describe("runner and analysis", () => {
  const hat = sp({ ...fixturePin("hatbox"), id: "PHUK-H" });
  const plan = planActive([hat], { seed: "t", ukForAll: false });

  it("writes intents before sending, stops at the cap and the daily share, and resumes", async () => {
    const ledger = new MemoryActiveLedger();
    let t = NOW;
    const sent: string[] = [];
    const deps = {
      ledger, salt: "s", now: () => t, sleep: async (ms: number) => { t += ms; },
      search: async (_mp: string, params: Record<string, string>) => {
        expect(ledger.entries.at(-1)?.type).toBe("intent");
        sent.push(params.q);
        return { itemSummaries: [raw("1"), raw("2", { seller: { username: "b" }, price: { value: "29", currency: "USD" } })], total: 2 };
      },
    };
    const capped = await runActive(plan, deps, { maxCalls: 1 });
    expect(capped).toMatchObject({ sent: 1, stoppedBy: "cap" });
    const day = await runActive(plan, deps, { maxCalls: 100, dailyShare: 2 });
    expect(day.stoppedBy).toBe("daily_share");
    t += 86_400_000;
    const rest = await runActive(plan, deps, { maxCalls: 100 });
    expect(rest.stoppedBy).toBeUndefined();
    expect(ledger.state.calls).toBe(sent.length);
    expect(JSON.stringify(ledger.entries)).not.toMatch(/dealer1/);
    // No fallback needed: every first search returned rows.
    expect(rest.fallbacksNeeded).toBe(0);
  });

  it("analyses coverage, error vs sold and the validation sheet", () => {
    const results = new Map<string, ActiveCallResult>(plan.calls.map(c => [c.key, {
      key: c.key, startedAt: new Date(NOW).toISOString(), latencyMs: 1, ok: true, rowCount: 3, total: 3,
      items: [raw("1"), raw("2", { seller: { username: "b" }, price: { value: "29", currency: "USD" } }), raw("3", { title: "Mickey fridge magnet", seller: { username: "c" } })].map(x => sanitiseBrowseItem(x, "s")!),
    }]));
    const truth = new Map([["PHUK-H", { market: "US" as const, currency: "USD", fair: 22, band: "medium", soldCount: 4 }]]);
    const a = analyseActive([hat], plan, results, { truth });
    const l2 = a.coverage.find(c => c.market === "US" && c.scenario === "L2")!;
    expect(l2).toMatchObject({ pins: 1, ge1: 1, ge2: 1, ge3: 0, estimates: 1 });
    const g = a.grid.find(x => x.scenario === "L2" && x.config.method === "proposal" && x.config.discount === 0.15 && x.config.spread === "ratio2" && x.config.postage === "exclude")!;
    // mean(25, 29) × 0.85 = 22.95 vs 22 → +4.3%
    expect(g.strong.n).toBe(1);
    expect(g.strong.medianSignedPct).toBeCloseTo(0.95 / 22, 5);
    expect(a.incremental.find(r => r.scenario === "L2")!.gainEstimate).toBe(0);
    const rows = activeValidationRows(a.outcomes, new Map([[hat.pinhuntId, hat]]), "t", { accepted: 5, rejected: 5 });
    expect(rows[0][0]).toBe("id");
    expect(rows.slice(1).map(r => r[1]).sort()).toEqual(["accepted", "accepted", "rejected"]);
    expect(rows.slice(1).some(r => r[0] === "PHUK-H|1")).toBe(true);
    expect(formatActiveReport(a, { plan, sampleSource: "test", generatedAt: "now", primary: "L2" })).toMatch(/Rounding impact/);
  });

  it("models refresh calls a month", () => {
    expect(refreshCallsPerMonth(1000, 1, 1, [{ share: 1, days: 30 }])).toBe(1000);
    expect(refreshCallsPerMonth(1000, 2, 1, [{ share: 0.5, days: 7 }, { share: 0.5, days: 30 }])).toBe(Math.round(2000 * (0.5 * 30 / 7 + 0.5)));
  });
});
