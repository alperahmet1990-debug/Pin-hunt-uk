import { describe, expect, it } from "vitest";
import { fixturePin } from "../__fixtures__/load";
import { PLANNING_CLIENT, allFreeSources, buildRefreshAdapters, refreshSource } from "./sources";
import { applyBlockers } from "./refresh";

describe("eBay live refresh sources (#856)", () => {
  it("are free active-listing sources for UK and US", () => {
    const [gb, us] = buildRefreshAdapters(PLANNING_CLIENT, ["ebay_browse:ebay_gb_active", "ebay_browse:ebay_us_active"], 1);
    expect([gb.sourceId, gb.market, gb.currency, gb.evidenceType, gb.creditsPerSearch]).toEqual(["ebay_browse:ebay_gb_active", "UK", "GBP", "active", 0]);
    expect([us.sourceId, us.market, us.currency, us.evidenceType, us.creditsPerSearch]).toEqual(["ebay_browse:ebay_us_active", "US", "USD", "active", 0]);
  });

  it("send at most --queries-per-source searches per pin", () => {
    const [gb] = buildRefreshAdapters(PLANNING_CLIENT, ["ebay_browse:ebay_gb_active"], 1);
    expect(gb.buildQueries(fixturePin("hatbox")).length).toBeLessThanOrEqual(1);
    const [gb3] = buildRefreshAdapters(PLANNING_CLIENT, ["ebay_browse:ebay_gb_active"], 3);
    expect(gb3.buildQueries(fixturePin("hatbox")).length).toBeGreaterThanOrEqual(1);
  });

  it("allFreeSources is true only when every source is eBay live", () => {
    expect(allFreeSources(["ebay_browse:ebay_gb_active", "ebay_browse:ebay_us_active"])).toBe(true);
    expect(allFreeSources(["ebay_browse:ebay_gb_active", "soldgraph:ebay_gb_sold"])).toBe(false);
    expect(allFreeSources([])).toBe(false);
    expect(refreshSource("soldgraph:ebay_gb_sold")?.provider).toBe("soldgraph");
  });
});

describe("Soldgraph eBay active refresh sources", () => {
  it("are one-credit active sources for UK, FR and US with the domestic filter", () => {
    const ids = ["soldgraph:ebay_gb_active", "soldgraph:ebay_fr_active", "soldgraph:ebay_us_active"];
    const adapters = buildRefreshAdapters(PLANNING_CLIENT, ids, 1);
    expect(adapters.map(a => [a.sourceId, a.market, a.currency, a.evidenceType, a.creditsPerSearch])).toEqual([
      ["soldgraph:ebay_gb_active", "UK", "GBP", "active", 1],
      ["soldgraph:ebay_fr_active", "FR", "EUR", "active", 1],
      ["soldgraph:ebay_us_active", "US", "USD", "active", 1],
    ]);
    for (const id of ids) expect(refreshSource(id)).toMatchObject({ provider: "soldgraph", route: "ebay/listings", itemLocation: "domestic" });
    expect(allFreeSources(ids)).toBe(false);
  });

  it("--apply refuses them unless opted in, and honours the ingest source controls", () => {
    const plan = { missingSources: [], disabledSources: [], worstCaseCredits: 1, overBudget: false, remainingCredits: 100 };
    const env = { SOLDGRAPH_ENABLED: "true", SOLDGRAPH_API_KEY: "k" };
    const opts = { confirmCredits: 1, sources: ["soldgraph:ebay_gb_active", "soldgraph:ebay_gb_sold"] };
    expect(applyBlockers(plan, opts, env)).toEqual(["not allowed to ingest (source controls / MARKET_SOURCES_ENABLED_ACTIVE): soldgraph:ebay_gb_active"]);
    expect(applyBlockers(plan, opts, { ...env, MARKET_SOURCES_ENABLED_ACTIVE: "soldgraph:ebay_gb_active" })).toEqual([]);
    expect(applyBlockers(plan, opts, { ...env, MARKET_SOURCES_ENABLED_ACTIVE: "soldgraph:*", MARKET_SOURCES_DISABLED_INGEST: "soldgraph:ebay_gb_sold" }))
      .toEqual(["not allowed to ingest (source controls / MARKET_SOURCES_ENABLED_ACTIVE): soldgraph:ebay_gb_sold"]);
  });
});
