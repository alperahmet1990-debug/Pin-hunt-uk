/**
 * Valuation v2 rules (SG-05, #408) on fixed synthetic fixtures. Pure: no
 * network, no database, a fixed clock.
 */
import { describe, expect, it } from "vitest";
import {
  VALUATION_V2_METHOD_VERSION,
  basisForCounts,
  computeMarketValuation,
  computePinValuations,
  primaryMarket,
  recencyWeight,
  weightedQuantile,
  type MarketValuationV2,
  type ValuationEvidence,
} from "./valuation-v2";
import { DEFAULT_ASKING_POLICY } from "./asking-config";

const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

const SOURCES = {
  UK: { sold: "soldgraph:ebay_gb_sold", active: "soldgraph:vinted_gb_active", currency: "GBP" },
  FR: { sold: "soldgraph:ebay_fr_sold", active: "soldgraph:vinted_fr_active", currency: "EUR" },
  US: { sold: "soldgraph:ebay_us_sold", active: "soldgraph:whatnot_us_active", currency: "USD" },
} as const;

type M = keyof typeof SOURCES;

function sold(price: number | null, age = 10, over: Partial<ValuationEvidence> & { market?: M } = {}): ValuationEvidence {
  const market = over.market ?? "UK";
  return {
    sourceId: SOURCES[market].sold,
    market,
    evidenceType: "sold",
    priceKind: "sold",
    price,
    currency: SOURCES[market].currency,
    soldDate: daysAgo(age),
    bestOfferAccepted: false,
    matchScore: 100,
    // Fetched with the domestic filter (#450): region-verified eBay sold evidence.
    locationFilter: "domestic",
    ...over,
  };
}

/** Best Offer status not reported: a sale that may have been an accepted offer. */
const possibleOffer = (price: number, age = 10, over: Partial<ValuationEvidence> = {}) =>
  sold(price, age, { priceKind: "sold_possible_offer", bestOfferAccepted: null, ...over });

/** An accepted Best Offer: the adapter stores no sale price for these. */
const bestOffer = (over: Partial<ValuationEvidence> = {}) =>
  sold(null, 10, { priceKind: "sold_possible_offer", bestOfferAccepted: true, ...over });

/** A live eBay Browse listing (UK); `offers` = accepts Best Offer. */
function ebayLive(price: number, offers: boolean | null = false, over: Partial<ValuationEvidence> = {}): ValuationEvidence {
  return active(price, { sourceId: "ebay_browse:ebay_gb_active", bestOfferEnabled: offers, ...over });
}

function active(price: number, over: Partial<ValuationEvidence> & { market?: M } = {}): ValuationEvidence {
  const market = over.market ?? "UK";
  return {
    sourceId: SOURCES[market].active,
    market,
    evidenceType: "active",
    priceKind: "active",
    price,
    currency: SOURCES[market].currency,
    soldDate: null,
    bestOfferAccepted: null,
    matchScore: 100,
    seenAt: daysAgo(1),
    ...over,
  };
}

const value = (market: M, ev: ValuationEvidence[]) => computeMarketValuation(market, ev, { now: NOW });

function expectConsistent(v: MarketValuationV2) {
  if (v.low !== null && v.fair !== null) expect(v.low).toBeLessThanOrEqual(v.fair);
  if (v.fair !== null && v.high !== null) expect(v.fair).toBeLessThanOrEqual(v.high);
  expect(v.confidence.score).toBeGreaterThanOrEqual(0);
  expect(v.confidence.score).toBeLessThanOrEqual(100);
  // The score is exactly the sum of its reasons.
  expect(v.confidence.reasons.reduce((s, r) => s + r.points, 0)).toBe(v.confidence.score);
  for (const s of v.sources) expect(Object.keys(s).sort()).toEqual(["count", "latest_date", "source_id"]);
  expect(v.methodVersion).toBe(VALUATION_V2_METHOD_VERSION);
}

