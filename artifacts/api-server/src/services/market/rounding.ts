/**
 * Rounding policy for ESTIMATED values (maintainer, 11 Dec 2026). Pure.
 *
 * Presentation only: the stored value stays unrounded. Shared by the
 * valuation engine, the asking-price read path and the active-listing
 * experiment (experiment/rounding.ts re-exports it). The same helper
 * should live in the app as `formatEstimate` in
 * artifacts/pinhunt/utils/format.ts (separate issue); this copy lets the
 * active-listing experiment report how many displayed values would change.
 *
 *   < 20        → nearest 1
 *   20 – < 100  → nearest 5
 *   100 – < 500 → nearest 10
 *   ≥ 500       → nearest 25
 *
 * Same thresholds in GBP, USD and EUR (never converted). A positive value is
 * never shown as 0: anything under 1 is "under £1". Estimates carry a "~".
 * NOT for listing prices, past transactions, retail, purchase prices or a
 * collector's own valuation: those are shown exactly. Totals are summed from
 * unrounded values and rounded once.
 */

export const ROUNDING_BANDS: ReadonlyArray<{ below: number; step: number }> = [
  { below: 20, step: 1 },
  { below: 100, step: 5 },
  { below: 500, step: 10 },
  { below: Infinity, step: 25 },
];

export function roundingStep(value: number): number {
  return ROUNDING_BANDS.find(b => value < b.below)!.step;
}

/**
 * The rounded estimate, or null for a missing / non-finite / non-positive
 * value. Values in (0, 1) round to 1 (shown as "under 1", never 0). Halves
 * round up (38.5 → 40, 1237.5 → 1250).
 */
export function roundEstimate(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return null;
  if (value < 1) return 1;
  const step = roundingStep(value);
  // A tiny epsilon so binary noise (e.g. 2.4999999) doesn't flip a half.
  return Math.max(1, Math.round(value / step + 1e-9) * step);
}

const SYMBOL: Readonly<Record<string, string>> = { GBP: "£", USD: "$", EUR: "€" };

/** "~£40", "under £1", or null. Unknown currencies use the ISO code ("~40 CHF"). */
export function formatEstimate(value: number | null | undefined, currency: string): string | null {
  const r = roundEstimate(value);
  if (r === null) return null;
  const sym = SYMBOL[currency.toUpperCase()];
  const amount = r.toLocaleString("en-GB");
  if ((value as number) < 1) return sym ? `under ${sym}1` : `under 1 ${currency}`;
  return sym ? `~${sym}${amount}` : `~${amount} ${currency}`;
}

/** A total of estimates: summed unrounded, rounded once. */
export function roundedTotal(values: ReadonlyArray<number | null | undefined>): number | null {
  const ok = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
  if (!ok.length) return null;
  return roundEstimate(ok.reduce((a, b) => a + b, 0));
}

export interface RoundingImpact {
  values: number;
  /** Displayed figure differs from the 2-dp figure shown today. */
  changed: number;
  medianAbsShift: number | null;
  maxAbsShift: number | null;
  medianAbsShiftPct: number | null;
  maxAbsShiftPct: number | null;
  /** The rounded value sits in a different band from the raw value (e.g. 19.6 → 20). */
  crossesBand: number;
  /** Sum of rounded values minus the rounded sum (what a "sum the tiles" total would be off by). */
  totalRounded: number | null;
  sumOfRounded: number | null;
  totalDiscrepancy: number | null;
}

function med(v: number[]): number | null {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** How rounding changes a set of estimates (one currency). */
export function roundingImpact(values: ReadonlyArray<number>): RoundingImpact {
  const ok = values.filter(v => Number.isFinite(v) && v > 0);
  const shifts = ok.map(v => Math.abs((roundEstimate(v) as number) - v));
  const pcts = ok.map((v, i) => shifts[i] / v);
  const band = (v: number) => ROUNDING_BANDS.findIndex(b => v < b.below);
  const totalRounded = roundedTotal(ok);
  const sumOfRounded = ok.length ? ok.reduce((a, v) => a + (roundEstimate(v) as number), 0) : null;
  return {
    values: ok.length,
    changed: ok.filter(v => (roundEstimate(v) as number) !== Math.round(v * 100) / 100).length,
    medianAbsShift: med(shifts),
    maxAbsShift: shifts.length ? Math.max(...shifts) : null,
    medianAbsShiftPct: med(pcts),
    maxAbsShiftPct: pcts.length ? Math.max(...pcts) : null,
    crossesBand: ok.filter(v => band(roundEstimate(v) as number) !== band(v)).length,
    totalRounded,
    sumOfRounded,
    totalDiscrepancy: totalRounded !== null && sumOfRounded !== null ? sumOfRounded - totalRounded : null,
  };
}
