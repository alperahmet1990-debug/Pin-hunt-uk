/**
 * useAskingPrices(pinId): live eBay asking-price ranges per market (#912, #913).
 *
 * Reads GET /api/pins/:id/asking-prices: stored active eBay UK and US
 * listings, a range only where at least 4 are current. These are what
 * sellers are asking, never a sold price or a value.
 *
 * Newer servers (PR #1146) add, all optional: per-source labels on each
 * range (`sources`: "Listed on eBay UK" and a count) and `estimates`: the
 * offer-adjusted asking estimate per market (basis asking_estimate, or
 * asking_indicative for a single listing, which is never a value). Older
 * answers without them still read as before.
 *
 * 'off' when the server doesn't have the route yet, the caller isn't
 * signed in, or the call fails: the price card then falls back to the older
 * eBay UK asking estimate.
 */
import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { normaliseBasis, sourceLabel, type ValueBasis } from '@/utils/valuationDisplay';

export type AskingMarket = 'UK' | 'US' | 'FR';

const MARKETS: readonly string[] = ['UK', 'US', 'FR'];
const CURRENCY: Record<AskingMarket, string> = { UK: 'GBP', US: 'USD', FR: 'EUR' };

export interface AskingSource {
  /** "Listed on eBay UK". */
  label: string;
  count: number;
}

export interface AskingRange {
  market: AskingMarket;
  currency: string;
  low: number;
  median: number;
  high: number;
  count: number;
  latestSeenDate: string | null;
  /** Per-source labels (newer servers); empty when the server doesn't send them. */
  sources?: AskingSource[];
}

/** The offer-adjusted asking estimate for one market (newer servers only). */
export interface AskingEstimate {
  market: AskingMarket;
  currency: string;
  /** listings_offer_adjusted: `estimate` is set. single_listing: `indicative` is the asking price. */
  basis: Extract<ValueBasis, 'listings_offer_adjusted' | 'single_listing'>;
  /** Unrounded; round only for display. */
  estimate: number | null;
  indicative: number | null;
  nSupporting: number;
  offerDiscount: number | null;
  sources: AskingSource[];
  evidenceRefreshedAt: string | null;
}

export type AskingPrices =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; ranges: AskingRange[]; estimates?: AskingEstimate[] };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function toSources(raw: unknown, market: string): AskingSource[] {
  if (!Array.isArray(raw)) return [];
  const out: AskingSource[] = [];
  for (const item of raw) {
    const s = (item ?? {}) as Record<string, unknown>;
    const count = num(s.count);
    if (count === null || count <= 0) continue;
    const label = typeof s.label === 'string' && s.label
      ? s.label
      : typeof s.marketplace === 'string' ? sourceLabel(s.marketplace, market) : null;
    if (label) out.push({ label, count });
  }
  return out;
}

/** The `estimates` list of a newer answer; [] for older ones. */
export function toAskingEstimates(body: unknown): AskingEstimate[] {
  const list = (body as { estimates?: unknown[] } | null)?.estimates;
  if (!Array.isArray(list)) return [];
  const out: AskingEstimate[] = [];
  for (const raw of list) {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (typeof r.market !== 'string' || !MARKETS.includes(r.market)) continue;
    const market = r.market as AskingMarket;
    const basis = normaliseBasis(r.basis);
    const estimate = num(r.estimate);
    const indicative = num(r.indicative);
    if (basis !== 'listings_offer_adjusted' && basis !== 'single_listing') continue;
    if (basis === 'listings_offer_adjusted' ? !(estimate && estimate > 0) : !(indicative && indicative > 0)) continue;
    out.push({
      market,
      currency: typeof r.currency === 'string' ? r.currency : CURRENCY[market],
      basis,
      estimate: basis === 'listings_offer_adjusted' ? estimate : null,
      indicative: basis === 'single_listing' ? indicative : null,
      nSupporting: num(r.nSupporting) ?? num(r.count) ?? 0,
      offerDiscount: num(r.offerDiscount),
      sources: toSources(r.evidenceSources ?? r.sources, market),
      evidenceRefreshedAt: typeof r.evidenceRefreshedAt === 'string' ? r.evidenceRefreshedAt : null,
    });
  }
  return out;
}

export function toAskingRanges(body: unknown): AskingRange[] {
  const list = (body as { asking?: unknown[] } | null)?.asking;
  if (!Array.isArray(list)) return [];
  const out: AskingRange[] = [];
  for (const raw of list) {
    const r = raw as Record<string, unknown>;
    if (r.kind !== 'asking') continue;
    if (typeof r.market !== 'string' || !MARKETS.includes(r.market)) continue;
    const market = r.market as AskingMarket;
    if (typeof r.low !== 'number' || typeof r.high !== 'number' || typeof r.median !== 'number' || typeof r.count !== 'number') continue;
    out.push({
      market,
      currency: typeof r.currency === 'string' ? r.currency : CURRENCY[market],
      low: r.low,
      median: r.median,
      high: r.high,
      count: r.count,
      latestSeenDate: typeof r.latestSeenDate === 'string' ? r.latestSeenDate : null,
      sources: toSources(r.sources, market),
    });
  }
  return out;
}

export function useAskingPrices(pinId: string | null): AskingPrices {
  const { session } = useAuth();
  const token = session?.access_token ?? null;
  const [state, setState] = useState<AskingPrices>({ status: 'loading' });
  useEffect(() => {
    if (!pinId || !token) { setState({ status: 'off' }); return; }
    let cancelled = false;
    setState({ status: 'loading' });
    fetch(`${API_BASE}/pins/${encodeURIComponent(pinId)}/asking-prices`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(body => { if (!cancelled) setState({ status: 'ready', ranges: toAskingRanges(body), estimates: toAskingEstimates(body) }); })
      .catch(() => { if (!cancelled) setState({ status: 'off' }); });
    return () => { cancelled = true; };
  }, [pinId, token]);
  return state;
}
