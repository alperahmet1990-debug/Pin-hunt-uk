/**
 * Offer-adjusted asking estimate from current listings: the single
 * methodology behind valuation v2's asking tier and the asking read path.
 * Pure: no I/O, no clock, no provider calls, no currency conversion.
 *
 * Input: listings of ONE market (UK, US or FR), from allow-listed asking
 * sources, already matched to the pin. Steps:
 *   1. usable: price > 0 in the market's own currency (anything else is
 *      left out, never converted);
 *   2. independent (one per seller / item / near-duplicate):
 *      - same marketplace item (eBay "v1|123|0" = "123") counts once, across
 *        sources (Soldgraph eBay and our Browse rows can hold the same item);
 *      - one listing per seller per marketplace (the cheapest), by the
 *        salted in-memory seller key;
 *      - a listing with no seller (Vinted) is a near-duplicate of another
 *        listing when their normalised titles match and prices are within
 *        2%, or they share an image; the cheaper is kept. eBay ↔ Vinted
 *        cross-listings are caught the same way;
 *   3. outliers on raw prices: ≥5 → 1.5×IQR; 3–4 → drop above 3× or below
 *      ⅓ of the median;
 *   4. n = 0 → "none"; n = 1 → "asking_indicative" (the asking price, no
 *      discount); 2 left with max/min > spreadRatio (default 2) →
 *      "asking_indicative"; only no-seller listings that don't differ in
 *      both title and price → "asking_indicative";
 *   5. otherwise "asking_estimate": each figure = asking × (1 − d) when the
 *      discount applies (policy "all": every listing; "best_offer_only":
 *      Best Offer listings and always-offer-able marketplaces), then
 *      n = 2 → mean, n ≥ 3 → median. Low/High (min/max figure) from
 *      rangeMinListings (4) listings.
 * Postage is never added: item price only (shipping is recorded separately).
 */
import type { MarketCode } from "@workspace/pin-repository";
import { askingSourceInfo, marketplaceOf, type AskingPolicy, type DiscountPolicy } from "./asking-config";

export const MARKET_CURRENCY_OF: Readonly<Record<MarketCode, string>> = { UK: "GBP", FR: "EUR", US: "USD" };

export interface AskingListing {
  sourceId: string;
  market: MarketCode;
  currency: string;
  price: number | null;
  /** The marketplace item id. */
  externalId?: string | null;
  /** In-memory salted seller key; null/undefined = not reported. */
  sellerKey?: string | null;
  /** normaliseTitleKey(title); null = unknown. */
  titleKey?: string | null;
  /** imageKey(url); null = unknown. */
  imageKey?: string | null;
  /** eBay Best Offer flag; null = not reported. */
  bestOfferEnabled?: boolean | null;
  /** When the listing was last seen (ISO). */
  observedAt?: string | null;
}

export type DuplicateReason = "same_item" | "same_seller" | "near_duplicate";
export type AskingBasis = "asking_estimate" | "asking_indicative" | "none";

export interface EvidenceSource {
  sourceId: string;
  marketplace: string;
  market: MarketCode;
  evidenceType: "sold" | "asking";
  count: number;
  /** Newest observed / sold date among the counted rows (YYYY-MM-DD); null when unknown. */
  newestObservedAt: string | null;
}

