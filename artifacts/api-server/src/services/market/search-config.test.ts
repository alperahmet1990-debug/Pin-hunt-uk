/**
 * #1118 part 1: Soldgraph `count` (rows per page) and the near-miss cap.
 * Defaults must be today's behaviour: no `count` sent, no near-miss cap.
 * The real Soldgraph client runs against a faked fetch; nothing leaves the process.
 */
import { describe, expect, it, vi } from "vitest";
import { InMemoryUsageStore, createSoldgraphClient, type SoldgraphClock } from "../soldgraph/client";
import { readFixture } from "./__fixtures__/load";
import { createSoldgraphEbaySoldAdapter } from "./adapters/soldgraph-ebay-sold";
import { buildRefreshAdapters, PLANNING_CLIENT } from "./refresh/sources";
import { capNearMisses } from "./refresh/refresh";
import type { CollectedListing } from "./valuation-v2-service";
import {
  DEFAULT_DEEP_NEAR_MISS_CAP,
  marketQueryStrategy,
  marketSearchConfig,
  nearMissCap,
  soldgraphSoldCount,
} from "./search-config";

const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);

function harness() {
  const body = readFixture<unknown>("soldgraph/ebay-sold-us.json");
  const urls: string[] = [];
  const clock: SoldgraphClock = { now: () => NOW, sleep: async () => {} };
  const store = new InMemoryUsageStore(clock.now);
  store.setBudget("2026-10", { limitCredits: 10, hardStop: true });
  const fetchMock = vi.fn(async (url: string | URL | Request) => {
    urls.push(String(url));
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
  let n = 0;
  const client = createSoldgraphClient({
    usageStore: store,
    apiKey: "test-key-not-real",
    enabled: true,
    fetch: fetchMock as unknown as typeof fetch,
    clock,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    uuid: () => `uuid-${++n}`,
  });
  return { client, urls, store };
}

describe("search config (#1118)", () => {
  it("defaults to today's behaviour when nothing is set", () => {
    expect(marketSearchConfig({})).toEqual({ soldCount: null, queryStrategy: "title", nearMissCap: null });
  });

  it("accepts only 40, 60, 120 or 200 rows", () => {
    expect(soldgraphSoldCount({ SOLDGRAPH_SOLD_COUNT: "200" })).toBe(200);
    expect(soldgraphSoldCount({ SOLDGRAPH_SOLD_COUNT: " 60 " })).toBe(60);
    expect(soldgraphSoldCount({ SOLDGRAPH_SOLD_COUNT: "40" })).toBe(40);
    for (const bad of ["", "0", "100", "201", "-200", "200.0", "abc", "2e2"]) {
      expect(soldgraphSoldCount({ SOLDGRAPH_SOLD_COUNT: bad })).toBeNull();
    }
  });

  it("query strategy is title unless exactly enriched", () => {
    expect(marketQueryStrategy({})).toBe("title");
    expect(marketQueryStrategy({ MARKET_QUERY_STRATEGY: "Enriched" })).toBe("enriched");
    expect(marketQueryStrategy({ MARKET_QUERY_STRATEGY: "v2" })).toBe("title");
  });

  it("near-miss cap: none by default, 20 for deeper pages, explicit value wins", () => {
    expect(nearMissCap({})).toBeNull();
    expect(nearMissCap({ SOLDGRAPH_SOLD_COUNT: "40" })).toBeNull();
    expect(nearMissCap({ SOLDGRAPH_SOLD_COUNT: "200" })).toBe(DEFAULT_DEEP_NEAR_MISS_CAP);
    expect(nearMissCap({ SOLDGRAPH_SOLD_COUNT: "120", MARKET_NEAR_MISS_CAP: "5" })).toBe(5);
    expect(nearMissCap({ MARKET_NEAR_MISS_CAP: "0" })).toBe(0);
    expect(nearMissCap({ SOLDGRAPH_SOLD_COUNT: "200", MARKET_NEAR_MISS_CAP: "lots" })).toBe(DEFAULT_DEEP_NEAR_MISS_CAP);
  });
});

describe("eBay sold adapter count (#1118)", () => {

  it("omits count by default (Soldgraph returns 40)", async () => {
    const h = harness();
    const a = createSoldgraphEbaySoldAdapter(h.client, { country: "us", soldCount: null, clock: () => NOW });
    await a.search("Belle pin");
    expect(h.urls).toHaveLength(1);
    expect(new URL(h.urls[0]).searchParams.has("count")).toBe(false);
  });

  it("reads SOLDGRAPH_SOLD_COUNT from the environment when not given (unset in tests: no count)", async () => {
    const h = harness();
    const a = createSoldgraphEbaySoldAdapter(h.client, { country: "us", clock: () => NOW });
    await a.search("Belle pin");
    expect(new URL(h.urls[0]).searchParams.has("count")).toBe(false);
  });

  it("sends count=200 when configured, still one credit", async () => {
    const h = harness();
    const a = createSoldgraphEbaySoldAdapter(h.client, { country: "us", soldCount: 200, clock: () => NOW });
    await a.search("Belle pin");
    const u = new URL(h.urls[0]);
    expect(u.searchParams.get("count")).toBe("200");
    expect(u.searchParams.get("q")).toBe("Belle pin");
    expect(u.searchParams.get("item_location")).toBe("domestic");
    expect(a.creditsPerSearch).toBe(1);
    expect((await h.store.getMonthUsage("2026-10")).credits).toBe(1);
  });

  it("40-row and 200-row searches never share a search key", () => {
    const d = createSoldgraphEbaySoldAdapter(PLANNING_CLIENT, { country: "us", soldCount: null });
    const deep = createSoldgraphEbaySoldAdapter(PLANNING_CLIENT, { country: "us", soldCount: 200 });
    const forty = createSoldgraphEbaySoldAdapter(PLANNING_CLIENT, { country: "us", soldCount: 40 });
    const keys = new Set([d.searchKey("Belle pin"), deep.searchKey("Belle pin"), forty.searchKey("Belle pin")]);
    expect(keys.size).toBe(3);
    // The default key is unchanged from before #1118.
    expect(d.searchKey("Belle pin")).toBe("soldgraph|ebay/sold|us|item_location=domestic|belle pin");
    expect(deep.searchKey("Belle pin")).toBe("soldgraph|ebay/sold|us|count=200&item_location=domestic|belle pin");
  });

  it("refresh adapters take the count from the search config", () => {
    const [def] = buildRefreshAdapters(PLANNING_CLIENT, ["soldgraph:ebay_us_sold"], 1, undefined, marketSearchConfig({}));
    const [deep] = buildRefreshAdapters(PLANNING_CLIENT, ["soldgraph:ebay_us_sold"], 1, undefined, marketSearchConfig({ SOLDGRAPH_SOLD_COUNT: "200" }));
    expect(def.searchKey("x")).not.toContain("count=");
    expect(deep.searchKey("x")).toContain("count=200");
  });
});

describe("near-miss cap (#1118)", () => {
  const near = (sourceId: string, id: number, score: number): CollectedListing => ({
    listing: { sourceId, externalId: String(id) } as CollectedListing["listing"],
    market: "US",
    evidenceType: "sold",
    match: { mode: "v2", accepted: false, score, rejectionReason: "year_conflict", parsed: {} as never },
  });

  it("keeps everything with no cap (today)", () => {
    const rows = Array.from({ length: 50 }, (_, i) => near("s", i, i));
    expect(capNearMisses(rows, null)).toEqual({ kept: rows, dropped: 0 });
  });

  it("keeps the highest-scoring N per source, in the original order", () => {
    const rows = [near("a", 1, 10), near("a", 2, 50), near("b", 3, 5), near("a", 4, 30), near("b", 5, 1), near("a", 6, 50)];
    const r = capNearMisses(rows, 2);
    expect(r.kept.map(c => c.listing.externalId)).toEqual(["2", "3", "5", "6"]);
    expect(r.dropped).toBe(2);
  });

  it("cap 0 stores no near-misses", () => {
    expect(capNearMisses([near("a", 1, 1)], 0)).toEqual({ kept: [], dropped: 1 });
  });
});
