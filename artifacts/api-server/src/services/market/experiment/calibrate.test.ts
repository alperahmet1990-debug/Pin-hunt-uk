/**
 * Offer-discount calibration (sold ÷ asking): pairing, the median CI, the
 * recommendation rule (n ≥ 15 and the CI excludes 15%) and the report.
 * Fixtures only; no network, no files.
 */
import { describe, expect, it } from "vitest";
import type { ActiveItem, ActiveOutcome, SoldTruth } from "./active";
import {
  CALIBRATION_CURRENT_DISCOUNT,
  CALIBRATION_MIN_N,
  calibrate,
  calibrationPairs,
  formatCalibration,
  medianCi,
  recommendDiscount,
  summariseRatios,
  type CalibrationPair,
} from "./calibrate";

const item = (id: string, price: number, seller: string): ActiveItem => ({
  itemId: id, legacyId: null, title: "t", price, currency: "GBP", shipping: null, shippingCurrency: null, buyingOptions: ["FIXED_PRICE"],
  condition: null, conditionId: null, country: null, imageUrl: null, url: null, variation: false, bidCount: null, sellerKey: seller,
});
const outcome = (pinhuntId: string, market: "UK" | "US" | "FR", prices: number[]): ActiveOutcome => {
  const independent = prices.map((p, i) => ({ item: item(`${pinhuntId}-${i}`, p, `s${i}`), match: { accepted: true, score: 1 } as never }));
  return {
    pinhuntId, market, scenario: "L3", status: "ok", rawRows: prices.length, calls: 1, usedFallback: false,
    excluded: {}, accepted: independent, rejected: [], rejectedReasons: {}, independent, bestOfferShare: 0,
  };
};
const truth = (market: "UK" | "US" | "FR", fair: number, band = "medium"): SoldTruth => ({ market, currency: "GBP", fair, band, soldCount: 5 });
const pair = (market: string, source: "ebay" | "vinted", ratio: number, i: number): CalibrationPair => ({
  pinhuntId: `P${i}`, market, source, sold: ratio * 100, asking: 100, ratio, soldBand: "medium",
});

describe("calibrationPairs", () => {
  it("pairs only the sold-truth market, medium/high by default, and uses the pre-discount asking figure", () => {
    const t = new Map<string, SoldTruth>([
      ["A", truth("UK", 17)], // asking median 20 → ratio 0.85
      ["B", truth("UK", 10, "low")], // low confidence: left out by default
      ["C", truth("US", 30)], // outcome is UK: market mismatch, left out
    ]);
    const ebay = [outcome("A", "UK", [18, 20, 22]), outcome("B", "UK", [10, 12]), outcome("C", "UK", [30, 31])];
    const vinted = [outcome("A", "UK", [20, 20]), outcome("D", "UK", [5, 6])]; // D has no truth
    const pairs = calibrationPairs([{ source: "ebay", outcomes: ebay }, { source: "vinted", outcomes: vinted }], t);
    expect(pairs.map(p => [p.source, p.pinhuntId, p.asking, Number(p.ratio.toFixed(3))])).toEqual([["ebay", "A", 20, 0.85], ["vinted", "A", 20, 0.85]]);
    const withLow = calibrationPairs([{ source: "ebay", outcomes: ebay }], t, { strongOnly: false });
    expect(withLow.map(p => p.pinhuntId)).toEqual(["A", "B"]);
  });

  it("skips outcomes the engine would not estimate (one listing, or a spread conflict)", () => {
    const t = new Map<string, SoldTruth>([["A", truth("UK", 10)], ["B", truth("UK", 10)]]);
    const pairs = calibrationPairs([{ source: "ebay", outcomes: [outcome("A", "UK", [12]), outcome("B", "UK", [5, 20])] }], t);
    expect(pairs).toEqual([]);
  });
});

