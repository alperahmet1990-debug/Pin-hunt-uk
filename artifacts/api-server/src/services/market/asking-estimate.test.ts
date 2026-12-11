/**
 * Asking estimate methodology (asking-estimate.ts / asking-config.ts) and the
 * provenance plumbing around it. Pure; fixed inputs; no network, no database.
 */
import { describe, expect, it } from "vitest";
import {
  ASKING_SOURCE_REGISTRY,
  DEFAULT_ASKING_POLICY,
  askingEstimateMarkets,
  askingPolicy,
  askingSourceIds,
  type AskingPolicy,
} from "./asking-config";
import {
  discountApplies,
  estimateAsking,
  imageKey,
  independentListings,
  normaliseItemId,
  normaliseTitleKey,
  type AskingListing,
} from "./asking-estimate";
import { summariseAskingEstimates, type AskingRow } from "./asking";
import { isMissingColumnError, saveMarketValuations, toMarketValuationRow, withoutProvenance } from "./valuation-v2-service";
import { computeMarketValuation } from "./valuation-v2";
import { askingValuePublishable, basisOf, confidenceLabel } from "../../routes/market-valuations";
import type { MarketValuation } from "@workspace/pin-repository";
import type { SupabaseClient } from "@supabase/supabase-js";

const P: AskingPolicy = { ...DEFAULT_ASKING_POLICY };
let n = 0;
const uk = (price: number, over: Partial<AskingListing> = {}): AskingListing => ({
  sourceId: "soldgraph:ebay_gb_active", market: "UK", currency: "GBP", price,
  externalId: `i${++n}`, sellerKey: `s${n}`, observedAt: "2026-12-10T10:00:00Z", ...over,
});

describe("defaults: nothing Soldgraph-active turns on by itself", () => {
  it("allow-list is the eBay Browse sources only with no configuration", () => {
    for (const stage of ["ingest", "valuation", "display"] as const) {
      expect([...askingSourceIds(stage, {})].sort()).toEqual(["ebay_browse:ebay_gb_active", "ebay_browse:ebay_us_active"]);
    }
  });

  it("a Soldgraph active source needs the opt-in, and the source controls still apply", () => {
    expect(askingSourceIds("valuation", { MARKET_SOURCES_ENABLED_ACTIVE: "soldgraph:ebay_gb_active" }).has("soldgraph:ebay_gb_active")).toBe(true);
    expect(askingSourceIds("valuation", {
      MARKET_SOURCES_ENABLED_ACTIVE: "soldgraph:*", MARKET_SOURCES_DISABLED_VALUATION: "soldgraph:vinted_gb_active",
    }).has("soldgraph:vinted_gb_active")).toBe(false);
    expect(askingSourceIds("display", { MARKET_SOURCES_DISABLED_DISPLAY: "ebay_browse:*" }).size).toBe(0);
  });

  it("MARKET_ASKING_SOURCES narrows the list; unknown ids are ignored", () => {
    expect([...askingSourceIds("valuation", { MARKET_ASKING_SOURCES: "ebay_browse:ebay_gb_active, made:up" })]).toEqual(["ebay_browse:ebay_gb_active"]);
  });

  it("policy defaults (15%, all, spread 2×, min 2) and env overrides with bounds", () => {
    expect(askingPolicy({})).toEqual(DEFAULT_ASKING_POLICY);
    expect(DEFAULT_ASKING_POLICY).toMatchObject({ offerDiscount: 0.15, discountPolicy: "all", spreadRatio: 2, minListings: 2 });
    expect(askingPolicy({ MARKET_ASKING_OFFER_DISCOUNT: "0.1", MARKET_ASKING_DISCOUNT_POLICY: "best_offer_only", MARKET_ASKING_SPREAD_RATIO: "3" }))
      .toMatchObject({ offerDiscount: 0.1, discountPolicy: "best_offer_only", spreadRatio: 3 });
    expect(askingPolicy({ MARKET_ASKING_OFFER_DISCOUNT: "0.9", MARKET_ASKING_DISCOUNT_POLICY: "nope" })).toMatchObject({ offerDiscount: 0.15, discountPolicy: "all" });
  });

  it("asking estimates are published in no market by default", () => {
    expect(askingEstimateMarkets({}).size).toBe(0);
    expect([...askingEstimateMarkets({ MARKET_ASKING_ESTIMATE_MARKETS: "uk,FR,xx" })].sort()).toEqual(["FR", "UK"]);
  });

  it("every registry entry has its market's own currency", () => {
    const cur = { UK: "GBP", FR: "EUR", US: "USD" } as const;
    for (const s of ASKING_SOURCE_REGISTRY) expect(s.currency).toBe(cur[s.market]);
  });
});

