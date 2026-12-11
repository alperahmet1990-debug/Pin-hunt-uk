/**
 * Offline calibration of the asking-estimate offer discount (default 15%,
 * asking-config.ts). For each pin and market that has BOTH a validated sold
 * value (#1131's sold experiment: soldTruth, wrong-judged listings removed)
 * and an asking figure from the active run, the ratio sold / asking is the
 * share of the asking price buyers actually paid; 1 − ratio is the implied
 * discount.
 *
 * "Asking" is the engine's own pre-discount figure: valuation's proposal
 * estimator (n = 2 mean, n ≥ 3 median of the trimmed, one-per-seller
 * listings, postage excluded) with discount 0, and only where the engine
 * would make an asking estimate (≥ 2 kept, no spread conflict).
 *
 * Reported per market × source (eBay, Vinted) and per market (sources
 * pooled): n, median ratio, IQR, implied discount and a distribution-free
 * 95% confidence interval for the median (order statistics, binomial). The
 * recommendation rule changes nothing by itself: it only says "consider X%"
 * when n ≥ 15 in that group AND the CI for the implied discount excludes the
 * current 15%. Pure: no I/O, no network, no randomness.
 */
import { PRIMARY_CONFIG, askingPoints, estimateAsking, type ActiveOutcome, type SoldTruth } from "./active";

/** The discount the engine uses today (reference only: the default lives in asking-config.ts). */
export const CALIBRATION_CURRENT_DISCOUNT = 0.15;
/** Fewest pairs in a group before any change may be recommended. */
export const CALIBRATION_MIN_N = 15;

export type CalibrationSource = "ebay" | "vinted";

export interface CalibrationPair {
  pinhuntId: string;
  market: string;
  source: CalibrationSource;
  sold: number;
  asking: number;
  ratio: number;
  soldBand: string;
}

export interface CalibrationGroup {
  market: string;
  /** "all" = sources pooled. */
  source: CalibrationSource | "all";
  n: number;
  medianRatio: number | null;
  q1: number | null;
  q3: number | null;
  iqr: number | null;
  /** 1 − median ratio. */
  impliedDiscount: number | null;
  /** 95% CI for the implied discount (from the median ratio's CI), or null when n is too small for one. */
  discountCi: [number, number] | null;
  recommendation: { change: boolean; suggested: number | null; reason: string };
}

export interface CalibrationResult {
  current: number;
  minN: number;
  strongOnly: boolean;
  pairs: number;
  groups: CalibrationGroup[];
}

function quant(sorted: readonly number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/**
 * Distribution-free CI for the median: [x(k), x(n−k+1)] with the largest k
 * where P(Binomial(n, ½) < k) ≤ (1 − conf) / 2. Null when even k = 1 does
 * not reach the confidence (n < 6 at 95%).
 */
export function medianCi(values: readonly number[], conf = 0.95): [number, number] | null {
  const s = [...values].filter(Number.isFinite).sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return null;
  const alpha = (1 - conf) / 2;
  // log pmf of Binomial(n, ½), summed in log space so large n does not underflow.
  let logC = 0;
  let cdf = 0;
  let k = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) logC += Math.log((n - i + 1) / i);
    const next = cdf + Math.exp(logC - n * Math.LN2);
    // P(X < i + 1) = P(X ≤ i)
    if (next > alpha) break;
    cdf = next;
    k = i + 1;
  }
  if (k < 1) return null;
  return [s[k - 1], s[n - k]];
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

export function recommendDiscount(g: Pick<CalibrationGroup, "n" | "impliedDiscount" | "discountCi">, current = CALIBRATION_CURRENT_DISCOUNT, minN = CALIBRATION_MIN_N): CalibrationGroup["recommendation"] {
  if (g.n < minN) return { change: false, suggested: null, reason: `keep ${Math.round(current * 100)}%: n ${g.n} < ${minN}` };
  if (!g.discountCi || g.impliedDiscount === null) return { change: false, suggested: null, reason: `keep ${Math.round(current * 100)}%: no confidence interval` };
  const [lo, hi] = g.discountCi;
  if (current >= lo && current <= hi) return { change: false, suggested: null, reason: `keep ${Math.round(current * 100)}%: 95% CI ${pct(lo)} to ${pct(hi)} includes it` };
  // Suggest the median implied discount to the nearest 5 points, within the engine's 0–50% range.
  const suggested = Math.min(0.5, Math.max(0, Math.round(g.impliedDiscount * 20) / 20));
  return { change: true, suggested, reason: `consider ${Math.round(suggested * 100)}%: n ${g.n} ≥ ${minN} and 95% CI ${pct(lo)} to ${pct(hi)} excludes ${Math.round(current * 100)}%` };
}