describe("helpers", () => {
  it("weights sales 1.0 to 90 days, tapering to 0.4 at 365, unused after", () => {
    expect(recencyWeight(0)).toBe(1);
    expect(recencyWeight(90)).toBe(1);
    expect(recencyWeight(227.5)).toBeCloseTo(0.7, 10);
    expect(recencyWeight(365)).toBeCloseTo(0.4, 10);
    expect(recencyWeight(366)).toBeNull();
  });

  it("weighted quantiles match the ordinary median with equal weights", () => {
    const eq = [1, 2, 3, 4].map(v => ({ value: v, weight: 1 }));
    expect(weightedQuantile(eq, 0.5)).toBe(2.5);
    expect(weightedQuantile(eq, 0)).toBe(1);
    expect(weightedQuantile(eq, 1)).toBe(4);
  });

  it("derives the basis from stored counts the same way the engine does", () => {
    expect(basisForCounts(0, 0)).toBe("none");
    expect(basisForCounts(2, 3)).toBe("listings");
    expect(basisForCounts(2, 0)).toBe("sold");
    expect(basisForCounts(3, 0)).toBe("sold");
  });
});

describe("sold only", () => {
  const ev = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map(p => sold(p));
  const v = value("UK", ev);

  it("fair = weighted median, low = p20, high = p80", () => {
    expect(v).toMatchObject({ market: "UK", currency: "GBP", basis: "sold", low: 11.5, fair: 14.5, high: 17.5 });
    expect(v.soldCount).toBe(10);
    expect(v.activeCount).toBe(0);
    expectConsistent(v);
  });

  it("scores high confidence and explains every point", () => {
    expect(v.confidence).toEqual({
      score: 94,
      band: "high",
      reasons: [
        { code: "sold_evidence", points: 40, value: 10 },
        { code: "recency", points: 20, value: 1 },
        { code: "spread", points: 14, value: 0.31 },
        { code: "match_quality", points: 20, value: 1 },
      ],
    });
  });

  it("attributes the source with count and latest date only", () => {
    expect(v.sources).toEqual([{ source_id: "soldgraph:ebay_gb_sold", count: 10, latest_date: daysAgo(10).slice(0, 10) }]);
  });

  it("ignores active listings once there are 3 or more sales", () => {
    const withActive = value("UK", [...ev, active(99), active(98), active(97)]);
    expect(withActive).toMatchObject({ basis: "sold", fair: 14.5, activeCount: 0 });
    expect(withActive.sources.map(s => s.source_id)).toEqual(["soldgraph:ebay_gb_sold"]);
  });
});

describe("sold plus Best Offer", () => {
  it("excludes accepted Best Offers and rows with no sale price from Low/Fair/High", () => {
    const v = value("UK", [sold(10), sold(12), sold(14), bestOffer(), bestOffer(), bestOffer({ price: 50 }), sold(null)]);
    expect(v).toMatchObject({ basis: "sold", fair: 12, soldCount: 3 });
    expect(v.excluded).toEqual({ best_offer: 3, no_sale_price: 1 });
    expectConsistent(v);
  });

  it("lets a possible Best Offer set Fair but never lift High above Fair, and lowers confidence", () => {
    const verified = [10, 12, 14, 16].map(p => sold(p));
    const asVerified = value("UK", [...verified, sold(20)]);
    const asPossible = value("UK", [...verified, possibleOffer(20)]);
    expect(asVerified).toMatchObject({ fair: 14, high: 18 });
    expect(asPossible).toMatchObject({ fair: 14, high: 15 });
    expect(asPossible.confidence.reasons).toContainEqual({ code: "possible_offer", points: -2, value: 0.2 });
    expect(asPossible.confidence.score).toBeLessThan(asVerified.confidence.score);
    expectConsistent(asPossible);
  });

  it("uses median_excluding_best_offer as the sold anchor when every sale was a Best Offer", () => {
    const v = value("UK", [
      bestOffer({ medianExcludingBestOffer: 9 }),
      bestOffer({ medianExcludingBestOffer: 9 }),
      ebayLive(20),
      ebayLive(22),
      ebayLive(24),
    ]);
    expect(v.basis).toBe("asking_estimate");
    expect(v.soldCount).toBe(0);
    expect(v.fair).toBe(10.35); // 9 × 1.15
    expectConsistent(v);
  });
});