export interface AskingResult<T extends AskingListing = AskingListing> {
  market: MarketCode;
  currency: string;
  basis: AskingBasis;
  /** Independent listings before outlier trimming. */
  nIndependent: number;
  /** Listings behind the result (after trimming). */
  nSupporting: number;
  kept: T[];
  trimmed: number;
  dropped: Partial<Record<DuplicateReason | "unusable", number>>;
  spreadConflict: boolean;
  /** asking_estimate: the offer-adjusted value (2 dp, unrounded). */
  value: number | null;
  low: number | null;
  high: number | null;
  /** asking_indicative: the asking figure (single price, or median of the kept prices). */
  indicative: number | null;
  /** Discount used (asking_estimate only). */
  offerDiscount: number | null;
  discountPolicy: DiscountPolicy | null;
  /** Listings the discount was applied to (asking_estimate only). */
  discountedCount: number;
  evidenceSources: EvidenceSource[];
  /** Newest observedAt among the supporting listings (ISO); null when unknown. */
  evidenceRefreshedAt: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function quant(sorted: readonly number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const medianOf = (v: readonly number[]) => quant([...v].sort((a, b) => a - b), 0.5);
const meanOf = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/** Lower-case words, accents and punctuation removed, "pin"/"pins"/"disney" filler dropped, sorted. */
export function normaliseTitleKey(title: string | null | undefined): string | null {
  if (!title) return null;
  const words = title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(w => w && !["pin", "pins", "disney", "the", "a", "de", "le", "la"].includes(w));
  if (!words.length) return null;
  return [...new Set(words)].sort().join(" ");
}

/** An image link reduced to host + path (signed query strings differ per request). */
export function imageKey(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return `${u.hostname.toLowerCase()}${u.pathname}`;
  } catch {
    return null;
  }
}

/** eBay item ids from Browse ("v1|123|0") and Soldgraph ("123") compare equal. */
export function normaliseItemId(marketplace: string, id: string | null | undefined): string | null {
  if (!id) return null;
  const legacy = /^v1\|(\d+)\|/.exec(id)?.[1];
  return `${marketplace}:${legacy ?? id}`;
}

function dateOnly(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString().slice(0, 10);
}

/** Per-source counts and newest dates of the listings used. */
export function evidenceSourcesOf(
  rows: ReadonlyArray<{ sourceId: string; market: MarketCode; observedAt?: string | null }>,
  evidenceType: "sold" | "asking",
): EvidenceSource[] {
  const by = new Map<string, EvidenceSource>();
  for (const r of rows) {
    const cur = by.get(r.sourceId) ?? { sourceId: r.sourceId, marketplace: marketplaceOf(r.sourceId), market: r.market, evidenceType, count: 0, newestObservedAt: null };
    cur.count += 1;
    const d = dateOnly(r.observedAt);
    if (d && (!cur.newestObservedAt || d > cur.newestObservedAt)) cur.newestObservedAt = d;
    by.set(r.sourceId, cur);
  }
  return [...by.values()].sort((a, b) => b.count - a.count || a.sourceId.localeCompare(b.sourceId));
}

/**
 * Independent listings (step 2 above), cheapest first within each
 * duplicate group. `pricesClose` uses the policy's near-duplicate tolerance.
 */
export function independentListings<T extends AskingListing>(
  listings: readonly T[],
  tolerance: number,
): { kept: T[]; dropped: Partial<Record<DuplicateReason, number>> } {
  const dropped: Partial<Record<DuplicateReason, number>> = {};
  const drop = (r: DuplicateReason) => (dropped[r] = (dropped[r] ?? 0) + 1);
  // Cheapest first, then a stable order, so the kept one is the cheapest.
  const sorted = [...listings].sort((a, b) => (a.price as number) - (b.price as number) || a.sourceId.localeCompare(b.sourceId) || String(a.externalId).localeCompare(String(b.externalId)));
  const items = new Set<string>();
  const sellers = new Set<string>();
  const kept: T[] = [];
  const close = (a: number, b: number) => Math.abs(a - b) <= tolerance * Math.min(a, b);
  for (const l of sorted) {
    const mp = marketplaceOf(l.sourceId);
    const item = normaliseItemId(mp, l.externalId);
    if (item && items.has(item)) {
      drop("same_item");
      continue;
    }
    const seller = l.sellerKey ? `${mp}|${l.sellerKey}` : null;
    if (seller && sellers.has(seller)) {
      drop("same_seller");
      continue;
    }
    const near = kept.some(k =>
      (!k.sellerKey || !l.sellerKey) &&
      ((l.imageKey && k.imageKey && l.imageKey === k.imageKey) ||
        (l.titleKey && k.titleKey && l.titleKey === k.titleKey && close(l.price as number, k.price as number))));
    if (near) {
      drop("near_duplicate");
      continue;
    }
    if (item) items.add(item);
    if (seller) sellers.add(seller);
    kept.push(l);
  }
  return { kept, dropped };
}

/** Outlier rules on raw prices (step 3). */
export function trimAskingOutliers<T extends { price: number | null }>(rows: readonly T[], smallRatio: number): T[] {
  const price = (r: T) => r.price as number;
  if (rows.length >= 5) {
    const s = rows.map(price).sort((a, b) => a - b);
    const q1 = quant(s, 0.25);
    const q3 = quant(s, 0.75);
    const iqr = q3 - q1;
    const kept = rows.filter(r => price(r) >= q1 - 1.5 * iqr && price(r) <= q3 + 1.5 * iqr);
    return kept.length ? kept : [...rows];
  }
  if (rows.length >= 3) {
    const m = medianOf(rows.map(price));
    return rows.filter(r => price(r) <= m * smallRatio && price(r) >= m / smallRatio);
  }
  return [...rows];
}

/** Whether the discount applies to a listing under the policy. */
export function discountApplies(l: Pick<AskingListing, "sourceId" | "bestOfferEnabled">, policy: DiscountPolicy): boolean {
  if (policy === "all") return true;
  return l.bestOfferEnabled === true || askingSourceInfo(l.sourceId)?.offerAlways === true;
}

/** The asking estimate for one market (see the header). */
export function estimateAsking<T extends AskingListing>(market: MarketCode, listings: readonly T[], policy: AskingPolicy): AskingResult<T> {
  const currency = MARKET_CURRENCY_OF[market];
  const usable = listings.filter(l => l.market === market && l.currency === currency && typeof l.price === "number" && Number.isFinite(l.price) && l.price > 0);
  const { kept: independent, dropped } = independentListings(usable, policy.nearDuplicatePriceTolerance);
  const unusable = listings.length - usable.length;
  const base = {
    market,
    currency,
    nIndependent: independent.length,
    dropped: { ...dropped, ...(unusable ? { unusable } : {}) } as AskingResult["dropped"],
  };
  const finish = (rows: T[], over: Partial<AskingResult<T>>): AskingResult<T> => {
    const seen = rows.map(r => r.observedAt).filter((d): d is string => typeof d === "string" && !Number.isNaN(Date.parse(d))).sort();
    return {
      ...base,
      basis: "none",
      nSupporting: rows.length,
      kept: rows,
      trimmed: 0,
      spreadConflict: false,
      value: null,
      low: null,
      high: null,
      indicative: null,
      offerDiscount: null,
      discountPolicy: null,
      discountedCount: 0,
      evidenceSources: evidenceSourcesOf(rows, "asking"),
      evidenceRefreshedAt: seen.length ? new Date(Date.parse(seen[seen.length - 1])).toISOString() : null,
      ...over,
    };
  };

  if (independent.length === 0) return finish([], {});
  if (independent.length === 1) {
    return finish(independent, { basis: "asking_indicative", indicative: round2(independent[0].price as number) });
  }
  const kept = trimAskingOutliers(independent, policy.smallSampleOutlierRatio);
  const trimmed = independent.length - kept.length;
  const prices = kept.map(l => l.price as number);
  const conflict = kept.length === 2 && Math.max(...prices) > Math.min(...prices) * policy.spreadRatio;
  // Only listings from sources that never report a seller (Vinted): two must
  // differ in both title and price to count as independent.
  const anonymousOnly = kept.every(l => !l.sellerKey && askingSourceInfo(l.sourceId)?.hasSeller === false);
  const distinct = !anonymousOnly || kept.some((a, i) => kept.some((b, j) => j > i &&
    a.titleKey !== b.titleKey && Math.abs((a.price as number) - (b.price as number)) > policy.nearDuplicatePriceTolerance * Math.min(a.price as number, b.price as number)));
  if (kept.length < policy.minListings || conflict || !distinct) {
    const pool = kept.length ? kept : independent;
    return finish(pool, { basis: "asking_indicative", trimmed, spreadConflict: conflict, indicative: round2(medianOf(pool.map(l => l.price as number))) });
  }

  const d = policy.offerDiscount;
  let discounted = 0;
  const figures = kept.map(l => {
    if (!discountApplies(l, policy.discountPolicy)) return l.price as number;
    discounted += 1;
    return (l.price as number) * (1 - d);
  });
  const value = figures.length === 2 ? meanOf(figures) : medianOf(figures);
  let low: number | null = null;
  let high: number | null = null;
  if (kept.length >= policy.rangeMinListings) {
    low = Math.min(Math.min(...figures), value);
    high = Math.max(Math.max(...figures), value);
  }
  return finish(kept, {
    basis: "asking_estimate",
    trimmed,
    value: round2(value),
    low: low === null ? null : round2(low),
    high: high === null ? null : round2(high),
    offerDiscount: d,
    discountPolicy: policy.discountPolicy,
    discountedCount: discounted,
  });
}
