/**
 * Valuation v2 wiring (SG-05, #408): feature flag, credit-limited evidence
 * collection, stored-evidence reads and market_valuations-only writes.
 * Supabase and every adapter are mocked; nothing here reaches a network.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { BudgetExceededError, InMemoryUsageStore } from "../soldgraph/client";
import { createSoldgraphClientFromEnv } from "../soldgraph/factory";
import { SupabaseUsageStore } from "../soldgraph/supabase-usage-store";
import type { AdapterSearchResult, MarketplaceAdapter, NormalisedListing } from "./adapter";
import { fixturePin } from "./__fixtures__/load";
import { computeMarketValuation } from "./valuation-v2";
import {
  collectPinEvidence,
  freshnessFilter,
  loadStoredEvidence,
  preserveDisabledSourceValuations,
  recordedSourceIds,
  revaluePinFromStoredEvidence,
  saveMarketValuations,
  toHistoryRow,
  withoutProvenance,
  isMissingColumnError,
  toMarketValuationRow,
  valuationV2Enabled,
} from "./valuation-v2-service";

const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);
const PIN_UUID = "3f2b8c1e-9d4a-4c6b-8e2f-1a2b3c4d5e6f";
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();
const ON = { MARKET_VALUATION_V2_ENABLED: "true" } as NodeJS.ProcessEnv;

// ─── Fakes ───────────────────────────────────────────────────────────────────

function listing(over: Partial<NormalisedListing>): NormalisedListing {
  return {
    sourceId: "soldgraph:ebay_gb_sold",
    externalId: "item-1",
    title: "Hatbox Ghost Haunted Mansion 50th Anniversary LE 2000 Disney pin",
    price: 25,
    listedPrice: null,
    shipping: null,
    currency: "GBP",
    soldDate: iso(5),
    priceKind: "sold",
    bestOfferAccepted: false,
    bestOfferAcceptedCount: null,
    medianExcludingBestOffer: null,
    url: null,
    condition: null,
    site: "uk",
    locationFilter: "domestic",
    itemCountry: null,
    displayedCurrency: "GBP",
    priceIsConverted: null,
    ...over,
  };
}

function fakeAdapter(
  sourceId: string,
  opts: {
    credits?: number;
    queries?: string[];
    evidenceType?: "sold" | "active";
    listings?: NormalisedListing[];
    error?: Error;
  } = {},
) {
  const search = vi.fn(async (query: string): Promise<AdapterSearchResult> => {
    if (opts.error) throw opts.error;
    return { sourceId, query, listings: opts.listings ?? [], rejected: {}, received: 0, truncated: false };
  });
  const adapter: MarketplaceAdapter = {
    sourceId,
    provider: sourceId.split(":")[0],
    market: "UK",
    currency: "GBP",
    evidenceType: opts.evidenceType ?? "sold",
    lang: "en",
    creditsPerSearch: opts.credits ?? 1,
    buildQueries: () => opts.queries ?? ["q1", "q2"],
    searchKey: q => `${sourceId}|${q}`,
    search,
  };
  return { adapter, search };
}

type Result = { data: unknown; error: unknown };

/** Records every table touched and every operation; resolves each table to a fixed result. */
function fakeDb(results: Record<string, Result>) {
  const calls: Array<{ table: string; op: string; args: unknown[] }> = [];
  const from = (table: string) => {
    const result = results[table] ?? { data: [], error: null };
    const builder: Record<string, unknown> = {};
    for (const op of ["select", "eq", "gt", "or"]) {
      builder[op] = (...args: unknown[]) => {
        calls.push({ table, op, args });
        return builder;
      };
    }
    builder.insert = (...args: unknown[]) => {
      calls.push({ table, op: "insert", args });
      return Promise.resolve({ error: (results[`${table}:insert`] ?? { error: null }).error });
    };
    builder.upsert = (...args: unknown[]) => {
      calls.push({ table, op: "upsert", args });
      return Promise.resolve({ error: (results[`${table}:upsert`] ?? { error: null }).error });
    };
    builder.then = (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject);
    return builder;
  };
  return { db: { from } as unknown as SupabaseClient, calls };
}

