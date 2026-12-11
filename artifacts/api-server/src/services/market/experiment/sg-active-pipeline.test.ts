/**
 * Soldgraph active experiment, offline end to end on fixtures: plan →
 * (fake) ledger results → Browse-shaped items → analysis → validation sheet
 * (pin image + listing image, accepted and rejected rows) → validation page
 * → offer-discount calibration. Nothing is sent anywhere.
 */
import { describe, expect, it } from "vitest";
import { MARKET_CURRENCY } from "../valuation-v2";
import { fixtureSample } from "./fixture";
import type { CallResult } from "./runner";
import { sgCallKey, sgChannelPlans, sgResultsForChannel } from "./sg-active";
import { SOLDGRAPH_EBAY_ACTIVE_ROUTE } from "../adapters/soldgraph-ebay-active";
import { SOLDGRAPH_VINTED_ROUTE } from "../adapters/soldgraph-vinted-active";
import { activeValidationRows, analyseActive } from "./active-analyse";
import { VALIDATION_COLUMNS, parseCsv, toCsv } from "./analyse";
import { recordsFromRows, validationHtml } from "./validation-page";
import { calibrate, calibrationPairs, formatCalibration } from "./calibrate";
import type { SoldTruth } from "./active";

const NOW = Date.UTC(2026, 11, 11, 12);
const sample = fixtureSample();
// Fixture pins carry no image: give each a reference image, as `reference-images` does.
const pins = sample.pins.slice(0, 6).map(p => ({ ...p, referenceImageUrl: `https://cat.example.test/${p.pinhuntId}.jpg` }));
const COUNTRY = { UK: "uk", US: "us", FR: "fr" } as const;

function resultsFor(route: string, plan: NonNullable<ReturnType<typeof sgChannelPlans>["ebay"]>, vinted: boolean): Map<string, CallResult> {
  const out = new Map<string, CallResult>();
  for (const c of plan.calls) {
    const pin = pins.find(p => c.pinhuntIds.includes(p.pinhuntId))!;
    const currency = MARKET_CURRENCY[c.market];
    const row = (i: number, title: string, amount: number) => ({
      id: `${vinted ? "v" : ""}${100000000000 + i}${c.market}${pin.pinhuntId.replace(/\D/g, "")}`,
      title,
      displayed_price: { amount, currency },
      link: `https://example.test/${vinted ? "vinted" : "ebay"}/${i}`,
      image: `https://img.example.test/${i}.jpg`,
      ...(vinted ? {} : { pinhunt_seller_hash: `seller${i}` }),
    });
    const rows = [row(1, `Disney pin ${pin.pin.title} ${pin.pin.collection}`, 20), row(2, `Disney pin ${pin.pin.title} ${pin.pin.collection}`, 22), row(3, `Disney pin ${pin.pin.title} ${pin.pin.collection}`, 24), row(4, "Vintage brass doorknob lot", 5)];
    out.set(sgCallKey(route, COUNTRY[c.market], c.q), {
      key: c.key, country: COUNTRY[c.market], q: c.q, count: 200, rank: 1, conditional: false, scenarios: [], pinhuntIds: c.pinhuntIds,
      startedAt: new Date(NOW).toISOString(), latencyMs: 1, ok: true, rows, rowCount: rows.length, truncated: false, requestIds: [], cacheHit: null,
    } as CallResult);
  }
  return out;
}

describe("Soldgraph active experiment offline pipeline", () => {
  const ch = sgChannelPlans(pins, { seed: "t" });
  const ebay = analyseActive(pins, ch.ebay!, sgResultsForChannel(ch.ebay!, "ebay", resultsFor(SOLDGRAPH_EBAY_ACTIVE_ROUTE, ch.ebay!, false)), { truth: new Map(), primaryScenario: "L3" });
  const vinted = analyseActive(pins, ch.vintedUk!, sgResultsForChannel(ch.vintedUk!, "vinted", resultsFor(SOLDGRAPH_VINTED_ROUTE, ch.vintedUk!, true)), { truth: new Map(), primaryScenario: "L3" });

  it("accepts the matching listings and rejects the unrelated one", () => {
    const o = ebay.outcomes.find(x => x.scenario === "L3" && x.status === "ok")!;
    expect(o.accepted.length, JSON.stringify({ ex: o.excluded, rej: o.rejectedReasons, titles: o.rejected.map(r => r.item.title), raw: o.rawRows })).toBe(3);
    expect(o.rejected.map(r => r.item.title)).toEqual(["Vintage brass doorknob lot"]);
    expect(vinted.outcomes.every(x => x.market === "UK")).toBe(true);
  });

  it("draws a validation sheet with accepted and rejected rows, pin and listing images, and a page that embeds them", () => {
    const rows = activeValidationRows([...ebay.outcomes, ...vinted.outcomes], new Map(pins.map(p => [p.pinhuntId, p])), "t", { accepted: 10, rejected: 5 });
    const records = recordsFromRows(parseCsv(toCsv(rows)));
    expect(rows[0]).toEqual([...VALIDATION_COLUMNS]);
    expect(records.some(r => r.decision === "accepted")).toBe(true);
    expect(records.some(r => r.decision === "rejected")).toBe(true);
    for (const r of records) {
      expect(r.pin_image_url).toMatch(/^https:\/\//);
      expect(r.listing_image_url).toMatch(/^https:\/\/img\.example\.test\//);
      expect(r.listing_url).toMatch(/^https:\/\/example\.test\//);
    }
    const html = validationHtml(records, { generatedAt: new Date(NOW).toISOString(), listingKind: "active" });
    expect(html).toContain("pin_image_url");
    expect(html).toContain("https://img.example.test/1.jpg");
  });

  it("feeds the calibration: sold ÷ the pre-discount asking median, per source", () => {
    const truth = new Map<string, SoldTruth>(pins.map(p => [p.pinhuntId, { market: p.market, currency: MARKET_CURRENCY[p.market], fair: 18.7, band: "high", soldCount: 6 }]));
    const pairs = calibrationPairs([
      { source: "ebay", outcomes: ebay.outcomes.filter(o => o.scenario === "L3") },
      { source: "vinted", outcomes: vinted.outcomes },
    ], truth);
    expect(pairs.length).toBeGreaterThan(0);
    for (const p of pairs) expect(p.ratio).toBeCloseTo(18.7 / 22, 6); // median of 20/22/24
    const md = formatCalibration(calibrate(pairs));
    expect(md).toMatch(/15\.0%/);
  });
});
