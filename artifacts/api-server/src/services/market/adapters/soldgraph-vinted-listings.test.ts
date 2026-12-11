/**
 * Vinted adapter fix: documented route and row shape, item price before the
 * buyer-protection fee, fee/total/price-cut recorded separately, no seller,
 * 96-row pages (no count), minus-words stripped by default. No network.
 */
import { describe, expect, it, vi } from "vitest";
import { InMemoryUsageStore, createSoldgraphClient, type SoldgraphClock } from "../../soldgraph/client";
import { fixturePin, readFixture } from "../__fixtures__/load";
import { buildEnrichedEnglishQueries } from "../queries";
import {
  SOLDGRAPH_VINTED_ROUTE,
  VINTED_PAGE_ROWS,
  createSoldgraphVintedAdapter,
  stripMinusWords,
  vintedStripMinusWords,
} from "./soldgraph-vinted-active";
import { SOLDGRAPH_WHATNOT_ROUTE } from "./soldgraph-whatnot-active";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);

function harness(fixtureName: string) {
  const body = readFixture<unknown>(`soldgraph/${fixtureName}`);
  const urls: string[] = [];
  const clock: SoldgraphClock = { now: () => NOW, sleep: async () => {} };
  const store = new InMemoryUsageStore(clock.now);
  store.setBudget("2026-12", { limitCredits: 10, hardStop: true });
  const fetchMock = vi.fn(async (url: string | URL | Request) => {
    urls.push(String(url));
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  });
  const client = createSoldgraphClient({
    usageStore: store, apiKey: "test-key-not-real", enabled: true, fetch: fetchMock as unknown as typeof fetch, clock,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
  return { client, urls, store, clock: () => NOW };
}

describe("Soldgraph Vinted adapter (documented /v1/vinted/listings)", () => {
  it("calls vinted/listings with no count (96-row pages), one page = one credit", async () => {
    const h = harness("vinted-uk-listings.json");
    const a = createSoldgraphVintedAdapter(h.client, { country: "uk", clock: h.clock, params: { count: 200 } });
    const res = await a.search("Hatbox Ghost pin");
    expect(SOLDGRAPH_VINTED_ROUTE).toBe("vinted/listings");
    expect(VINTED_PAGE_ROWS).toBe(96);
    const url = new URL(h.urls[0]);
    expect(url.pathname).toBe("/v1/vinted/listings");
    expect(url.searchParams.has("count")).toBe(false);
    expect(h.urls).toHaveLength(1);
    expect(res.truncated).toBe(true); // next_page set, but only one page is ever bought
    expect(a.creditsPerSearch).toBe(1);
  });

  it("price = item price before the fee; fee, total and price cut recorded separately; no seller", async () => {
    const h = harness("vinted-uk-listings.json");
    const a = createSoldgraphVintedAdapter(h.client, { country: "uk", clock: h.clock });
    const res = await a.search("Hatbox Ghost pin");
    expect(res.rejected).toEqual({ currency_mismatch: 1 });
    expect(res.listings[0]).toMatchObject({
      sourceId: "soldgraph:vinted_gb_active", externalId: "5550001", price: 12, shipping: null, currency: "GBP",
      buyerProtectionFee: 1.3, totalWithFee: 13.3, originalPrice: 15, priceCut: true, promoted: true, sellerKey: null,
      url: "https://www.vinted.co.uk/items/5550001-disney-pin-hatbox-ghost", condition: "New without tags",
    });
    expect(res.listings[0].imageUrl).toMatch(/^https:\/\/images1\.vinted\.net\//);
    expect(res.listings[1]).toMatchObject({ externalId: "5550002", price: 10, totalWithFee: 11.2, originalPrice: null, priceCut: null });
    for (const l of res.listings) expect(l.price).toBeLessThan(l.totalWithFee as number);
  });

  it("strips minus-words by default (configurable) and dedupes the resulting queries", () => {
    expect(stripMinusWords("Hatbox Ghost Haunted Mansion pin -lot -jumbo")).toBe("Hatbox Ghost Haunted Mansion pin");
    expect(stripMinusWords("pin - Stitch")).toBe("pin - Stitch");
    expect(vintedStripMinusWords({})).toBe(true);
    expect(vintedStripMinusWords({ SOLDGRAPH_VINTED_STRIP_MINUS_WORDS: "false" })).toBe(false);
    const pin = fixturePin("hatbox");
    const raw = buildEnrichedEnglishQueries(pin, 2);
    const stripped = createSoldgraphVintedAdapter(harness("vinted-uk-listings.json").client, { country: "uk", queryStrategy: "enriched" }).buildQueries(pin);
    const kept = createSoldgraphVintedAdapter(harness("vinted-uk-listings.json").client, { country: "uk", queryStrategy: "enriched", stripMinusWords: false }).buildQueries(pin);
    expect(kept).toEqual(raw);
    for (const q of stripped) expect(q).not.toMatch(/(^|\s)-\S/);
  });

  it("Whatnot uses its documented route too", () => {
    expect(SOLDGRAPH_WHATNOT_ROUTE).toBe("whatnot/listings");
  });
});