describe("estimateAsking", () => {
  it("n=0 → none; n=1 → indicative only", () => {
    expect(estimateAsking("UK", [], P)).toMatchObject({ basis: "none", value: null, nSupporting: 0 });
    expect(estimateAsking("UK", [uk(12)], P)).toMatchObject({ basis: "asking_indicative", value: null, indicative: 12, nSupporting: 1 });
  });

  it("n=2 → mean of the offer-adjusted figures", () => {
    expect(estimateAsking("UK", [uk(10), uk(14)], P)).toMatchObject({ basis: "asking_estimate", value: 10.2, nSupporting: 2, offerDiscount: 0.15, discountPolicy: "all" });
  });

  it("n≥3 → median", () => {
    expect(estimateAsking("UK", [uk(10), uk(12), uk(19)], P).value).toBe(10.2);
  });

  it("spread: 2 listings more than 2× apart → indicative (configurable)", () => {
    const r = estimateAsking("UK", [uk(10), uk(20.5)], P);
    expect(r).toMatchObject({ basis: "asking_indicative", spreadConflict: true, value: null });
    expect(estimateAsking("UK", [uk(10), uk(20)], P).basis).toBe("asking_estimate");
    expect(estimateAsking("UK", [uk(10), uk(20.5)], { ...P, spreadRatio: 2.5 }).basis).toBe("asking_estimate");
  });

  it("discount policies", () => {
    const rows = [uk(20, { bestOfferEnabled: true }), uk(20, { bestOfferEnabled: false })];
    expect(estimateAsking("UK", rows, P).value).toBe(17);
    expect(estimateAsking("UK", rows, { ...P, discountPolicy: "best_offer_only" }).value).toBe(18.5);
    // Vinted always accepts offers.
    expect(discountApplies({ sourceId: "soldgraph:vinted_gb_active", bestOfferEnabled: null }, "best_offer_only")).toBe(true);
    expect(discountApplies({ sourceId: "soldgraph:ebay_gb_active", bestOfferEnabled: null }, "best_offer_only")).toBe(false);
  });

  it("one listing per seller, per item (across sources), and per seller-less near-duplicate", () => {
    const rows = [
      uk(10, { sellerKey: "a" }),
      uk(11, { sellerKey: "a" }), // same seller
      uk(12, { externalId: "v1|555|0", sellerKey: "b" }),
      uk(13, { sourceId: "ebay_browse:ebay_gb_active", externalId: "555", sellerKey: "c" }), // same eBay item
      uk(14, { sourceId: "soldgraph:vinted_gb_active", sellerKey: null, titleKey: "mickey pin", externalId: "v1" }),
      uk(14.1, { sourceId: "soldgraph:vinted_gb_active", sellerKey: null, titleKey: "mickey pin", externalId: "v2" }), // near-duplicate
    ];
    const r = independentListings(rows, P.nearDuplicatePriceTolerance);
    expect(r.kept.map(k => k.price)).toEqual([10, 12, 14]);
    expect(r.dropped).toEqual({ same_seller: 1, same_item: 1, near_duplicate: 1 });
  });

  it("the same seller on two marketplaces is two sellers", () => {
    const r = independentListings([uk(10, { sellerKey: "x" }), uk(11, { sourceId: "soldgraph:vinted_gb_active", sellerKey: "x" })], 0.02);
    expect(r.kept).toHaveLength(2);
  });

  it("pools one market only and never converts", () => {
    const r = estimateAsking("UK", [uk(10), uk(12), uk(30, { market: "US", currency: "USD", sourceId: "soldgraph:ebay_us_active" }), uk(11, { currency: "EUR" })], P);
    expect(r).toMatchObject({ basis: "asking_estimate", nSupporting: 2, currency: "GBP" });
    expect(r.dropped).toMatchObject({ unusable: 2 });
  });

  it("records provenance per source", () => {
    const r = estimateAsking("UK", [uk(10, { observedAt: "2026-12-01T00:00:00Z" }), uk(12, { sourceId: "ebay_browse:ebay_gb_active", observedAt: "2026-12-09T08:00:00Z" })], P);
    expect(r.evidenceSources).toEqual([
      { sourceId: "ebay_browse:ebay_gb_active", marketplace: "ebay", market: "UK", evidenceType: "asking", count: 1, newestObservedAt: "2026-12-09" },
      { sourceId: "soldgraph:ebay_gb_active", marketplace: "ebay", market: "UK", evidenceType: "asking", count: 1, newestObservedAt: "2026-12-01" },
    ]);
    expect(r.evidenceRefreshedAt).toBe("2026-12-09T08:00:00.000Z");
  });

  it("keys", () => {
    expect(normaliseItemId("ebay", "v1|123456|0")).toBe("ebay:123456");
    expect(normaliseItemId("ebay", "123456")).toBe("ebay:123456");
    expect(normaliseTitleKey("  Mickey   PIN! LE 500 ")).toBe(normaliseTitleKey("mickey pin le 500"));
    expect(imageKey("https://i.ebayimg.com/images/g/abc/s-l500.jpg?x=1")).toBe(imageKey("https://i.ebayimg.com/images/g/abc/s-l500.jpg"));
  });
});