describe("medianCi", () => {
  it("uses order statistics: none below 6 values, [x1, x6] at 6, [x4, x12] at 15", () => {
    expect(medianCi([1, 2, 3, 4, 5])).toBeNull();
    expect(medianCi([6, 1, 5, 2, 4, 3])).toEqual([1, 6]);
    const v = Array.from({ length: 15 }, (_, i) => i + 1);
    expect(medianCi(v)).toEqual([4, 12]);
  });
  it("does not underflow for large n", () => {
    const v = Array.from({ length: 2001 }, (_, i) => i);
    const ci = medianCi(v)!;
    expect(ci[0]).toBeGreaterThan(900);
    expect(ci[1]).toBeLessThan(1100);
  });
});

describe("recommendation rule", () => {
  it("never recommends below n 15, even with a tight CI far from 15%", () => {
    const ps = Array.from({ length: CALIBRATION_MIN_N - 1 }, (_, i) => pair("UK", "ebay", 0.6 + i * 0.001, i));
    const g = summariseRatios("UK", "ebay", ps);
    expect(g.impliedDiscount).toBeCloseTo(0.4, 1);
    expect(g.recommendation.change).toBe(false);
    expect(g.recommendation.reason).toMatch(/n 14 < 15/);
  });
  it("keeps 15% when the CI includes it", () => {
    const ps = Array.from({ length: 20 }, (_, i) => pair("UK", "ebay", 0.7 + i * 0.015, i)); // 0.70..0.985
    const g = summariseRatios("UK", "ebay", ps);
    expect(g.discountCi![0]).toBeLessThanOrEqual(CALIBRATION_CURRENT_DISCOUNT);
    expect(g.discountCi![1]).toBeGreaterThanOrEqual(CALIBRATION_CURRENT_DISCOUNT);
    expect(g.recommendation).toMatchObject({ change: false, suggested: null });
  });
  it("suggests the median implied discount (nearest 5 points) when n ≥ 15 and the CI excludes 15%", () => {
    const ps = Array.from({ length: 16 }, (_, i) => pair("FR", "vinted", 0.66 + i * 0.004, i)); // ≈ 31% discount
    const g = summariseRatios("FR", "vinted", ps);
    expect(g.n).toBe(16);
    expect(g.iqr).toBeGreaterThan(0);
    expect(g.discountCi![0]).toBeGreaterThan(CALIBRATION_CURRENT_DISCOUNT);
    expect(g.recommendation).toMatchObject({ change: true, suggested: 0.3 });
  });
  it("can suggest a smaller discount too, clamped to 0–50%", () => {
    expect(recommendDiscount({ n: 30, impliedDiscount: -0.08, discountCi: [-0.12, -0.02] })).toMatchObject({ change: true, suggested: 0 });
    expect(recommendDiscount({ n: 30, impliedDiscount: 0.7, discountCi: [0.6, 0.8] })).toMatchObject({ change: true, suggested: 0.5 });
  });
});

describe("calibrate + report", () => {
  it("groups per market × source and per market pooled, and the report states that nothing changes", () => {
    const ps = [
      ...Array.from({ length: 10 }, (_, i) => pair("UK", "ebay", 0.8 + i * 0.01, i)),
      ...Array.from({ length: 8 }, (_, i) => pair("UK", "vinted", 0.7 + i * 0.01, 100 + i)),
      ...Array.from({ length: 3 }, (_, i) => pair("US", "ebay", 0.9, 200 + i)),
    ];
    const c = calibrate(ps);
    expect(c.groups.map(g => `${g.market}/${g.source}/${g.n}`)).toEqual(["UK/ebay/10", "UK/vinted/8", "UK/all/18", "US/ebay/3", "US/all/3"]);
    expect(c.groups.find(g => g.source === "all" && g.market === "US")!.discountCi).toBeNull();
    const md = formatCalibration(c);
    expect(md).toMatch(/Nothing is changed by this report/);
    expect(md).toMatch(/\| UK \| Vinted \| 8 \|/);
    expect(formatCalibration(calibrate([]))).toMatch(/no pairs/);
  });
});
