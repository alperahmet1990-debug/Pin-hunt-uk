/**
 * How the app shows pin values (maintainer decisions, 11 Dec 2026). Pure.
 *
 * Four kinds of value, always kept apart and never blended into one figure:
 *   - sold:      marketplace sold evidence ("Sold on eBay UK · 7 sales");
 *   - asking:    an offer-adjusted estimate from current listings (2 listings:
 *                mean −15%; 3 or more: median −15%). One listing is shown as
 *                "1 listing at £X (asking)" and is never a value;
 *   - community: what members say it's worth;
 *   - personal:  the collector's own purchase price or own value.
 * Markets (UK/GBP, US/USD, FR/EUR) are never converted or added together.
 *
 * Rounding (presentation only, mirrors the server's
 * services/market/rounding.ts): under 20 to the nearest 1, under 100 to the
 * nearest 5, under 500 to the nearest 10, else the nearest 25, shown with a
 * "~". A positive value is never shown as 0 ("under £1"). Listing prices,
 * transaction prices, retail prices, purchase prices and personal values are
 * never rounded. Totals add the unrounded values and round once.
 */
import { formatMoney } from './format';

export type ValueKind = 'sold' | 'asking' | 'community' | 'personal';
export type ValueMarket = 'UK' | 'US' | 'FR';

export const VALUE_KINDS: readonly ValueKind[] = ['sold', 'asking', 'community', 'personal'];
/** Kinds that can be compared across the two sides of a trade (personal is private). */
export const TRADE_KINDS: readonly Exclude<ValueKind, 'personal'>[] = ['sold', 'asking', 'community'];

export const MARKET_CURRENCY: Readonly<Record<ValueMarket, string>> = { UK: 'GBP', US: 'USD', FR: 'EUR' };

export function marketOfCurrency(currency: string): ValueMarket | null {
  const c = currency.toUpperCase();
  return c === 'GBP' ? 'UK' : c === 'USD' ? 'US' : c === 'EUR' ? 'FR' : null;
}

// ─── Rounding ────────────────────────────────────────────────────────────────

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
 * The rounded estimate, or null for a missing, non-finite or non-positive
 * value. Under 1 rounds to 1 (never 0). Halves round up.
 */
export function roundEstimate(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) return null;
  if (value < 1) return 1;
  const step = roundingStep(value);
  // A tiny epsilon so binary noise (2.4999999) doesn't flip a half.
  return Math.max(1, Math.round(value / step + 1e-9) * step);
}

const SYMBOL: Readonly<Record<string, string>> = { GBP: '£', USD: '$', EUR: '€' };

/** "~£40", "~$1,250", "under £1", or null. Estimates only. */
export function formatEstimate(value: number | null | undefined, currency: string): string | null {
  const r = roundEstimate(value);
  if (r === null) return null;
  const sym = SYMBOL[currency.toUpperCase()];
  if ((value as number) < 1) return sym ? `under ${sym}1` : `under 1 ${currency}`;
  return `~${formatMoney(r, currency, { whole: true })}`;
}

/** An exact figure (listing, sale, retail, purchase or personal): never rounded. */
export function formatExact(value: number, currency: string): string {
  return formatMoney(value, currency);
}

/** Sum of unrounded values, rounded once; null when there is nothing to add. */
export function roundedTotal(values: ReadonlyArray<number | null | undefined>): number | null {
  const ok = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);
  if (!ok.length) return null;
  return roundEstimate(ok.reduce((a, b) => a + b, 0));
}

// ─── Labels ──────────────────────────────────────────────────────────────────

/** What each kind of value is, in a few words. */
export const KIND_LABEL: Readonly<Record<ValueKind, string>> = {
  sold: 'Sold',
  asking: 'Asking',
  community: 'Community',
  personal: 'Yours',
};

/** The evidence behind each kind. */
export const EVIDENCE_TYPE: Readonly<Record<ValueKind, string>> = {
  sold: 'Marketplace sales',
  asking: 'Current listings',
  community: "Members' prices",
  personal: 'Your own figure',
};

/**
 * Where a value came from. The server's new `basis` values and the names
 * used in the product decisions both map here; anything unknown is 'none'.
 */
export type ValueBasis = 'sold' | 'listings_offer_adjusted' | 'single_listing' | 'members' | 'none';