describe("asking estimate with no sales (v2.3, asking-estimate.ts)", () => {
  const BEST_OFFER_ONLY = { ...DEFAULT_ASKING_POLICY, discountPolicy: "best_offer_only" as const };

  it("policy all (default): 15% off every listing, median of 3+, provenance recorded", () => {
    // 23.80, 21.25, 18.70 → median 21.25
    const v = value("UK", [ebayLive(28, true), ebayLive(25, true), ebayLive(22, false)]);
    expect(v).toMatchObject({
      basis: "asking_estimate", fair: 21.25, low: null, high: null, soldCount: 0, activeCount: 3,
      nSupporting: 3, offerDiscount: 0.15, discountPolicy: "all", evidenceRefreshedAt: daysAgo(1),
    });
    expect(v.evidenceSources).toEqual([{
      sourceId: "ebay_browse:ebay_gb_active", marketplace: "ebay", market: "UK", evidenceType: "asking", count: 3, newestObservedAt: daysAgo(1).slice(0, 10),
    }]);
    expect(v.confidence.band).toBe("low");
    expect(v.confidence.score).toBeLessThanOrEqual(44);
    expect(v.sources).toEqual([{ source_id: "ebay_browse:ebay_gb_active", count: 3, latest_date: daysAgo(1).slice(0, 10) }]);
    expectConsistent(v);
  });

  it("policy best_offer_only (#820): only Best Offer listings are discounted", () => {
    // 23.80, 21.25, 22.00 → median 22
    const v = computeMarketValuation("UK", [ebayLive(28, true), ebayLive(25, true), ebayLive(22, false)], { now: NOW, askingPolicy: BEST_OFFER_ONLY });
    expect(v).toMatchObject({ basis: "asking_estimate", fair: 22, discountPolicy: "best_offer_only" });
  });

  it("the discount is configurable", () => {
    const v = computeMarketValuation("UK", [ebayLive(20), ebayLive(30)], { now: NOW, askingPolicy: { ...DEFAULT_ASKING_POLICY, offerDiscount: 0.1 } });
    expect(v).toMatchObject({ fair: 22.5, offerDiscount: 0.1 });
  });

  it("gives Low/High (min/max of the figures) from 4 listings", () => {
    const v = value("UK", [ebayLive(28, true), ebayLive(25, true), ebayLive(22, false), ebayLive(30, true)]);
    // 23.80, 21.25, 18.70, 25.50 → median 22.525
    expect(v).toMatchObject({ fair: 22.53, low: 18.7, high: 25.5, activeCount: 4 });
    expectConsistent(v);
  });

  it("2 listings: the mean", () => {
    expect(value("UK", [ebayLive(20, null), ebayLive(30, null)]).fair).toBe(21.25);
    expect(value("UK", [ebayLive(20, true), ebayLive(20, false)])).toMatchObject({ basis: "asking_estimate", fair: 17, activeCount: 2, nSupporting: 2 });
  });

  it("2 listings more than 2× apart: indicative only (spread rule, configurable)", () => {
    const v = value("UK", [ebayLive(10), ebayLive(21)]);
    expect(v).toMatchObject({ basis: "asking_indicative", fair: null, low: null, high: null, activeCount: 2, offerDiscount: null });
    expect(v.confidence).toMatchObject({ score: 0, band: "insufficient" });
    const loose = computeMarketValuation("UK", [ebayLive(10), ebayLive(21)], { now: NOW, askingPolicy: { ...DEFAULT_ASKING_POLICY, spreadRatio: 3 } });
    expect(loose.basis).toBe("asking_estimate");
  });

  it("drops a 3–4 point outlier on the raw asking price, before any discount", () => {
    const v = value("UK", [ebayLive(20), ebayLive(22), ebayLive(100, true)]);
    expect(v.excluded).toEqual({ outlier: 1 });
    expect(v).toMatchObject({ fair: 17.85, activeCount: 2 });
  });

  it("uses IQR trimming from 5 listings", () => {
    const v = value("UK", [10, 11, 12, 13, 14, 100].map(p => ebayLive(p)));
    expect(v.excluded).toEqual({ outlier: 1 });
    expect(v.fair).toBe(10.2);
  });

  it("leaves out listings not seen for more than 7 days", () => {
    const v = value("UK", [ebayLive(20), ebayLive(22), ebayLive(30, false, { seenAt: daysAgo(10) })]);
    expect(v.excluded).toEqual({ stale_listing: 1 });
    expect(v.fair).toBe(17.85);
  });

  it("one listing per seller and per item, across sources of the same market", () => {
    const opts = { now: NOW, askingSources: new Set(["ebay_browse:ebay_gb_active", "soldgraph:ebay_gb_active"]) };
    const v = computeMarketValuation("UK", [
      ebayLive(20, false, { externalId: "v1|111|0", sellerKey: "s1" }),
      ebayLive(21, false, { sourceId: "soldgraph:ebay_gb_active", externalId: "111", sellerKey: "s9", locationFilter: "domestic" }), // same item
      ebayLive(22, false, { externalId: "v1|222|0", sellerKey: "s1" }), // same seller
      ebayLive(30, false, { sourceId: "soldgraph:ebay_gb_active", externalId: "333", sellerKey: "s2", locationFilter: "domestic" }),
    ], opts);
    expect(v.excluded).toMatchObject({ duplicate_listing: 2 });
    expect(v).toMatchObject({ basis: "asking_estimate", nSupporting: 2, fair: 21.25 });
    expect(v.evidenceSources.map(e => [e.sourceId, e.count])).toEqual([["ebay_browse:ebay_gb_active", 1], ["soldgraph:ebay_gb_active", 1]]);
  });

  it("never pools or converts across markets", () => {
    const opts = { now: NOW, askingSources: new Set(["ebay_browse:ebay_gb_active", "ebay_browse:ebay_us_active"]) };
    const ev = [ebayLive(20), ebayLive(22), ebayLive(30, false, { sourceId: "ebay_browse:ebay_us_active", market: "US", currency: "USD" })];
    const [uk, , us] = computePinValuations(ev, opts);
    expect(uk).toMatchObject({ market: "UK", currency: "GBP", nSupporting: 2, fair: 17.85 });
    expect(us).toMatchObject({ market: "US", currency: "USD", basis: "asking_indicative", nSupporting: 1, indicativeAsking: 30 });
    // A GBP-priced row in the US market is not converted: it is left out.
    const odd = computeMarketValuation("US", [ebayLive(30, false, { sourceId: "ebay_browse:ebay_us_active", market: "US", currency: "GBP" })], opts);
    expect(odd.basis).toBe("none");
  });

  it("sources off the allow-list (default: Soldgraph active) never set the figures, but are still summarised", () => {
    const v = value("UK", [active(8), active(10), active(12)]);
    expect(v).toMatchObject({ basis: "none", fair: null, activeCount: 0 });
    expect(v.excluded).toMatchObject({ not_asking_source: 3 });
    expect(v.sourceSummaries.map(s => s.source_id)).toEqual(["soldgraph:vinted_gb_active"]);
  });

  it("an opted-in source joins the pool (MARKET_SOURCES_ENABLED_ACTIVE)", () => {
    const env = { MARKET_SOURCES_ENABLED_ACTIVE: "soldgraph:ebay_gb_active" } as NodeJS.ProcessEnv;
    const sg = (p: number, id: string) => ebayLive(p, false, { sourceId: "soldgraph:ebay_gb_active", externalId: id, locationFilter: "domestic" });
    expect(computeMarketValuation("UK", [sg(20, "1"), sg(30, "2")], { now: NOW, env }).basis).toBe("asking_estimate");
    expect(computeMarketValuation("UK", [sg(20, "1"), sg(30, "2")], { now: NOW, env: {} }).basis).toBe("none");
  });

  it("sold first: with any usable sale, asking never becomes the headline", () => {
    const v = value("UK", [sold(10), sold(11), sold(12), ebayLive(40), ebayLive(42), ebayLive(44)]);
    expect(v).toMatchObject({ basis: "sold", fair: 11, nSupporting: 3, offerDiscount: null, discountPolicy: null });
    expect(v.evidenceSources.map(e => e.evidenceType)).toEqual(["sold"]);
  });

  it("Vinted-only pools need listings that differ in both title and price", () => {
    const opts = { now: NOW, askingSources: new Set(["soldgraph:vinted_gb_active"]) };
    const same = computeMarketValuation("UK", [active(10, { titleKey: "pin a" }), active(10.1, { titleKey: "pin b" })], opts);
    expect(same.basis).toBe("asking_indicative");
    const distinct = computeMarketValuation("UK", [active(10, { titleKey: "pin a" }), active(14, { titleKey: "pin b" })], opts);
    expect(distinct).toMatchObject({ basis: "asking_estimate", fair: 10.2 });
  });
});