describe("asking estimates from stored rows (asking.ts)", () => {
  const NOW = Date.parse("2026-12-10T12:00:00Z");
  const row = (price: number, over: Partial<AskingRow> = {}): AskingRow => ({
    source_id: "ebay_browse:ebay_gb_active", external_id: `v1|${price * 100}|0`, price, currency: "GBP", price_kind: "active",
    accepted: true, expires_at: "2026-12-20T00:00:00Z", last_seen_at: "2026-12-09T00:00:00Z", ...over,
  });

  it("gives an estimate from 2 rows and indicative from 1, per market", () => {
    expect(summariseAskingEstimates([row(10), row(14)], NOW, {})).toMatchObject([{ market: "UK", basis: "asking_estimate", estimate: 10.2, estimateDisplay: "~£10", nSupporting: 2 }]);
    expect(summariseAskingEstimates([row(10)], NOW, {})).toMatchObject([{ market: "UK", basis: "asking_indicative", estimate: null, indicative: 10 }]);
  });

  it("Soldgraph rows count only when opted in; a null expiry is current", () => {
    const sg = (p: number) => row(p, { source_id: "soldgraph:ebay_gb_active", expires_at: null, external_id: `${p}` });
    expect(summariseAskingEstimates([sg(10), sg(12)], NOW, {})).toEqual([]);
    expect(summariseAskingEstimates([sg(10), sg(12)], NOW, { MARKET_SOURCES_ENABLED_ACTIVE: "soldgraph:*" })).toMatchObject([{ basis: "asking_estimate", nSupporting: 2 }]);
  });
});