export function normaliseBasis(raw: unknown): ValueBasis {
  switch (raw) {
    case 'sold': return 'sold';
    case 'listings_offer_adjusted':
    case 'asking_estimate': return 'listings_offer_adjusted';
    case 'single_listing':
    case 'asking_indicative': return 'single_listing';
    case 'members': return 'members';
    default: return 'none';
  }
}

const MARKETPLACE_NAMES: Readonly<Record<string, string>> = { ebay: 'eBay', vinted: 'Vinted', whatnot: 'Whatnot' };

/** "Listed on eBay UK", "Listed on Vinted FR", "Sold on eBay US" (same wording as the server). */
export function sourceLabel(marketplace: string, market: string, evidenceType: 'asking' | 'sold' = 'asking'): string {
  const key = marketplace.toLowerCase();
  const name = MARKETPLACE_NAMES[key] ?? (marketplace ? marketplace[0].toUpperCase() + marketplace.slice(1) : 'Marketplace');
  return `${evidenceType === 'sold' ? 'Sold on' : 'Listed on'} ${name} ${market}`;
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "−15% offer-adjusted", or null when no discount was applied. */
export function offerNote(discount: number | null | undefined): string | null {
  if (typeof discount !== 'number' || !(discount > 0) || discount >= 1) return null;
  return `−${Math.round(discount * 100)}% offer-adjusted`;
}

/**
 * The asking line when there is no estimate: "1 listing at £12.50 (asking)",
 * or "2 listings around £17.50 (asking)" when they are too far apart. The
 * listing figure is shown exactly.
 */
export function indicativeLine(count: number, price: number, currency: string): string {
  return count <= 1
    ? `1 listing at ${formatExact(price, currency)} (asking)`
    : `${plural(count, 'listing', 'listings')} around ${formatExact(price, currency)} (asking)`;
}

// ─── Confidence ──────────────────────────────────────────────────────────────

/**
 * Confidence text. Sold bands and asking labels are separate scales and
 * never share wording, so an asking estimate can't read as a sold band.
 */
export function soldConfidenceText(band: string | null | undefined): string | null {
  switch (band) {
    case 'high':
    case 'sold_high': return 'High confidence';
    case 'medium':
    case 'sold_medium': return 'Medium confidence';
    case 'low':
    case 'sold_low': return 'Low confidence';
    default: return null;
  }
}

export function askingConfidenceText(basis: ValueBasis, label?: string | null): string {
  if (label === 'asking_indicative' || basis === 'single_listing') return 'Indicative only';
  if (label === 'listings_low') return 'Listings only';
  return basis === 'listings_offer_adjusted' ? 'Estimate from listings' : 'Asking range';
}

export function communityConfidenceText(step: string | null | undefined): string {
  return step === 'confident' ? 'Confident' : step === 'growing' ? 'Growing' : 'Early';
}

export const PERSONAL_CONFIDENCE = 'Your own figure';

// ─── Totals and coverage ─────────────────────────────────────────────────────

export interface Amount {
  value: number;
  currency: string;
}

/** One pin in a list, as the caller knows it. qty = copies held (≥ 1). */
export interface ValuedPin {
  pinhuntId: string;
  qty: number;
  sold?: Amount | null;
  asking?: Amount | null;
  community?: Amount | null;
  personal?: Amount | null;
}

export interface KindTotal {
  kind: ValueKind;
  currency: string;
  /** Sum of value × copies, unrounded. */
  total: number;
  /** Distinct pins with a value of this kind in this currency. */
  pinsValued: number;
  copiesValued: number;
}

export interface ValueSummary {
  /** Distinct pins in the list. */
  totalPins: number;
  totalCopies: number;
  /** One entry per kind and currency that has at least one value. Never mixed. */
  totals: KindTotal[];
}

const usable = (a: Amount | null | undefined): a is Amount =>
  !!a && typeof a.value === 'number' && Number.isFinite(a.value) && a.value > 0 && typeof a.currency === 'string' && a.currency.length > 0;

const copiesOf = (qty: number) => (Number.isFinite(qty) && qty >= 1 ? Math.floor(qty) : 1);

/**
 * Totals per kind and per currency. The same pin listed twice is counted
 * once for coverage (its copies are added). Nothing is ever converted.
 */
export function summariseValues(pins: readonly ValuedPin[], kinds: readonly ValueKind[] = VALUE_KINDS): ValueSummary {
  const byId = new Map<string, ValuedPin & { qty: number }>();
  for (const p of pins) {
    const prev = byId.get(p.pinhuntId);
    if (prev) byId.set(p.pinhuntId, { ...prev, qty: prev.qty + copiesOf(p.qty) });
    else byId.set(p.pinhuntId, { ...p, qty: copiesOf(p.qty) });
  }
  const totals = new Map<string, KindTotal>();
  let totalCopies = 0;
  for (const p of byId.values()) {
    totalCopies += p.qty;
    for (const kind of kinds) {
      const a = p[kind];
      if (!usable(a)) continue;
      const currency = a.currency.toUpperCase();
      const key = `${kind}|${currency}`;
      const t = totals.get(key) ?? { kind, currency, total: 0, pinsValued: 0, copiesValued: 0 };
      t.total += a.value * p.qty;
      t.pinsValued += 1;
      t.copiesValued += p.qty;
      totals.set(key, t);
    }
  }
  const order = (t: KindTotal) => kinds.indexOf(t.kind);
  return {
    totalPins: byId.size,
    totalCopies,
    totals: [...totals.values()].sort((a, b) => order(a) - order(b) || a.currency.localeCompare(b.currency)),
  };
}

/** "12 of 30 pins valued". */
export function coverageLine(valued: number, total: number): string {
  return `${valued} of ${plural(total, 'pin', 'pins')} valued`;
}

/**
 * A total with its coverage: "~£340 · 12 of 30 pins valued". Personal totals
 * are exact (they are the collector's own figures); the others are rounded
 * once from the unrounded sum.
 */
export function totalLine(t: KindTotal, totalPins: number): string {
  const amount = t.kind === 'personal' ? formatExact(Math.round(t.total * 100) / 100, t.currency) : formatEstimate(t.total, t.currency);
  return `${amount} · ${coverageLine(t.pinsValued, totalPins)}`;
}

/** The headline figure of a total (no coverage). */
export function totalAmount(t: KindTotal): string {
  return t.kind === 'personal' ? formatExact(Math.round(t.total * 100) / 100, t.currency) : formatEstimate(t.total, t.currency) ?? '';
}

// ─── Trade comparison ────────────────────────────────────────────────────────

export interface TradeSideTotals {
  totalPins: number;
  totals: KindTotal[];
}

export type TradeVerdict =
  | { comparable: true; kind: Exclude<ValueKind, 'personal'>; currency: string; balance: 'balanced' | 'give_higher' | 'get_higher'; line: string }
  | { comparable: false; line: string };

/** Within this share of the larger side, two totals are "roughly balanced". */
export const BALANCED_WITHIN = 0.2;

export const NOT_ENOUGH_TO_COMPARE = 'Not enough values to compare';

const KIND_WORD: Readonly<Record<Exclude<ValueKind, 'personal'>, string>> = { sold: 'sold prices', asking: 'asking estimates', community: 'community prices' };

/**
 * A neutral comparison of the two sides of a trade. Only when both sides are
 * fully valued with the same kind in the same currency (so a pin without a
 * value can't tip it); sold, then asking, then community. Otherwise "Not
 * enough values to compare". It never says who should add anything or pay.
 */
export function compareTrade(give: TradeSideTotals, get: TradeSideTotals, currency: string): TradeVerdict {
  if (give.totalPins === 0 || get.totalPins === 0) return { comparable: false, line: NOT_ENOUGH_TO_COMPARE };
  const cur = currency.toUpperCase();
  for (const kind of TRADE_KINDS) {
    const a = give.totals.find(t => t.kind === kind && t.currency === cur);
    const b = get.totals.find(t => t.kind === kind && t.currency === cur);
    if (!a || !b) continue;
    if (a.pinsValued < give.totalPins || b.pinsValued < get.totalPins) continue;
    const hi = Math.max(a.total, b.total);
    const lo = Math.min(a.total, b.total);
    const word = KIND_WORD[kind];
    if (hi <= 0) continue;
    if ((hi - lo) / hi <= BALANCED_WITHIN) {
      return { comparable: true, kind, currency: cur, balance: 'balanced', line: `Roughly balanced on ${word}` };
    }
    return a.total > b.total
      ? { comparable: true, kind, currency: cur, balance: 'give_higher', line: `Your side is higher on ${word}` }
      : { comparable: true, kind, currency: cur, balance: 'get_higher', line: `Their side is higher on ${word}` };
  }
  return { comparable: false, line: NOT_ENOUGH_TO_COMPARE };
}