const SOURCES_ROWS = [
  { id: "soldgraph:ebay_gb_sold", market: "UK", currency: "GBP", evidence_type: "sold", enabled: true },
  { id: "soldgraph:vinted_gb_active", market: "UK", currency: "GBP", evidence_type: "active", enabled: true },
  { id: "soldgraph:ebay_us_sold", market: "US", currency: "USD", evidence_type: "sold", enabled: false },
];

const LISTING_ROWS = [
  ...[10, 12, 14].map((p, i) => ({
    source_id: "soldgraph:ebay_gb_sold", external_id: `uk-${i}`, price: String(p), currency: "GBP", sold_date: iso(3),
    price_kind: "sold", best_offer_accepted: false, match_score: "90.00", last_seen_at: iso(1),
    location_filter: "domestic", item_country: null, price_is_converted: null,
  })),
  // Disabled source: ignored.
  { source_id: "soldgraph:ebay_us_sold", price: "99", currency: "USD", sold_date: iso(3),
    price_kind: "sold", best_offer_accepted: false, match_score: "90", last_seen_at: iso(1) },
];

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("feature flag", () => {
  it("is on only when MARKET_VALUATION_V2_ENABLED is exactly 'true'", () => {
    expect(valuationV2Enabled({} as NodeJS.ProcessEnv)).toBe(false);
    expect(valuationV2Enabled({ MARKET_VALUATION_V2_ENABLED: "1" } as NodeJS.ProcessEnv)).toBe(false);
    expect(valuationV2Enabled(ON)).toBe(true);
  });
});