describe("provenance on stored rows and the read route", () => {
  const NOW = Date.parse("2026-12-10T12:00:00Z");
  const live = (price: number, id: string) => ({
    sourceId: "ebay_browse:ebay_gb_active", market: "UK" as const, evidenceType: "active" as const, priceKind: "active" as const,
    price, currency: "GBP", soldDate: null, bestOfferAccepted: null, matchScore: 90, seenAt: "2026-12-09T10:00:00Z", externalId: id,
  });

  it("writes basis, n_supporting, discount, policy and evidence_sources with the 121-allowed keys only", () => {
    const v = computeMarketValuation("UK", [live(10, "a"), live(14, "b")], { now: NOW, env: {} });
    const row = toMarketValuationRow("00000000-0000-4000-8000-000000000001", v, NOW);
    expect(row).toMatchObject({ basis: "asking_estimate", n_supporting: 2, offer_discount: 0.15, discount_policy: "all", evidence_refreshed_at: "2026-12-09T10:00:00.000Z" });
    expect(row.evidence_sources).toEqual([{ source_id: "ebay_browse:ebay_gb_active", marketplace: "ebay", market: "UK", evidence_type: "asking", count: 2, newest_observed_at: "2026-12-09" }]);
  });

  it("saves without the 121 columns when they don't exist yet", async () => {
    const writes: Array<{ table: string; keys: string[] }> = [];
    let first = true;
    const table = (name: string) => ({
      insert: async (rows: object[]) => { writes.push({ table: name, keys: Object.keys(rows[0]) }); return { error: null }; },
      upsert: async (rows: object[]) => {
        writes.push({ table: name, keys: Object.keys(rows[0]) });
        if (first) { first = false; return { error: { code: "PGRST204" } }; }
        return { error: null };
      },
    });
    const db = { from: table } as unknown as SupabaseClient;
    const v = computeMarketValuation("UK", [live(10, "a"), live(14, "b")], { now: NOW, env: {} });
    await saveMarketValuations(db, [toMarketValuationRow("00000000-0000-4000-8000-000000000001", v, NOW)]);
    expect(writes.map(w => [w.table, w.keys.includes("basis")])).toEqual([
      ["market_valuation_history", true], ["market_valuations", true], ["market_valuations", false],
    ]);
    expect(isMissingColumnError({ code: "42703" })).toBe(true);
    expect(isMissingColumnError({ code: "23505" })).toBe(false);
    expect(Object.keys(withoutProvenance({ basis: "sold", fair: 1 }))).toEqual(["fair"]);
  });

  const stored = (over: Partial<MarketValuation>): MarketValuation => ({
    pinId: "p", market: "UK", currency: "GBP", low: null, fair: 10, high: null, soldCount: 0, activeCount: 2,
    confidenceScore: 30, confidenceBand: "low", sources: [{ sourceId: "ebay_browse:ebay_gb_active", count: 2, latestDate: "2026-12-09" }],
    methodVersion: "v2.3", calculatedAt: "2026-12-10T00:00:00Z", expiresAt: "2026-12-17T00:00:00Z", ...over,
  } as MarketValuation);

  it("confidence labels for asking are distinct from sold bands", () => {
    expect(confidenceLabel("asking_estimate", "low")).toBe("asking_estimated");
    expect(confidenceLabel("asking_indicative", "insufficient")).toBe("asking_indicative");
    expect(confidenceLabel("sold", "high")).toBe("sold_high");
    expect(confidenceLabel("listings", "low")).toBe("listings_low");
  });

  it("older rows without a stored basis keep the count-derived basis", () => {
    expect(basisOf(stored({ soldCount: 3, activeCount: 0 }))).toBe("sold");
    expect(basisOf(stored({ basis: "asking_estimate" }))).toBe("asking_estimate");
  });

  it("asking values publish only in MARKET_ASKING_ESTIMATE_MARKETS and only with displayable sources", () => {
    const v = stored({ basis: "asking_estimate" });
    expect(askingValuePublishable(v, {})).toBe(false);
    expect(askingValuePublishable(v, { MARKET_ASKING_ESTIMATE_MARKETS: "UK" })).toBe(true);
    expect(askingValuePublishable(v, { MARKET_ASKING_ESTIMATE_MARKETS: "UK", MARKET_SOURCES_DISABLED_DISPLAY: "ebay_browse:*" })).toBe(false);
    expect(askingValuePublishable(stored({ basis: "sold", soldCount: 5 }), {})).toBe(true);
  });
});
