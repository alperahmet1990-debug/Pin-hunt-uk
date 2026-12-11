/**
 * Vinted UK / FR active listings, offline end to end on fixtures:
 * adapter (mocked fetch) → match → stored market_listings row → asking
 * estimate → source labels, with the same opt-ins as eBay active
 * (MARKET_SOURCES_ENABLED_ACTIVE, the asking allow-list, and the
 * ingest / valuation / display source controls). One market per estimate,
 * no currency conversion. Nothing is sent anywhere and nothing is written.
 */
import { describe, expect, it, vi } from "vitest";
import { InMemoryUsageStore, createSoldgraphClient, type SoldgraphClock } from "../soldgraph/client";
import { fixturePin, readFixture } from "./__fixtures__/load";
import { createSoldgraphVintedAdapter, type VintedCountry } from "./adapters/soldgraph-vinted-active";
import { collectPinEvidence, toEvidence } from "./valuation-v2-service";
import { toListingRow } from "./refresh/refresh";
import { ingestBlockedSources, sourceAllowed } from "./active-sources";
import { askingSourceIds } from "./asking-config";
import { summariseAskingEstimates, type AskingRow } from "./asking";
import { computeMarketValuation } from "./valuation-v2";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const UK = "soldgraph:vinted_gb_active";
const FR = "soldgraph:vinted_fr_active";
const OPT_IN = { MARKET_SOURCES_ENABLED_ACTIVE: `${UK},${FR}` };

function adapterFor(country: VintedCountry, fixture: string) {
  const body = readFixture<unknown>(`soldgraph/${fixture}`);
  const clock: SoldgraphClock = { now: () => NOW, sleep: async () => {} };
  const store = new InMemoryUsageStore(clock.now);
  store.setBudget("2026-12", { limitCredits: 5, hardStop: true });
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
  const client = createSoldgraphClient({
    usageStore: store, apiKey: "test-key-not-real", enabled: true, fetch: fetchMock as unknown as typeof fetch, clock,
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  });
  return { adapter: createSoldgraphVintedAdapter(client, { country, clock: clock.now, maxQueries: 1 }), fetchMock };
}

async function storedRows(country: VintedCountry, fixture: string, pinKey: string): Promise<AskingRow[]> {
  const { adapter } = adapterFor(country, fixture);
  const collected = await collectPinEvidence(fixturePin(pinKey), [adapter], { creditLimit: 1 }, () => NOW);
  // Retention NULL (055, 121): no expiry on stored Vinted rows.
  return collected.accepted.map(c => toListingRow(c, "00000000-0000-4000-8000-000000000001", null, NOW) as unknown as AskingRow);
}

describe("Vinted active: opt-ins at every stage", () => {
  it("is off by default at ingest, valuation and display, and on only when opted in", () => {
    for (const id of [UK, FR]) {
      expect(ingestBlockedSources([id], {})).toEqual([id]);
      expect(sourceAllowed(id, "valuation", {})).toBe(false);
      expect(sourceAllowed(id, "display", {})).toBe(false);
      expect(ingestBlockedSources([id], OPT_IN)).toEqual([]);
      expect(askingSourceIds("valuation", OPT_IN).has(id)).toBe(true);
      expect(askingSourceIds("display", OPT_IN).has(id)).toBe(true);
    }
    // Source controls still win over the opt-in, per stage.
    expect(ingestBlockedSources([UK], { ...OPT_IN, MARKET_SOURCES_DISABLED_INGEST: UK })).toEqual([UK]);
    expect([...askingSourceIds("display", { ...OPT_IN, MARKET_SOURCES_DISABLED_DISPLAY: "soldgraph:*" })].filter(id => id.startsWith("soldgraph:"))).toEqual([]);
    // The asking allow-list can leave Vinted out even when opted in.
    expect(askingSourceIds("display", { ...OPT_IN, MARKET_ASKING_SOURCES: "soldgraph:ebay_gb_active" }).has(UK)).toBe(false);
  });
});

