/**
 * Soldgraph eBay active adapter: synthetic fixtures through the real
 * Soldgraph client (fetch faked; no network, no credits).
 */
import { describe, expect, it, vi } from "vitest";
import { InMemoryUsageStore, createSoldgraphClient, type SoldgraphClock } from "../../soldgraph/client";
import { fixturePin, readFixture } from "../__fixtures__/load";
import { REGION_CHECKED_SOURCE_IDS } from "../region";
import {
  EBAY_ACTIVE_SOURCE_IDS,
  SOLDGRAPH_EBAY_ACTIVE_ROUTE,
  createSoldgraphEbayActiveAdapter,
  saltedSellerKey,
} from "./soldgraph-ebay-active";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const SALT = "test-salt-0123456789";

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
  return { client, urls, store, clock: () => NOW };
}

describe("soldgraph eBay active adapter", () => {
  it("UK: sends ebay/listings with count 200, Buy It Now, domestic; one credit per search", async () => {
    const h = harness("ebay-active-uk.json");
    const a = createSoldgraphEbayActiveAdapter(h.client, { country: "uk", clock: h.clock, sellerSalt: SALT, queryStrategy: "title" });
    expect(a).toMatchObject({ sourceId: "soldgraph:ebay_gb_active", provider: "soldgraph", market: "UK", currency: "GBP", evidenceType: "active", creditsPerSearch: 1 });
    await a.search("Hatbox Ghost pin");
    const url = new URL(h.urls[0]);
    expect(url.pathname).toBe(`/v1/${SOLDGRAPH_EBAY_ACTIVE_ROUTE}`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ q: "Hatbox Ghost pin", country: "uk", count: "200", buying_format: "buy_it_now", item_location: "domestic" });
    expect(h.urls).toHaveLength(1);
    expect(h.store.records.reduce((s, r) => s + r.credits, 0)).toBe(1);
  });

  it("UK: maps price, postage separately, Best Offer, condition, provenance; drops auctions, variations, for-parts, other currencies", async () => {
    const h = harness("ebay-active-uk.json");
    const a = createSoldgraphEbayActiveAdapter(h.client, { country: "uk", clock: h.clock, sellerSalt: SALT, queryStrategy: "title" });
    const res = await a.search("Hatbox Ghost pin");
    expect(res.received).toBe(9);
    expect(res.rejected).toEqual({ not_buy_it_now: 2, variation: 1, for_parts: 1, currency_mismatch: 1, duplicate: 1 });
    const [first, second, third] = res.listings;
    expect(first).toMatchObject({
      sourceId: "soldgraph:ebay_gb_active",
      externalId: "v1|286000000001|0",
      price: 24.5,
      shipping: 1.95,
      currency: "GBP",
      priceKind: "active",
      soldDate: null,
      condition: "New",
      buyingOptions: ["FIXED_PRICE", "BEST_OFFER"],
      url: "https://www.ebay.co.uk/itm/286000000001",
      site: "uk",
      locationFilter: "domestic",
      itemCountry: "GB",
      imageUrl: "https://i.ebayimg.com/images/g/abc/s-l500.jpg",
      locationText: "from United Kingdom",
      promoted: false,
    });
    // Unknown postage stays null (never "free"); no Best Offer → fixed price only.
    expect(second).toMatchObject({ externalId: "286000000002", price: 20, shipping: null, buyingOptions: ["FIXED_PRICE"], promoted: true });
    // "£18.00" string price parses; a foreign location is kept for the valuation's region check.
    expect(third).toMatchObject({ externalId: "286000000008", price: 18, itemCountry: "DE", buyingOptions: ["FIXED_PRICE", "BEST_OFFER"] });
  });

  it("hashes the seller with a salt, case-insensitively, and never outputs the username", async () => {
    const h = harness("ebay-active-uk.json");
    const a = createSoldgraphEbayActiveAdapter(h.client, { country: "uk", clock: h.clock, sellerSalt: SALT, queryStrategy: "title" });
    const res = await a.search("Hatbox Ghost pin");
    const [first, second, third] = res.listings;
    expect(first.sellerKey).toMatch(/^[0-9a-f]{16}$/);
    expect(first.sellerKey).toBe(second.sellerKey); // SELLER_SENTINEL vs seller_sentinel
    expect(third.sellerKey).not.toBe(first.sellerKey);
    expect(first.sellerKey).toBe(saltedSellerKey("seller_sentinel", SALT));
    expect(saltedSellerKey("seller_sentinel", "another-salt-123456")).not.toBe(first.sellerKey);
    expect(JSON.stringify(res.listings)).not.toMatch(/SENTINEL|sentinel|another_one|1,234/);
  });

  it("FR: French decimals, French for-parts conditions, French queries", async () => {
    const h = harness("ebay-active-fr.json");
    const a = createSoldgraphEbayActiveAdapter(h.client, { country: "fr", clock: h.clock, sellerSalt: SALT });
    expect(a).toMatchObject({ sourceId: "soldgraph:ebay_fr_active", market: "FR", currency: "EUR", lang: "fr" });
    const res = await a.search("pin's Mickey");
    expect(new URL(h.urls[0]).searchParams.get("item_location")).toBe("domestic");
    expect(res.rejected).toEqual({ for_parts: 2 });
    expect(res.listings).toHaveLength(1);
    expect(res.listings[0]).toMatchObject({ price: 12.5, shipping: 3, currency: "EUR", itemCountry: "FR", url: "https://www.ebay.fr/itm/175000000001" });
    const q = a.buildQueries(fixturePin("steamboat"));
    expect(q.length).toBeGreaterThan(0);
  });

  it("US: no seller reported → no seller key; CAD rows are rejected, never converted", async () => {
    const h = harness("ebay-active-us.json");
    const a = createSoldgraphEbayActiveAdapter(h.client, { country: "us", clock: h.clock, sellerSalt: SALT });
    const res = await a.search("Hatbox Ghost pin");
    expect(res.rejected).toEqual({ currency_mismatch: 1 });
    expect(res.listings[0]).toMatchObject({ sourceId: "soldgraph:ebay_us_active", price: 32, shipping: 5.25, sellerKey: null, itemCountry: null }); // a town only: country unsure → null
  });

  it("keys searches by route, country and the fixed params; region-checked like eBay sold", () => {
    const h = harness("ebay-active-uk.json");
    const uk = createSoldgraphEbayActiveAdapter(h.client, { country: "uk", sellerSalt: SALT });
    const us = createSoldgraphEbayActiveAdapter(h.client, { country: "us", sellerSalt: SALT });
    expect(uk.searchKey("Hatbox  Ghost")).toBe("soldgraph|ebay/listings|uk|buying_format=buy_it_now&count=200&item_location=domestic|hatbox ghost");
    expect(us.searchKey("hatbox ghost")).not.toBe(uk.searchKey("hatbox ghost"));
    for (const id of Object.values(EBAY_ACTIVE_SOURCE_IDS)) expect(REGION_CHECKED_SOURCE_IDS.has(id)).toBe(true);
  });

  it("propagates the client's kill switch without a network call", async () => {
    const clock: SoldgraphClock = { now: () => NOW, sleep: async () => {} };
    const fetchMock = vi.fn();
    const client = createSoldgraphClient({ usageStore: new InMemoryUsageStore(clock.now), apiKey: "x", enabled: false, fetch: fetchMock as unknown as typeof fetch, clock, logger: { info() {}, warn() {}, error() {} } });
    const a = createSoldgraphEbayActiveAdapter(client, { country: "uk", sellerSalt: SALT });
    await expect(a.search("Hatbox Ghost pin")).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
