import { describe, expect, it } from "vitest";
import { fixturePin } from "../__fixtures__/load";
import { PLANNING_CLIENT, allFreeSources, buildRefreshAdapters, refreshSource } from "./sources";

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
