/** Demand-led asking refresh planner (demand.ts). Pure; mocks only. */
import { describe, expect, it, vi } from "vitest";
import {
  NO_SIGNALS,
  SearchCoalescer,
  askingRefreshIntervalDays,
  decayedCount,
  demandRefreshSources,
  demandScore,
  planDemandRefresh,
  type DemandCandidate,
} from "./demand";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const ON = { MARKET_DEMAND_REFRESH_ENABLED: "true", MARKET_DEMAND_REFRESH_SOURCES: "soldgraph:ebay_gb_active", MARKET_SOURCES_ENABLED_ACTIVE: "soldgraph:*" };

const cand = (pinId: string, over: Partial<DemandCandidate> = {}, sig: Partial<typeof NO_SIGNALS> = {}): DemandCandidate => ({
  pinId, market: "UK", soldBand: null, signals: { ...NO_SIGNALS, scans: 1, ...sig }, ...over,
});

describe("demand score", () => {
  it("decays counts with a 30-day half-life", () => {
    expect(decayedCount([NOW], NOW)).toBe(1);
    expect(decayedCount([daysAgo(30)], NOW)).toBeCloseTo(0.5);
    expect(decayedCount([daysAgo(60), "nonsense"], NOW)).toBeCloseTo(0.25);
  });

  it("follows the 19f weights", () => {
    expect(demandScore(NO_SIGNALS)).toBe(0);
    expect(demandScore({ ...NO_SIGNALS, priceRequests: 1 })).toBeCloseTo(5 * Math.log(2));
    expect(demandScore({ ...NO_SIGNALS, ukSellerStock: true, recent: true, dlpOrUkOrigin: true })).toBe(4);
  });

  it("interval: 14 days for wanted / for trade / viewed, else 30", () => {
    expect(askingRefreshIntervalDays(NO_SIGNALS)).toBe(30);
    expect(askingRefreshIntervalDays({ ...NO_SIGNALS, iso: 1 })).toBe(14);
    expect(askingRefreshIntervalDays({ ...NO_SIGNALS, forTrade: 0.2 })).toBe(14);
  });
});

describe("planDemandRefresh", () => {
  it("plans nothing by default (flag off, no sources, no opt-in)", () => {
    expect(planDemandRefresh([cand("a")], { now: NOW, env: {} })).toEqual([]);
    expect(planDemandRefresh([cand("a")], { now: NOW, env: { MARKET_DEMAND_REFRESH_ENABLED: "true" } })).toEqual([]);
    expect(demandRefreshSources({ MARKET_DEMAND_REFRESH_SOURCES: "soldgraph:ebay_gb_active" })).toEqual([]);
    expect(demandRefreshSources({ ...ON, MARKET_SOURCES_DISABLED_INGEST: "soldgraph:*" })).toEqual([]);
  });

  it("is a fallback: pins with a medium/high sold value are skipped", () => {
    const plan = planDemandRefresh([cand("a", { soldBand: "high" }), cand("b", { soldBand: "medium" }), cand("c", { soldBand: "low" }), cand("d")], { now: NOW, env: ON });
    expect(plan.map(p => p.pinId).sort()).toEqual(["c", "d"]);
  });

  it("ranks by demand, overdue-ness and the low-band boost", () => {
    const plan = planDemandRefresh([
      cand("quiet", {}, { scans: 1 }),
      cand("hot", {}, { priceRequests: 3, iso: 2 }),
      cand("low", { soldBand: "low" }, { scans: 1 }),
    ], { now: NOW, env: ON });
    expect(plan.map(p => p.pinId)).toEqual(["hot", "low", "quiet"]);
  });

  it("respects the interval and only plans sources of the pin's market", () => {
    const env = { ...ON, MARKET_DEMAND_REFRESH_SOURCES: "soldgraph:ebay_gb_active,soldgraph:ebay_us_active" };
    const plan = planDemandRefresh([
      cand("fresh", { lastAskingRefresh: { "soldgraph:ebay_gb_active": daysAgo(20) } }),
      cand("due", { lastAskingRefresh: { "soldgraph:ebay_gb_active": daysAgo(31) } }),
      cand("wanted", { lastAskingRefresh: { "soldgraph:ebay_gb_active": daysAgo(15) } }, { iso: 1 }),
    ], { now: NOW, env });
    expect(plan.map(p => [p.pinId, p.sourceId])).toEqual(expect.arrayContaining([["due", "soldgraph:ebay_gb_active"], ["wanted", "soldgraph:ebay_gb_active"]]));
    expect(plan).toHaveLength(2);
  });

  it("coalesces: never the same pin+market+source twice, nor one already in flight", () => {
    const plan = planDemandRefresh([cand("a"), cand("a"), cand("b")], { now: NOW, env: ON, inFlight: new Set(["b|UK|soldgraph:ebay_gb_active"]) });
    expect(plan.map(p => p.key)).toEqual(["a|UK|soldgraph:ebay_gb_active"]);
  });

  it("caps the number of searches", () => {
    const many = Array.from({ length: 10 }, (_, i) => cand(`p${i}`));
    expect(planDemandRefresh(many, { now: NOW, env: { ...ON, MARKET_DEMAND_REFRESH_MAX: "3" } })).toHaveLength(3);
  });
});

describe("SearchCoalescer", () => {
  it("runs one search per key at a time and shares the result", async () => {
    const c = new SearchCoalescer<number>();
    let release!: (n: number) => void;
    const search = vi.fn(() => new Promise<number>(r => { release = r; }));
    const a = c.run("k", search);
    const b = c.run("k", search);
    expect(search).toHaveBeenCalledTimes(1);
    expect(c.keys()).toEqual(new Set(["k"]));
    release(7);
    expect(await a).toBe(7);
    expect(await b).toBe(7);
    expect(c.keys().size).toBe(0);
    await c.run("k", async () => 8);
  });

  it("frees the key when a search fails", async () => {
    const c = new SearchCoalescer<number>();
    await expect(c.run("k", async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(await c.run("k", async () => 1)).toBe(1);
  });
});