describe("collectPinEvidence", () => {
  const pin = fixturePin("hatbox");

  it("refuses to plan without a credit limit", async () => {
    const { adapter, search } = fakeAdapter("soldgraph:ebay_gb_sold");
    await expect(collectPinEvidence(pin, [adapter], {} as never)).rejects.toThrow(TypeError);
    await expect(collectPinEvidence(pin, [adapter], { creditLimit: -1 })).rejects.toThrow(TypeError);
    await expect(collectPinEvidence(pin, [adapter], { creditLimit: 1.5 })).rejects.toThrow(TypeError);
    expect(search).not.toHaveBeenCalled();
  });

  it("passes the credit limit to the planner: paid searches stop at the limit, free ones still run", async () => {
    const uk = fakeAdapter("soldgraph:ebay_gb_sold");
    const fr = fakeAdapter("soldgraph:ebay_fr_sold");
    const free = fakeAdapter("ebay_browse:ebay_gb_active", { credits: 0, evidenceType: "active" });
    const res = await collectPinEvidence(pin, [uk.adapter, fr.adapter, free.adapter], { creditLimit: 2 });
    expect(res.plannedCredits).toBe(2);
    expect(uk.search).toHaveBeenCalledTimes(2);
    expect(fr.search).not.toHaveBeenCalled();
    expect(free.search).toHaveBeenCalledTimes(2);

    const none = fakeAdapter("soldgraph:ebay_gb_sold");
    const zero = await collectPinEvidence(pin, [none.adapter], { creditLimit: 0 });
    expect(zero.plannedCredits).toBe(0);
    expect(none.search).not.toHaveBeenCalled();
  });

  it("stops every remaining search when the budget is reached", async () => {
    const uk = fakeAdapter("soldgraph:ebay_gb_sold", { error: new BudgetExceededError("2026-10", 100, 100) });
    const fr = fakeAdapter("soldgraph:ebay_fr_sold");
    const res = await collectPinEvidence(pin, [uk.adapter, fr.adapter], { creditLimit: 10 });
    expect(res.stoppedBy).toBe("budget");
    expect(uk.search).toHaveBeenCalledTimes(1);
    expect(fr.search).not.toHaveBeenCalled();
  });

  it("matches with matchListing v2, de-duplicates per item and keeps near-misses apart", async () => {
    const { adapter } = fakeAdapter("soldgraph:ebay_gb_sold", {
      queries: ["q1"],
      listings: [
        listing({ externalId: "a" }),
        listing({ externalId: "a" }),
        listing({ externalId: "b", price: null, priceKind: "sold_possible_offer", bestOfferAccepted: true, listedPrice: 40 }),
        listing({ externalId: "c", title: "Hatbox Ghost Haunted Mansion keychain" }),
      ],
    });
    const res = await collectPinEvidence(pin, [adapter], { creditLimit: 5, pinId: PIN_UUID });
    expect(res.accepted.map(c => c.listing.externalId).sort()).toEqual(["a", "b"]);
    expect(res.rejected.map(c => c.listing.externalId)).toEqual(["c"]);
    expect(res.evidence).toHaveLength(2);
    expect(res.evidence.every(e => e.market === "UK" && e.evidenceType === "sold")).toBe(true);
    // The accepted Best Offer has no sale price, so it never sets a figure.
    const v = computeMarketValuation("UK", res.evidence, { now: NOW });
    expect(v).toMatchObject({ fair: 25, soldCount: 1 });
    expect(v.excluded).toEqual({ best_offer: 1 });
  });

  it("keeps one accepted listing per seller, after matching: a seller's cheaper listing of another pin never knocks out this one", async () => {
    const active = { sourceId: "ebay_browse:ebay_gb_active", priceKind: "active" as const, soldDate: null, site: null, locationFilter: null };
    const { adapter } = fakeAdapter("ebay_browse:ebay_gb_active", {
      credits: 0,
      evidenceType: "active",
      queries: ["q1"],
      listings: [
        // Dealer A: a cheaper listing of a different pin (rejected by the matcher), and this pin.
        listing({ ...active, externalId: "a-other", price: 5, title: "Mickey Mouse Steamboat Willie Disney pin", sellerKey: "A" }),
        listing({ ...active, externalId: "a-match", price: 30, sellerKey: "A" }),
        // Dealer B: two listings of this pin; only the cheaper one counts.
        listing({ ...active, externalId: "b-1", price: 28, sellerKey: "B" }),
        listing({ ...active, externalId: "b-2", price: 24, sellerKey: "B" }),
        // No seller reported: always kept.
        listing({ ...active, externalId: "n-1", price: 26, sellerKey: null }),
      ],
    });
    const res = await collectPinEvidence(pin, [adapter], { creditLimit: 0 });
    expect(res.accepted.map(c => c.listing.externalId).sort()).toEqual(["a-match", "b-2", "n-1"]);
    expect(res.rejectedReasons.same_seller).toBe(1);
    expect(res.rejected.map(c => c.listing.externalId)).toEqual(["a-other"]);
    expect(res.evidence).toHaveLength(3);
  });

  it("never merges sellers across sources", async () => {
    const uk = fakeAdapter("ebay_browse:ebay_gb_active", {
      credits: 0, evidenceType: "active", queries: ["q1"],
      listings: [listing({ sourceId: "ebay_browse:ebay_gb_active", externalId: "uk", priceKind: "active", soldDate: null, sellerKey: "A" })],
    });
    const us = fakeAdapter("ebay_browse:ebay_us_active", {
      credits: 0, evidenceType: "active", queries: ["q1"],
      listings: [listing({ sourceId: "ebay_browse:ebay_us_active", externalId: "us", priceKind: "active", soldDate: null, sellerKey: "A" })],
    });
    const res = await collectPinEvidence(pin, [uk.adapter, us.adapter], { creditLimit: 0 });
    expect(res.accepted).toHaveLength(2);
    expect(res.rejectedReasons.same_seller).toBeUndefined();
  });
});