describe("Vinted UK: adapter → stored row → asking estimate → label", () => {
  it("stores the item price (before the fee) in GBP, a Vinted link, no expiry, and no image or seller", async () => {
    const rows = await storedRows("uk", "vinted-uk-hatbox.json", "hatbox");
    expect(rows.length).toBe(2); // the EUR row is rejected as currency_mismatch, never converted
    for (const r of rows) {
      expect(r).toMatchObject({ source_id: UK, currency: "GBP", price_kind: "active", accepted: true, expires_at: null });
      expect(JSON.stringify(r)).not.toMatch(/images1\.vinted|seller|buyer_protection/);
    }
    expect(rows.map(r => r.price).sort()).toEqual([10, 12]);
    expect(rows.find(r => r.price === 12)!.listing_url).toBe("https://www.vinted.co.uk/items/5560001-hatbox-ghost-pin");
  });

  it("gives a UK estimate labelled \"Listed on Vinted UK\" only when opted in, and nothing when display is disabled", async () => {
    const rows = await storedRows("uk", "vinted-uk-hatbox.json", "hatbox");
    expect(summariseAskingEstimates(rows, NOW, {})).toEqual([]);
    const [uk, ...rest] = summariseAskingEstimates(rows, NOW, OPT_IN);
    expect(rest).toEqual([]);
    expect(uk).toMatchObject({ market: "UK", currency: "GBP", basis: "asking_estimate", nSupporting: 2, estimate: 9.35, offerDiscount: 0.15 });
    expect(uk.evidenceSources).toEqual([expect.objectContaining({ sourceId: UK, marketplace: "vinted", market: "UK", count: 2, label: "Listed on Vinted UK" })]);
    expect(summariseAskingEstimates(rows, NOW, { ...OPT_IN, MARKET_SOURCES_DISABLED_DISPLAY: UK })).toEqual([]);
  });

  it("feeds valuation v2's asking tier through the same engine, gated at the valuation stage", async () => {
    const { adapter } = adapterFor("uk", "vinted-uk-hatbox.json");
    const collected = await collectPinEvidence(fixturePin("hatbox"), [adapter], { creditLimit: 1 }, () => NOW);
    const ev = collected.accepted.map(toEvidence);
    const on = computeMarketValuation("UK", ev, { now: NOW, env: OPT_IN });
    expect(on).toMatchObject({ basis: "asking_estimate", fair: 9.35, currency: "GBP" });
    expect(on.evidenceSources.map(e => [e.sourceId, e.evidenceType])).toEqual([[UK, "asking"]]);
    expect(computeMarketValuation("UK", ev, { now: NOW, env: {} }).basis).not.toBe("asking_estimate");
  });
});

describe("Vinted FR: French prices in EUR, its own market", () => {
  it("parses French decimals, drops GBP and sold rows, and labels the FR estimate \"Listed on Vinted FR\"", async () => {
    const rows = await storedRows("fr", "vinted-fr-listings.json", "steamboat");
    expect(rows.map(r => [r.price, r.currency]).sort()).toEqual([[24, "EUR"], [30, "EUR"]]);
    expect(rows.find(r => r.price === 24)!.listing_url).toBe("https://www.vinted.fr/items/6660001-pin-steamboat-willie"); // query string dropped at the adapter
    const [fr, ...rest] = summariseAskingEstimates(rows, NOW, OPT_IN);
    expect(rest).toEqual([]);
    expect(fr).toMatchObject({ market: "FR", currency: "EUR", basis: "asking_estimate", nSupporting: 2, estimate: 22.95, estimateDisplay: "~€25" });
    expect(fr.evidenceSources.map(e => e.label)).toEqual(["Listed on Vinted FR"]);
  });

  it("never pools UK and FR: one market per estimate, each in its own currency", async () => {
    const rows = [...(await storedRows("uk", "vinted-uk-hatbox.json", "hatbox")), ...(await storedRows("fr", "vinted-fr-listings.json", "steamboat"))];
    const out = summariseAskingEstimates(rows, NOW, OPT_IN);
    expect(out.map(e => [e.market, e.currency, e.nSupporting, e.evidenceSources.map(s => s.label).join()])).toEqual([
      ["UK", "GBP", 2, "Listed on Vinted UK"],
      ["FR", "EUR", 2, "Listed on Vinted FR"],
    ]);
  });
});
