/**
 * Source attribution and original-listing links on asking ranges and
 * estimates (RIGHTS.md §1a, §2/§3): labels and counts always; supporting
 * listings with links only when the public raw-listing flag
 * (MARKET_COMPS_PUBLIC_ENABLED) is exactly "true". Pure; no DB.
 */
import { describe, expect, it } from "vitest";
import { sourceLabel } from "./asking-config";
import { labelledSources, MAX_SUPPORTING_LISTINGS, summariseAsking, summariseAskingEstimates, type AskingRow } from "./asking";
import { toResponseItem } from "../../routes/market-valuations";
import type { MarketValuation } from "@workspace/pin-repository";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const ENV = { MARKET_SOURCES_ENABLED_ACTIVE: "soldgraph:*" };
const row = (source: string, price: number, currency: string, over: Partial<AskingRow> = {}): AskingRow => ({
  source_id: source, external_id: `${source}-${price}`, title: `Hatbox Ghost pin ${price}`, price, currency, price_kind: "active", accepted: true,
  expires_at: null, last_seen_at: "2026-12-09T08:00:00Z", end_state: "active", ended_at: null, ...over,
});
const ebayUk = (p: number, url = `https://www.ebay.co.uk/itm/${p}00?hash=abc`) => row("soldgraph:ebay_gb_active", p, "GBP", { listing_url: url });
const vintedUk = (p: number, url = `https://www.vinted.co.uk/items/${p}-hatbox-ghost?referrer=x`) => row("soldgraph:vinted_gb_active", p, "GBP", { listing_url: url, title: `Vinted ${p} ghost` });
const vintedFr = (p: number) => row("soldgraph:vinted_fr_active", p, "EUR", { listing_url: `https://www.vinted.fr/items/${p}` });
const ebayUs = (p: number) => row("soldgraph:ebay_us_active", p, "USD", { listing_url: `https://www.ebay.com/itm/${p}` });

describe("source labels", () => {
  it("names the marketplace and market, never the provider", () => {
    expect(sourceLabel("ebay", "UK")).toBe("Listed on eBay UK");
    expect(sourceLabel("ebay", "US")).toBe("Listed on eBay US");
    expect(sourceLabel("ebay", "FR")).toBe("Listed on eBay FR");
    expect(sourceLabel("vinted", "UK")).toBe("Listed on Vinted UK");
    expect(sourceLabel("vinted", "FR")).toBe("Listed on Vinted FR");
    expect(sourceLabel("ebay", "US", "sold")).toBe("Sold on eBay US");
    expect(labelledSources([{ sourceId: "ebay_browse:ebay_gb_active", market: "UK" }, { sourceId: "soldgraph:ebay_gb_active", market: "UK" }]).map(s => s.label))
      .toEqual(["Listed on eBay UK", "Listed on eBay UK"]);
  });
});

describe("raw-listing flag OFF (default): labels and counts only", () => {
  const rows = [ebayUk(10), ebayUk(12), vintedUk(11), vintedUk(14), ebayUs(20), ebayUs(24), vintedFr(9), vintedFr(13)];

  it("ranges carry per-source labels and counts, and no listings or links", () => {
    const [uk] = summariseAsking(rows, NOW, ENV);
    expect(uk.sources).toEqual([
      { sourceId: "soldgraph:ebay_gb_active", marketplace: "ebay", label: "Listed on eBay UK", count: 2 },
      { sourceId: "soldgraph:vinted_gb_active", marketplace: "vinted", label: "Listed on Vinted UK", count: 2 },
    ]);
    expect(uk).not.toHaveProperty("listings");
    expect(JSON.stringify(uk)).not.toMatch(/https?:/);
  });

  it("estimates carry labelled evidence sources per market, and no listings or links", () => {
    const out = summariseAskingEstimates(rows, NOW, ENV);
    expect(out.map(e => [e.market, e.evidenceSources.map(s => [s.label, s.count])])).toEqual([
      ["UK", [["Listed on eBay UK", 2], ["Listed on Vinted UK", 2]]],
      ["FR", [["Listed on Vinted FR", 2]]],
      ["US", [["Listed on eBay US", 2]]],
    ]);
    for (const e of out) expect(e).not.toHaveProperty("listings");
    expect(JSON.stringify(out)).not.toMatch(/https?:/);
  });

  it("anything but the exact string \"true\" keeps listings off", () => {
    for (const v of ["", "1", "TRUE", " true"]) {
      expect(summariseAsking(rows, NOW, { ...ENV, MARKET_COMPS_PUBLIC_ENABLED: v })[0]).not.toHaveProperty("listings");
    }
  });
});