describe("stored evidence and market_valuations writes", () => {
  it("reads explicit columns of accepted, fresh rows from enabled sources only (by date, never by stored expiry)", async () => {
    const { db, calls } = fakeDb({
      market_sources: { data: SOURCES_ROWS, error: null },
      market_listings: { data: LISTING_ROWS, error: null },
    });
    const ev = await loadStoredEvidence(db, PIN_UUID, NOW);
    expect(ev).toHaveLength(3);
    expect(ev.every(e => e.market === "UK" && e.price !== null)).toBe(true);
    const selects = calls.filter(c => c.op === "select").map(c => String(c.args[0]));
    expect(selects.some(s => s.includes("*"))).toBe(false);
    // Item ids and region provenance are read (#450); links, location text and sellers are not.
    // The title is read only to build an in-memory near-duplicate key (asking-estimate.ts), never kept.
    expect(selects.join(" ")).not.toMatch(/listing_url|location_text|seller/);
    expect(calls).toContainEqual({ table: "market_listings", op: "eq", args: ["accepted", true] });
    // Freshness is by sold date / last seen, never expires_at (NULL for Soldgraph rows, 055).
    expect(calls.some(c => JSON.stringify(c.args).includes("expires_at"))).toBe(false);
    expect(calls).toContainEqual({ table: "market_listings", op: "or", args: [freshnessFilter(NOW)] });
    expect(freshnessFilter(NOW)).toBe(
      `sold_date.gte.${new Date(NOW - 365 * 86_400_000).toISOString()},last_seen_at.gte.${new Date(NOW - 30 * 86_400_000).toISOString()}`,
    );
  });

  it("builds rows with exactly the 049 + 055 columns and source keys", () => {
    const v = computeMarketValuation("UK", [], { now: NOW });
    const row = toMarketValuationRow(PIN_UUID, {
      ...v,
      sources: [{ source_id: "a:b", count: 2, latest_date: "2026-10-01" }],
      sourceSummaries: [
        { source_id: "a:b", provider: "a", evidence_type: "sold", count: 2, latest_date: "2026-10-01", median: 10, low: 1, high: 2,
          title: "x", listing_url: "https://x" } as never,
        { source_id: "c:d", provider: "c", evidence_type: "active", count: 3, latest_date: "2026-10-02", median: 11, low: 9, high: 14 },
      ],
    }, NOW);
    // 049 + 055 columns plus the 121 provenance columns (left out before 121 is applied).
    expect(Object.keys(row).sort()).toEqual([
      "active_count", "basis", "calculated_at", "confidence_band", "confidence_score", "currency", "discount_policy",
      "evidence_refreshed_at", "evidence_sources", "expires_at", "fair", "high", "low", "market", "method_version",
      "n_supporting", "offer_discount", "pin_id", "sold_count", "source_summaries", "sources", "updated_at",
    ]);
    expect(Object.keys(withoutProvenance(row)).sort()).toEqual([
      "active_count", "calculated_at", "confidence_band", "confidence_score", "currency", "expires_at", "fair",
      "high", "low", "market", "method_version", "pin_id", "sold_count", "source_summaries", "sources", "updated_at",
    ]);
    expect(row.sources).toEqual([{ source_id: "a:b", count: 2, latest_date: "2026-10-01" }]);
    // Rebuilt key by key: only the 055-allowed keys; low/high only for asking-price sources.
    expect(row.source_summaries).toEqual([
      { source_id: "a:b", provider: "a", evidence_type: "sold", count: 2, latest_date: "2026-10-01", median: 10 },
      { source_id: "c:d", provider: "c", evidence_type: "active", count: 3, latest_date: "2026-10-02", median: 11, low: 9, high: 14 },
    ]);
    const history = toHistoryRow(row);
    expect(Object.keys(history).sort()).toEqual([
      "active_count", "basis", "calculated_at", "confidence_band", "confidence_score", "currency", "discount_policy",
      "evidence_refreshed_at", "evidence_sources", "fair", "high", "low", "market", "method_version",
      "n_supporting", "offer_discount", "pin_id", "sold_count", "source_summaries", "sources",
    ]);
    expect(row.expires_at).toBe(new Date(NOW + 7 * 86_400_000).toISOString());
  });

  it("revalues from stored evidence and writes only market_valuations plus one history row per market", async () => {
    const { db, calls } = fakeDb({
      market_sources: { data: SOURCES_ROWS, error: null },
      market_listings: { data: LISTING_ROWS, error: null },
    });
    const res = await revaluePinFromStoredEvidence(db, PIN_UUID, { now: NOW, env: ON });
    expect(res.status).toBe("saved");
    const writes = calls.filter(c => c.op === "upsert");
    expect(writes.map(w => w.table)).toEqual(["market_valuations"]);
    // History is appended first (insert only, never update or delete), one row per market.
    const inserts = calls.filter(c => c.op === "insert");
    expect(inserts.map(w => w.table)).toEqual(["market_valuation_history"]);
    expect(calls.findIndex(c => c.op === "insert")).toBeLessThan(calls.findIndex(c => c.op === "upsert"));
    const hist = inserts[0].args[0] as Array<Record<string, unknown>>;
    expect(hist.map(r => [r.market, r.fair, r.method_version, r.calculated_at])).toEqual([
      ["UK", 12, "v2.3", new Date(NOW).toISOString()],
      ["FR", null, "v2.3", new Date(NOW).toISOString()],
      ["US", null, "v2.3", new Date(NOW).toISOString()],
    ]);
    expect(hist[0]).not.toHaveProperty("expires_at");
    expect(hist[0].source_summaries).toEqual([
      { source_id: "soldgraph:ebay_gb_sold", provider: "soldgraph", evidence_type: "sold", count: 3, latest_date: iso(3).slice(0, 10), median: 12 },
    ]);
    expect(writes[0].args[1]).toEqual({ onConflict: "pin_id,market" });
    const rows = writes[0].args[0] as Array<Record<string, unknown>>;
    expect(rows.map(r => [r.market, r.currency, r.fair, r.confidence_band])).toEqual([
      ["UK", "GBP", 12, "medium"],
      ["FR", "EUR", null, "insufficient"],
      ["US", "USD", null, "insufficient"],
    ]);
    const touched = new Set(calls.map(c => c.table));
    expect([...touched].sort()).toEqual(["market_listings", "market_sources", "market_valuation_history", "market_valuations"]);
    for (const t of ["pins", "user_pins", "pin_market_estimates", "ebay_listing_snapshots"]) expect(touched.has(t)).toBe(false);
  });

  it("does nothing while the flag is off", async () => {
    const { db, calls } = fakeDb({});
    expect(await revaluePinFromStoredEvidence(db, PIN_UUID, { now: NOW, env: {} as NodeJS.ProcessEnv })).toEqual({ status: "disabled" });
    expect(calls).toEqual([]);
  });

  it("writes a history row on every recalculation, even when the values have not changed", async () => {
    const { db, calls } = fakeDb({
      market_sources: { data: SOURCES_ROWS, error: null },
      market_listings: { data: LISTING_ROWS, error: null },
    });
    await revaluePinFromStoredEvidence(db, PIN_UUID, { now: NOW, env: ON });
    await revaluePinFromStoredEvidence(db, PIN_UUID, { now: NOW + 60_000, env: ON });
    const inserts = calls.filter(c => c.op === "insert" && c.table === "market_valuation_history");
    expect(inserts).toHaveLength(2);
    expect(inserts.map(i => (i.args[0] as unknown[]).length)).toEqual([3, 3]);
  });

  it("does not update the current row when the history row cannot be written", async () => {
    const { db, calls } = fakeDb({ "market_valuation_history:insert": { data: null, error: { message: "secret detail" } } });
    const row = toMarketValuationRow(PIN_UUID, computeMarketValuation("UK", [], { now: NOW }), NOW);
    await expect(saveMarketValuations(db, [row])).rejects.toThrow(/^valuation v2: save valuation history failed$/);
    expect(calls.some(c => c.op === "upsert")).toBe(false);
  });

  it("fails with a generic error on a database error", async () => {
    const { db } = fakeDb({ "market_valuations:upsert": { data: null, error: { message: "secret detail" } } });
    const row = toMarketValuationRow(PIN_UUID, computeMarketValuation("UK", [], { now: NOW }), NOW);
    await expect(saveMarketValuations(db, [row])).rejects.toThrow("valuation v2: save valuations failed");
    const failing = fakeDb({ market_sources: { data: null, error: { message: "secret detail" } } });
    await expect(loadStoredEvidence(failing.db, PIN_UUID, NOW)).rejects.toThrow(/^valuation v2: load sources failed$/);
  });
});

