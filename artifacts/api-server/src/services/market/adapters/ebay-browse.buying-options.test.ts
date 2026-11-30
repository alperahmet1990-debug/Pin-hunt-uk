/**
 * PRICE-01 (#832): eBay Browse buying options and one listing per seller
 * (pricing design §2.2, §3.1). The username is read in memory only and must
 * never reach a normalised row.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { searchListings, type EbayListing } from "../../ebay";
import type { MatchResult } from "../matching";
import { cleanBuyingOptions, toListingRow } from "../refresh/refresh";
import { bestOfferEnabledOf, toEvidence, type CollectedListing } from "../valuation-v2-service";
import { keepOneListingPerSeller } from "../adapter";
import { createEbayBrowseAdapter, mapEbayBrowseListing, sellerKeyOf } from "./ebay-browse";

const listing = (itemId: string, price: number | undefined, seller?: string, options?: string[]): EbayListing => ({
  itemId,
  title: `Disney Hatbox Ghost pin ${itemId}`,
  itemPrice: price,
  currency: "GBP",
  sellerUsername: seller,
  buyingOptions: options,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("searchListings reads buyingOptions, and the seller username only when asked", () => {
  it("maps them from the Browse item summary", async () => {
    vi.stubEnv("EBAY_CLIENT_ID", "test-app-id");
    vi.stubEnv("EBAY_CLIENT_SECRET", "test-cert-id");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/oauth2/token")) {
          return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }), { status: 200 });
        }
        return new Response(JSON.stringify({
          itemSummaries: [
            { itemId: "v1|1|0", title: "A", price: { value: "20.00", currency: "GBP" }, buyingOptions: ["FIXED_PRICE", "BEST_OFFER"], seller: { username: "dealer1" } },
            { itemId: "v1|2|0", title: "B", price: { value: "22.00", currency: "GBP" }, buyingOptions: "nonsense", seller: { username: 7 } },
          ],
        }), { status: 200 });
      }),
    );
    const rows = await searchListings("EBAY_GB", "hatbox ghost", 50, { includeSeller: true });
    expect(rows[0]).toMatchObject({ buyingOptions: ["FIXED_PRICE", "BEST_OFFER"], sellerUsername: "dealer1" });
    expect(rows[1].buyingOptions).toBeUndefined();
    expect(rows[1].sellerUsername).toBeUndefined();

    // Every other caller (v1 valuation, catalogue validation, image dry run)
    // uses the default and never receives a seller username.
    for (const plain of [await searchListings("EBAY_GB", "hatbox ghost"), await searchListings("EBAY_GB", "hatbox ghost", 25)]) {
      expect(plain[0].buyingOptions).toEqual(["FIXED_PRICE", "BEST_OFFER"]);
      expect(plain.every(r => !("sellerUsername" in r))).toBe(true);
      expect(JSON.stringify(plain)).not.toContain("dealer1");
    }
  });
});

describe("mapEbayBrowseListing", () => {
  it("carries buying options and never the seller", () => {
    const row = mapEbayBrowseListing(listing("v1|1|0", 20, "dealer1", ["FIXED_PRICE", "BEST_OFFER"]), "ebay_browse:ebay_gb_active", "GBP");
    expect(row.buyingOptions).toEqual(["FIXED_PRICE", "BEST_OFFER"]);
    expect(JSON.stringify(row)).not.toMatch(/dealer1|seller/i);
  });

  it("stores null when eBay reported no buying options", () => {
    expect(mapEbayBrowseListing(listing("v1|1|0", 20), "ebay_browse:ebay_gb_active", "GBP").buyingOptions).toBeNull();
  });
});

describe("keepOneListingPerSeller", () => {
  const seller = (l: EbayListing) => l.sellerUsername?.toLowerCase();
  const price = (l: EbayListing) => l.itemPrice;

  it("keeps each seller's cheapest listing, in the original order, and every listing with no seller", () => {
    const rows = [
      listing("a", 30, "Dealer1"),
      listing("b", 25, "dealer1"),
      listing("c", 22, "other"),
      listing("d", 40),
      listing("e", 50),
      listing("f", undefined, "dealer1"),
    ];
    const { kept, dropped } = keepOneListingPerSeller(rows, seller, price);
    expect(kept.map(l => l.itemId)).toEqual(["b", "c", "d", "e"]);
    expect(dropped).toBe(2);
  });

  it("keeps the first on a price tie", () => {
    const { kept } = keepOneListingPerSeller([listing("a", 20, "s"), listing("b", 20, "s")], seller, price);
    expect(kept.map(l => l.itemId)).toEqual(["a"]);
  });
});

describe("Browse adapter with oneListingPerSeller", () => {
  const rows = [listing("v1|1|0", 30, "s1", ["FIXED_PRICE", "BEST_OFFER"]), listing("v1|2|0", 25, "S1"), listing("v1|3|0", 22, "s2"), listing("v1|4|0", 20)];

  it("keeps every listing (dedupe happens after matching) and tags each with an opaque seller key, never the username", async () => {
    const adapter = createEbayBrowseAdapter({ marketplace: "EBAY_GB", search: async () => rows, oneListingPerSeller: true });
    const res = await adapter.search("hatbox ghost");
    expect(res.listings.map(l => l.externalId)).toEqual(["v1|1|0", "v1|2|0", "v1|3|0", "v1|4|0"]);
    expect(res.rejected).toEqual({});
    expect(res.received).toBe(4);
    const keys = res.listings.map(l => l.sellerKey);
    expect(keys[0]).toBe(keys[1]); // same seller, any letter case
    expect(keys[0]).not.toBe(keys[2]);
    expect(keys[3]).toBeNull();
    expect(keys[0]).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(res.listings)).not.toMatch(/"s1"|"S1"|"s2"/);
  });

  it("adds no seller key when off (the v1-parity default)", async () => {
    const adapter = createEbayBrowseAdapter({ marketplace: "EBAY_GB", search: async () => rows });
    const res = await adapter.search("hatbox ghost");
    expect(res.listings).toHaveLength(4);
    expect(res.listings.every(l => l.sellerKey === undefined)).toBe(true);
    expect(res.rejected).toEqual({});
  });

  it("the default search (no injected function) asks eBay for the seller only when the rule is on", async () => {
    vi.stubEnv("EBAY_CLIENT_ID", "test-app-id");
    vi.stubEnv("EBAY_CLIENT_SECRET", "test-cert-id");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/oauth2/token")) {
          return new Response(JSON.stringify({ access_token: "t", expires_in: 7200 }), { status: 200 });
        }
        return new Response(JSON.stringify({
          itemSummaries: [
            { itemId: "v1|1|0", title: "A", price: { value: "20.00", currency: "GBP" }, seller: { username: "dealer1" } },
            { itemId: "v1|2|0", title: "B", price: { value: "18.00", currency: "GBP" }, seller: { username: "Dealer1" } },
          ],
        }), { status: 200 });
      }),
    );
    const on = await createEbayBrowseAdapter({ marketplace: "EBAY_GB", oneListingPerSeller: true }).search("hatbox ghost");
    expect(on.listings.map(l => l.sellerKey)).toEqual([sellerKeyOf("dealer1"), sellerKeyOf("dealer1")]);
    expect(JSON.stringify(on.listings)).not.toMatch(/dealer1/i);

    const off = await createEbayBrowseAdapter({ marketplace: "EBAY_GB" }).search("hatbox ghost");
    expect(off.listings.every(l => l.sellerKey === undefined)).toBe(true);
  });

  it("sellerKeyOf is stable, case-insensitive and null without a username", () => {
    expect(sellerKeyOf("Dealer1")).toBe(sellerKeyOf("dealer1"));
    expect(sellerKeyOf(undefined)).toBeNull();
    expect(sellerKeyOf("")).toBeNull();
  });
});

describe("stored buying options", () => {
  it("cleanBuyingOptions keeps upper-case codes only, de-duplicated, at most 6", () => {
    expect(cleanBuyingOptions(null)).toBeNull();
    expect(cleanBuyingOptions(undefined)).toBeNull();
    expect(cleanBuyingOptions(["FIXED_PRICE", "BEST_OFFER", "BEST_OFFER", "best offer", "X"])).toEqual(["FIXED_PRICE", "BEST_OFFER"]);
    expect(cleanBuyingOptions(["A_A", "B_B", "C_C", "D_D", "E_E", "F_F", "G_G"])).toHaveLength(6);
  });

  it("bestOfferEnabledOf: true / false from reported options, null when none", () => {
    expect(bestOfferEnabledOf(["FIXED_PRICE", "BEST_OFFER"])).toBe(true);
    expect(bestOfferEnabledOf(["FIXED_PRICE"])).toBe(false);
    expect(bestOfferEnabledOf([])).toBe(false);
    expect(bestOfferEnabledOf(null)).toBeNull();
    expect(bestOfferEnabledOf("BEST_OFFER")).toBeNull();
  });
});

describe("buying options in the stored row and in valuation evidence", () => {
  const match = { accepted: true, score: 90, parsed: { variantTerms: [], charactersGuess: [] } } as unknown as MatchResult;
  const active = mapEbayBrowseListing(listing("v1|1|0", 20, "dealer1", ["FIXED_PRICE", "BEST_OFFER"]), "ebay_browse:ebay_gb_active", "GBP");

  it("writes buying_options for an active row, never the seller", () => {
    const c: CollectedListing = { listing: active, market: "UK", evidenceType: "active", match };
    const row = toListingRow(c, "11111111-1111-4111-8111-111111111111", 30, Date.parse("2026-11-30T12:00:00Z"));
    expect(row.buying_options).toEqual(["FIXED_PRICE", "BEST_OFFER"]);
    expect(JSON.stringify(row)).not.toMatch(/dealer1/);
    expect(toEvidence(c).bestOfferEnabled).toBe(true);
  });

  it("writes null for a sold row (095 allows buying options on active rows only)", () => {
    const sold = { ...active, priceKind: "sold" as const, soldDate: "2026-11-20T00:00:00.000Z", bestOfferAccepted: false };
    const c: CollectedListing = { listing: sold, market: "UK", evidenceType: "sold", match };
    expect(toListingRow(c, "11111111-1111-4111-8111-111111111111", 30, Date.parse("2026-11-30T12:00:00Z")).buying_options).toBeNull();
  });
});