describe("raw-listing flag ON: supporting listings with links to the original listing", () => {
  const env = { ...ENV, MARKET_COMPS_PUBLIC_ENABLED: "true" };

  it("each listing names its source and links to the marketplace's own site, path only", () => {
    const [uk] = summariseAsking([ebayUk(10), ebayUk(12), vintedUk(11), vintedUk(14)], NOW, env);
    expect(uk.listings).toEqual([
      { sourceId: "soldgraph:ebay_gb_active", marketplace: "ebay", label: "Listed on eBay UK", price: 10, currency: "GBP", lastSeenDate: "2026-12-09", link: "https://www.ebay.co.uk/itm/1000" },
      { sourceId: "soldgraph:vinted_gb_active", marketplace: "vinted", label: "Listed on Vinted UK", price: 11, currency: "GBP", lastSeenDate: "2026-12-09", link: "https://www.vinted.co.uk/items/11-hatbox-ghost" },
      { sourceId: "soldgraph:ebay_gb_active", marketplace: "ebay", label: "Listed on eBay UK", price: 12, currency: "GBP", lastSeenDate: "2026-12-09", link: "https://www.ebay.co.uk/itm/1200" },
      { sourceId: "soldgraph:vinted_gb_active", marketplace: "vinted", label: "Listed on Vinted UK", price: 14, currency: "GBP", lastSeenDate: "2026-12-09", link: "https://www.vinted.co.uk/items/14-hatbox-ghost" },
    ]);
    expect(JSON.stringify(uk.listings)).not.toMatch(/title|seller|image|hatbox ghost pin/i);
  });

  it("estimates list the listings behind the result; a link off the marketplace's own site (or another market's) is null", () => {
    const [uk] = summariseAskingEstimates([ebayUk(10, "https://evil.example/itm/1"), vintedUk(12, "https://www.vinted.fr/items/12")], NOW, env);
    expect(uk.basis).toBe("asking_estimate");
    expect(uk.listings!.map(l => [l.label, l.link])).toEqual([["Listed on eBay UK", null], ["Listed on Vinted UK", null]]);
    expect(uk.listings).toHaveLength(uk.nSupporting);
  });

  it("caps the listings returned", () => {
    const many = Array.from({ length: MAX_SUPPORTING_LISTINGS + 10 }, (_, i) => row("soldgraph:ebay_gb_active", 10 + i * 0.01, "GBP", { external_id: `x${i}` }));
    expect(summariseAsking(many, NOW, env)[0].listings).toHaveLength(MAX_SUPPORTING_LISTINGS);
  });
});

describe("stored values (GET market-valuations): evidence sources carry labels", () => {
  it("labels sold and asking evidence per marketplace and market", () => {
    const v = {
      pinId: "p", market: "UK", currency: "GBP", low: null, fair: 10, high: null, soldCount: 0, activeCount: 3, confidenceScore: 0, confidenceBand: "low",
      sources: [], methodVersion: "v2.3", calculatedAt: "2026-12-10T00:00:00Z", expiresAt: "2026-12-20T00:00:00Z", basis: "asking_estimate",
      evidenceSources: [
        { sourceId: "soldgraph:vinted_gb_active", marketplace: "vinted", market: "UK", evidenceType: "asking", count: 2, newestObservedAt: "2026-12-09" },
        { sourceId: "soldgraph:ebay_gb_sold", marketplace: "ebay", market: "UK", evidenceType: "sold", count: 1, newestObservedAt: "2026-12-01" },
      ],
    } as unknown as MarketValuation;
    expect(toResponseItem(v, NOW).evidenceSources.map(e => e.label)).toEqual(["Listed on Vinted UK", "Sold on eBay UK"]);
  });
});