// Pending licence clarification (11 Dec 2026): MARKET_SOURCES_DISABLED_VALUATION.
describe("valuation source controls", () => {
  const OFF_BROWSE = { ...ON, MARKET_SOURCES_DISABLED_VALUATION: "ebay_browse:*" } as NodeJS.ProcessEnv;
  const BROWSE_SOURCE = { id: "ebay_browse:ebay_gb_active", market: "UK", currency: "GBP", evidence_type: "active", enabled: true };
  const browseRow = (i: number, p: number) => ({
    source_id: "ebay_browse:ebay_gb_active", external_id: `b-${i}`, price: String(p), currency: "GBP", sold_date: null,
    price_kind: "active", best_offer_accepted: null, match_score: "90", last_seen_at: iso(1),
    location_filter: null, item_country: "GB", price_is_converted: null, buying_options: ["FIXED_PRICE"],
  });
  const CALC_AT = "2026-12-04T15:00:00.000Z";
  const currentBrowseValue = {
    pin_id: PIN_UUID, market: "UK", currency: "GBP", low: "9.00", fair: "11.00", high: "15.00", sold_count: 0, active_count: 5,
    confidence_score: 40, confidence_band: "low",
    sources: [{ source_id: "ebay_browse:ebay_gb_active", count: 5, latest_date: "2026-12-04" }],
    source_summaries: [], method_version: "v2.2", calculated_at: "2026-12-04T15:00:00+00:00",
    expires_at: "2026-12-11T15:00:00+00:00", updated_at: "2026-12-04T15:00:00+00:00",
  };
  const soldOnlyValue = { ...currentBrowseValue, market: "US", sources: [{ source_id: "soldgraph:ebay_us_sold", count: 3, latest_date: "2026-12-01" }] };

  it("unset: eBay Browse rows are read as evidence, as today", async () => {
    const { db } = fakeDb({
      market_sources: { data: [...SOURCES_ROWS, BROWSE_SOURCE], error: null },
      market_listings: { data: [...LISTING_ROWS, browseRow(1, 10)], error: null },
    });
    const ev = await loadStoredEvidence(db, PIN_UUID, NOW, ON);
    expect(ev.map(e => e.sourceId)).toContain("ebay_browse:ebay_gb_active");
  });

  it("valuation-disabled source: its rows are not read as evidence (and stay stored)", async () => {
    const { db, calls } = fakeDb({
      market_sources: { data: [...SOURCES_ROWS, BROWSE_SOURCE], error: null },
      market_listings: { data: [...LISTING_ROWS, browseRow(1, 10), browseRow(2, 11)], error: null },
    });
    const ev = await loadStoredEvidence(db, PIN_UUID, NOW, OFF_BROWSE);
    expect(ev).toHaveLength(3);
    expect(ev.every(e => e.sourceId === "soldgraph:ebay_gb_sold")).toBe(true);
    expect(calls.some(c => ["insert", "upsert", "update", "delete"].includes(c.op))).toBe(false);
  });

  it("recordedSourceIds reads sources and source_summaries", () => {
    expect(recordedSourceIds({ sources: [{ source_id: "a:b" }], source_summaries: [{ source_id: "c:d" }, { source_id: "a:b" }] })).toEqual(["a:b", "c:d"]);
    expect(recordedSourceIds({})).toEqual([]);
  });

  it("no source disabled: preserving reads nothing (default behaviour unchanged)", async () => {
    const { db, calls } = fakeDb({});
    expect(await preserveDisabledSourceValuations(db, PIN_UUID, ON)).toBe(0);
    expect(calls).toEqual([]);
  });

  it("a replaced Browse-derived value that already has its history row: nothing copied", async () => {
    const { db, calls } = fakeDb({
      market_valuations: { data: [currentBrowseValue, soldOnlyValue], error: null },
      market_valuation_history: { data: [{ market: "UK", calculated_at: CALC_AT }], error: null },
    });
    expect(await preserveDisabledSourceValuations(db, PIN_UUID, OFF_BROWSE)).toBe(0);
    expect(calls.some(c => c.op === "insert")).toBe(false);
  });

  it("a Browse-derived value with no history row is copied to history before the recompute overwrites it", async () => {
    const { db, calls } = fakeDb({
      market_sources: { data: [...SOURCES_ROWS, BROWSE_SOURCE], error: null },
      market_listings: { data: [...LISTING_ROWS, browseRow(1, 10)], error: null },
      market_valuations: { data: [currentBrowseValue, soldOnlyValue], error: null },
      market_valuation_history: { data: [{ market: "UK", calculated_at: "2026-11-01T00:00:00Z" }], error: null },
    });
    const res = await revaluePinFromStoredEvidence(db, PIN_UUID, { now: NOW, env: OFF_BROWSE });
    expect(res.status).toBe("saved");
    const inserts = calls.filter(c => c.op === "insert");
    expect(inserts.map(c => c.table)).toEqual(["market_valuation_history", "market_valuation_history"]);
    const copied = inserts[0].args[0] as Array<Record<string, unknown>>;
    // Only the Browse-derived row, exactly as stored, with its provenance.
    expect(copied).toHaveLength(1);
    expect(copied[0]).toMatchObject({ market: "UK", fair: "11.00", active_count: 5, method_version: "v2.2", calculated_at: currentBrowseValue.calculated_at });
    expect(copied[0].sources).toEqual(currentBrowseValue.sources);
    expect(copied[0]).not.toHaveProperty("expires_at");
    // The copy comes before the new history row and before the overwrite.
    const firstInsert = calls.findIndex(c => c.op === "insert");
    expect(firstInsert).toBeLessThan(calls.findIndex(c => c.op === "upsert"));
    // The new value no longer uses the disabled source.
    const upserted = calls.find(c => c.op === "upsert")!.args[0] as Array<Record<string, unknown>>;
    const uk = upserted.find(r => r.market === "UK")!;
    expect(JSON.stringify(uk.sources)).not.toContain("ebay_browse");
    expect(uk).toMatchObject({ fair: 12, active_count: 0 });
    // Never an update or delete.
    expect(calls.some(c => c.op === "update" || c.op === "delete")).toBe(false);
  });

  it("if history can't be read or copied, the recompute stops and overwrites nothing", async () => {
    const failures: Array<Record<string, Result>> = [
      { market_valuation_history: { data: null, error: { message: "secret" } } },
      { market_valuation_history: { data: [], error: null }, "market_valuation_history:insert": { data: null, error: { message: "secret" } } },
      { market_valuations: { data: null, error: { message: "secret" } } },
    ];
    for (const fail of failures) {
      const { db, calls } = fakeDb({
        market_sources: { data: SOURCES_ROWS, error: null },
        market_listings: { data: LISTING_ROWS, error: null },
        market_valuations: { data: [currentBrowseValue], error: null },
        ...fail,
      });
      await expect(revaluePinFromStoredEvidence(db, PIN_UUID, { now: NOW, env: OFF_BROWSE })).rejects.toThrow(/^valuation v2: /);
      expect(calls.some(c => c.op === "upsert")).toBe(false);
    }
  });
});