export function summariseRatios(market: string, source: CalibrationGroup["source"], pairs: readonly CalibrationPair[], opts: { current?: number; minN?: number } = {}): CalibrationGroup {
  const r = pairs.map(p => p.ratio).filter(Number.isFinite).sort((a, b) => a - b);
  if (!r.length) {
    const g = { n: 0, impliedDiscount: null, discountCi: null };
    return { market, source, ...g, medianRatio: null, q1: null, q3: null, iqr: null, recommendation: recommendDiscount(g, opts.current, opts.minN) };
  }
  const med = quant(r, 0.5);
  const q1 = quant(r, 0.25);
  const q3 = quant(r, 0.75);
  const ci = medianCi(r);
  const g = {
    n: r.length,
    medianRatio: round3(med),
    q1: round3(q1),
    q3: round3(q3),
    iqr: round3(q3 - q1),
    impliedDiscount: round3(1 - med),
    // A higher ratio means a smaller discount: the bounds swap.
    discountCi: ci ? ([round3(1 - ci[1]), round3(1 - ci[0])] as [number, number]) : null,
  };
  return { market, source, ...g, recommendation: recommendDiscount(g, opts.current, opts.minN) };
}

/**
 * Pairs from the active run's outcomes (one list per source) and the sold
 * truth. Only the pin's sold-truth market is paired; by default only sold
 * values with medium/high confidence count.
 */
export function calibrationPairs(
  bySource: ReadonlyArray<{ source: CalibrationSource; outcomes: readonly ActiveOutcome[] }>,
  truth: ReadonlyMap<string, SoldTruth>,
  opts: { strongOnly?: boolean } = {},
): CalibrationPair[] {
  const strongOnly = opts.strongOnly ?? true;
  const out: CalibrationPair[] = [];
  const seen = new Set<string>();
  for (const { source, outcomes } of bySource) {
    for (const o of outcomes) {
      const t = truth.get(o.pinhuntId);
      if (!t || t.market !== o.market || !(t.fair > 0)) continue;
      if (strongOnly && t.band !== "medium" && t.band !== "high") continue;
      const key = `${source}|${o.pinhuntId}|${o.market}`;
      if (seen.has(key)) continue;
      const e = estimateAsking(askingPoints(o), { ...PRIMARY_CONFIG, discount: 0 });
      if (e.basis !== "asking_estimate" || e.value === null || !(e.value > 0)) continue;
      seen.add(key);
      out.push({ pinhuntId: o.pinhuntId, market: o.market, source, sold: t.fair, asking: e.value, ratio: t.fair / e.value, soldBand: t.band });
    }
  }
  return out;
}

export function calibrate(pairs: readonly CalibrationPair[], opts: { current?: number; minN?: number; strongOnly?: boolean } = {}): CalibrationResult {
  const current = opts.current ?? CALIBRATION_CURRENT_DISCOUNT;
  const minN = opts.minN ?? CALIBRATION_MIN_N;
  const markets = [...new Set(pairs.map(p => p.market))].sort();
  const groups: CalibrationGroup[] = [];
  for (const m of markets) {
    const inMarket = pairs.filter(p => p.market === m);
    for (const s of ["ebay", "vinted"] as const) {
      const ps = inMarket.filter(p => p.source === s);
      if (ps.length) groups.push(summariseRatios(m, s, ps, { current, minN }));
    }
    groups.push(summariseRatios(m, "all", inMarket, { current, minN }));
  }
  return { current, minN, strongOnly: opts.strongOnly ?? true, pairs: pairs.length, groups };
}

const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(1)}%`);
const num = (v: number | null) => (v === null ? "n/a" : v.toFixed(3));
const SOURCE_LABEL: Record<CalibrationGroup["source"], string> = { ebay: "eBay", vinted: "Vinted", all: "all sources" };

export function formatCalibration(c: CalibrationResult): string {
  const L = [
    "# Offer discount calibration (sold ÷ asking)",
    "",
    `Pairs: ${c.pairs} (pin + market with a ${c.strongOnly ? "medium/high-confidence " : ""}sold value from the sold experiment and an asking estimate from the active run). Asking = the engine's figure before the discount. Current discount ${pct(c.current)}; a change is only suggested when n ≥ ${c.minN} and the 95% CI excludes it. Nothing is changed by this report.`,
    "",
    "| Market | Source | n | Median ratio | Q1 | Q3 | IQR | Implied discount | 95% CI (discount) | Recommendation |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const g of c.groups) {
    L.push(`| ${g.market} | ${SOURCE_LABEL[g.source]} | ${g.n} | ${num(g.medianRatio)} | ${num(g.q1)} | ${num(g.q3)} | ${num(g.iqr)} | ${pct(g.impliedDiscount)} | ${g.discountCi ? `${pct(g.discountCi[0])} to ${pct(g.discountCi[1])}` : "n/a"} | ${g.recommendation.reason} |`);
  }
  if (!c.groups.length) L.push("| (no pairs) | | 0 | | | | | | | keep 15% |");
  L.push("", "Time mismatch: asking prices are from the active run; sold rows are up to ~90 days older.", "");
  return L.join("\n");
}