describe("mixed sold and active", () => {
  it("fills in with listings when fewer than 3 sales, never lifting Fair more than 15% above the sold median", () => {
    // Legacy blend: only allow-listed asking sources fill in.
    const v = computeMarketValuation("UK", [sold(10), active(20), active(22), active(24)], { now: NOW, askingSources: new Set(["soldgraph:vinted_gb_active"]) });
    expect(v).toMatchObject({ basis: "listings", fair: 11.5, low: 10, soldCount: 1, activeCount: 3 });
    expect(v.confidence.band).toBe("low");
    expect(v.sources.map(s => s.source_id)).toEqual(["soldgraph:ebay_gb_sold", "soldgraph:vinted_gb_active"]);
    expectConsistent(v);
  });

  it("does not blend asking sources off the allow-list (default)", () => {
    const v = value("UK", [sold(10), active(20), active(22), active(24)]);
    expect(v).toMatchObject({ basis: "sold", fair: 10, activeCount: 0 });
  });

  it("does not cap Fair when listings agree with sales", () => {
    const v = computeMarketValuation("UK", [sold(10), sold(10), active(10), active(11), active(12)], { now: NOW, askingSources: new Set(["soldgraph:vinted_gb_active"]) });
    expect(v.fair).toBe(10);
    expectConsistent(v);
  });
});