// Every market_valuations write goes through saveMarketValuations, so the
// preservation above can't be skipped by a caller that saves directly.
describe("single save chokepoint", () => {
  const OFF_BROWSE = { ...ON, MARKET_SOURCES_DISABLED_VALUATION: "ebay_browse:*" } as NodeJS.ProcessEnv;
  const browseValue = {
    pin_id: PIN_UUID, market: "UK", currency: "GBP", low: "9.00", fair: "11.00", high: "15.00", sold_count: 0, active_count: 5,
    confidence_score: 40, confidence_band: "low",
    sources: [{ source_id: "ebay_browse:ebay_gb_active", count: 5, latest_date: "2026-12-04" }],
    source_summaries: [], method_version: "v2.2", calculated_at: "2026-12-04T15:00:00+00:00",
    expires_at: "2026-12-11T15:00:00+00:00", updated_at: "2026-12-04T15:00:00+00:00",
  };
  const newRow = () => toMarketValuationRow(PIN_UUID, computeMarketValuation("UK", [], { now: NOW }), NOW);

  it("saveMarketValuations itself copies a missing history row before overwriting", async () => {
    const { db, calls } = fakeDb({
      market_valuations: { data: [browseValue], error: null },
      market_valuation_history: { data: [], error: null },
    });
    await saveMarketValuations(db, [newRow()], OFF_BROWSE);
    const writes = calls.filter(c => c.op === "insert" || c.op === "upsert").map(c => `${c.table}:${c.op}`);
    expect(writes).toEqual(["market_valuation_history:insert", "market_valuation_history:insert", "market_valuations:upsert"]);
    expect((calls.find(c => c.op === "insert")!.args[0] as Array<Record<string, unknown>>)[0]).toMatchObject({ fair: "11.00", calculated_at: browseValue.calculated_at });
  });

  it("saveMarketValuations: copy fails → no overwrite (and no new history row)", async () => {
    const { db, calls } = fakeDb({
      market_valuations: { data: [browseValue], error: null },
      market_valuation_history: { data: [], error: null },
      "market_valuation_history:insert": { data: null, error: { message: "secret" } },
    });
    await expect(saveMarketValuations(db, [newRow()], OFF_BROWSE)).rejects.toThrow(/^valuation v2: preserve previous valuation failed$/);
    expect(calls.some(c => c.op === "upsert")).toBe(false);
    expect(calls.filter(c => c.op === "insert")).toHaveLength(1);
  });

  it("flag unset: saveMarketValuations reads nothing extra", async () => {
    const { db, calls } = fakeDb({ market_valuations: { data: [browseValue], error: null } });
    await saveMarketValuations(db, [newRow()], ON);
    expect(calls.map(c => `${c.table}:${c.op}`)).toEqual(["market_valuation_history:insert", "market_valuations:upsert"]);
  });

  it("no other api-server code writes market_valuations", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join, resolve } = await import("node:path");
    const root = resolve(__dirname, "../../..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "dist") continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|mjs|js|cjs)$/.test(name) && !/\.test\./.test(name)) files.push(p);
      }
    };
    for (const d of ["src", "scripts"]) walk(join(root, d));
    expect(files.length).toBeGreaterThan(10);
    const writers = files.filter(f => {
      const text = readFileSync(f, "utf8");
      return /from\(\s*["'`]market_valuations["'`]\s*\)[^;]{0,300}?\.(insert|upsert|update|delete)\(/.test(text);
    });
    expect(writers.map(f => f.slice(root.length + 1))).toEqual(["src/services/market/valuation-v2-service.ts"]);
  });
});

