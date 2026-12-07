/**
 * useAskingPrices(pinId): live eBay asking-price ranges per market (#912, #913).
 *
 * Reads GET /api/pins/:id/asking-prices: stored active eBay UK and US
 * listings, a range only where at least 4 are current. These are what
 * sellers are asking, never a sold price or a value.
 *
 * 'off' when the server doesn't have the route yet, the caller isn't
 * signed in, or the call fails: the price card then falls back to the older
 * eBay UK asking estimate.
 */
import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';

export type AskingMarket = 'UK' | 'US';

export interface AskingRange {
  market: AskingMarket;
  currency: string;
  low: number;
  median: number;
  high: number;
  count: number;
  latestSeenDate: string | null;
}

export type AskingPrices =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; ranges: AskingRange[] };

export function toAskingRanges(body: unknown): AskingRange[] {
  const list = (body as { asking?: unknown[] } | null)?.asking;
  if (!Array.isArray(list)) return [];
  const out: AskingRange[] = [];
  for (const raw of list) {
    const r = raw as Record<string, unknown>;
    if (r.kind !== 'asking') continue;
    if (r.market !== 'UK' && r.market !== 'US') continue;
    if (typeof r.low !== 'number' || typeof r.high !== 'number' || typeof r.median !== 'number' || typeof r.count !== 'number') continue;
    out.push({
      market: r.market,
      currency: typeof r.currency === 'string' ? r.currency : r.market === 'US' ? 'USD' : 'GBP',
      low: r.low,
      median: r.median,
      high: r.high,
      count: r.count,
      latestSeenDate: typeof r.latestSeenDate === 'string' ? r.latestSeenDate : null,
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
      .then(body => { if (!cancelled) setState({ status: 'ready', ranges: toAskingRanges(body) }); })
      .catch(() => { if (!cancelled) setState({ status: 'off' }); });
    return () => { cancelled = true; };
  }, [pinId, token]);
  return state;
}