describe("outliers", () => {
  it("trims prices outside 1.5×IQR before any figure is taken", () => {
    const v = value("UK", [10, 11, 12, 13, 14, 100].map(p => sold(p)));
    expect(v.excluded).toEqual({ outlier: 1 });
    expect(v.soldCount).toBe(5);
    expect(v.fair).toBe(12);
    expect(v.high).toBeLessThan(15);
    expectConsistent(v);
  });
});

describe("stale data", () => {
  it("drops sales older than 365 days", () => {
    const v = value("UK", [sold(10, 400), sold(12, 500)]);
    expect(v).toMatchObject({ basis: "none", fair: null, soldCount: 0 });
    expect(v.excluded).toEqual({ too_old: 2 });
    expect(v.confidence.band).toBe("insufficient");
  });

  it("gives older sales less weight and less recency confidence", () => {
    const v = value("UK", [sold(10), sold(10), sold(10), sold(30, 300), sold(30, 300), sold(30, 300)]);
    expect(v.fair).toBe(10); // the unweighted median would be 20
    const recency = v.confidence.reasons.find(r => r.code === "recency");
    expect(recency?.points).toBeLessThan(20);
    expectConsistent(v);
  });
});

describe("single listing", () => {
  it("one sale: Fair only, no range, band low", () => {
    const v = value("UK", [sold(12)]);
    expect(v).toMatchObject({ basis: "sold", low: null, fair: 12, high: null, soldCount: 1 });
    expect(v.confidence.band).toBe("low");
    expect(v.confidence.reasons.map(r => r.code)).toEqual(["sold_evidence", "recency", "spread", "match_quality"]);
    expectConsistent(v);
  });

  it("one eBay listing: indicative asking only, no value", () => {
    const v = value("UK", [ebayLive(15, true)]);
    expect(v).toMatchObject({ basis: "asking_indicative", indicativeAsking: 15, low: null, fair: null, high: null, activeCount: 1 });
    expect(v.confidence).toEqual({ score: 0, band: "insufficient", reasons: [{ code: "too_few_listings", points: 0, value: 1 }] });
  });
});

describe("no data", () => {
  it("is insufficient with no figures and no sources", () => {
    const v = value("UK", []);
    expect(v).toMatchObject({ basis: "none", low: null, fair: null, high: null, soldCount: 0, activeCount: 0, sources: [] });
    expect(v.confidence).toEqual({ score: 0, band: "insufficient", reasons: [{ code: "no_evidence", points: 0 }] });
  });
});

describe("each market separately", () => {
  const ev = [
    ...[10, 11, 12].map(p => sold(p, 5, { market: "UK" })),
    ...[20, 21, 22].map(p => sold(p, 5, { market: "FR" })),
    ...[30, 31, 32].map(p => sold(p, 5, { market: "US" })),
    sold(999, 5, { market: "FR", currency: "GBP" }),
  ];
  const all = computePinValuations(ev, { now: NOW });

  it("values UK, FR and US each in its own currency, in priority order", () => {
    expect(all.map(v => [v.market, v.currency, v.fair])).toEqual([
      ["UK", "GBP", 11],
      ["FR", "EUR", 21],
      ["US", "USD", 31],
    ]);
    all.forEach(expectConsistent);
  });

  it("never converts currency: a GBP row tagged FR is dropped", () => {
    expect(all[1].excluded).toEqual({ currency_mismatch: 1 });
  });

  it("primary market is UK, then FR, then US", () => {
    expect(primaryMarket(all)).toBe("UK");
    expect(primaryMarket(computePinValuations(ev.filter(e => e.market !== "UK"), { now: NOW }))).toBe("FR");
    expect(primaryMarket(computePinValuations(ev.filter(e => e.market === "US"), { now: NOW }))).toBe("US");
    expect(primaryMarket(computePinValuations([], { now: NOW }))).toBeNull();
  });
});