describe("createSoldgraphClientFromEnv", () => {
  const supabaseStore = () => new SupabaseUsageStore({} as SupabaseClient);

  it("refuses while the kill switch is off, without building a store", () => {
    const createStore = vi.fn(supabaseStore);
    const createClient = vi.fn();
    expect(() => createSoldgraphClientFromEnv({} as NodeJS.ProcessEnv, {}, { createStore, createClient })).toThrow(
      "Soldgraph provider is disabled",
    );
    expect(createStore).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
  });

  it("refuses without the Supabase-backed usage store, and never falls back to memory", () => {
    const env = { SOLDGRAPH_ENABLED: "true" } as NodeJS.ProcessEnv;
    const createClient = vi.fn();
    expect(() => createSoldgraphClientFromEnv(env, {}, { createStore: () => null, createClient })).toThrow(
      "Soldgraph provider is not configured",
    );
    expect(() =>
      createSoldgraphClientFromEnv(env, {}, { createStore: () => new InMemoryUsageStore() as never, createClient }),
    ).toThrow("Soldgraph provider is not configured");
    // The real env factory returns null without SUPABASE_SERVICE_ROLE_KEY.
    expect(() => createSoldgraphClientFromEnv({ ...env, SUPABASE_URL: "http://127.0.0.1:9" }, {}, { createClient })).toThrow(
      "Soldgraph provider is not configured",
    );
    expect(createClient).not.toHaveBeenCalled();
  });

  it("builds the client with the Supabase store when both are present", () => {
    const store = supabaseStore();
    const createClient = vi.fn(() => ({ search: vi.fn() }));
    createSoldgraphClientFromEnv({ SOLDGRAPH_ENABLED: "true" } as NodeJS.ProcessEnv, {}, { createStore: () => store, createClient });
    expect(createClient).toHaveBeenCalledWith({ usageStore: store });
  });
});