describe("confidence", () => {
  it("is deterministic: the same evidence in any order gives the same result", () => {
    const ev = [sold(10), sold(12, 120), possibleOffer(14), sold(16, 30, { matchScore: 55 }), active(18)];
    const a = value("UK", ev);
    const b = value("UK", [...ev].reverse());
    expect(b).toEqual(a);
    expect(value("UK", ev)).toEqual(a);
  });

  it("lower match quality lowers confidence", () => {
    const strong = value("UK", [10, 11, 12, 13, 14].map(p => sold(p)));
    const weak = value("UK", [10, 11, 12, 13, 14].map(p => sold(p, 10, { matchScore: 45 })));
    expect(weak.confidence.score).toBeLessThan(strong.confidence.score);
  });

  it("caps the band at medium below 5 sales", () => {
    const v = value("UK", [10, 10, 10, 10].map(p => sold(p)));
    expect(v.confidence.band).toBe("medium");
    expect(v.confidence.score).toBe(69);
    expect(v.confidence.reasons.at(-1)?.code).toBe("cap_few_sales");
    expectConsistent(v);
  });
});

describe("per-source summaries and freshness (SG-12, #446)", () => {
  it("summarises each source separately: sold count / latest date / median, asking count / range / median", () => {
    const v = value("UK", [
      sold(10, 5), sold(12, 20), sold(30, 2),
      active(14, { seenAt: daysAgo(2) }), active(9, { seenAt: daysAgo(1) }), active(11),
      // eBay Browse asking prices: same marketplace, different provider, never merged.
      active(13, { sourceId: "ebay_browse:ebay_gb_active", seenAt: daysAgo(3) }),
    ]);
    expect(v.sourceSummaries).toEqual([
      { source_id: "soldgraph:ebay_gb_sold", provider: "soldgraph", evidence_type: "sold", count: 3, latest_date: daysAgo(2).slice(0, 10), median: 12 },
      { source_id: "soldgraph:vinted_gb_active", provider: "soldgraph", evidence_type: "active", count: 3, latest_date: daysAgo(1).slice(0, 10), median: 11, low: 9, high: 14 },
      { source_id: "ebay_browse:ebay_gb_active", provider: "ebay_browse", evidence_type: "active", count: 1, latest_date: daysAgo(3).slice(0, 10), median: 13, low: 13, high: 13 },
    ]);
  });

  it("keeps Soldgraph eBay sold data and any other eBay sold source in separate entries", () => {
    const v = value("UK", [sold(10), sold(20, 10, { sourceId: "ebay_browse:ebay_gb_sold" })]);
    expect(v.sourceSummaries.map(s => [s.source_id, s.provider, s.count])).toEqual([
      ["ebay_browse:ebay_gb_sold", "ebay_browse", 1],
      ["soldgraph:ebay_gb_sold", "soldgraph", 1],
    ]);
  });

  it("leaves Best Offer, unverified-region and converted rows out of the summaries", () => {
    const v = value("UK", [
      sold(10), bestOffer(), sold(50, 5, { locationFilter: null }), sold(60, 5, { priceIsConverted: true }),
      sold(70, 5, { locationFilter: "domestic", itemCountry: "US" }),
    ]);
    expect(v.sourceSummaries).toEqual([
      { source_id: "soldgraph:ebay_gb_sold", provider: "soldgraph", evidence_type: "sold", count: 1, latest_date: daysAgo(10).slice(0, 10), median: 10 },
    ]);
    expect(v.excluded).toMatchObject({ best_offer: 1, region_unverified: 2, converted_price: 1 });
  });

  it("decides freshness by last-seen date for asking prices and sold date for sales, not by stored expiry", () => {
    const v = value("UK", [active(10, { seenAt: daysAgo(31) }), active(12, { seenAt: daysAgo(29) }), sold(15, 366), sold(16, 364)]);
    expect(v.excluded).toMatchObject({ stale_listing: 1, too_old: 1 });
    expect(v.sourceSummaries.map(s => [s.source_id, s.count])).toEqual([
      ["soldgraph:ebay_gb_sold", 1],
      ["soldgraph:vinted_gb_active", 1],
    ]);
  });

  it("stamps the region-verified method version", () => {
    expect(VALUATION_V2_METHOD_VERSION).toBe("v2.3");
    expect(value("UK", []).sourceSummaries).toEqual([]);
  });
});
