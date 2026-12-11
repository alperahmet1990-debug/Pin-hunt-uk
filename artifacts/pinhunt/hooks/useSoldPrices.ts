/**
 * useSoldPrices(pinId) — eBay sold-price values for a pin, plus "Get a price".
 *
 * Reads GET /api/pins/:id/market-valuations (valuation v2; only published
 * markets come back) and GET /api/pins/:id/price-request (has anyone asked,
 * is it running). requestPrice() POSTs a request; while it runs the hook
 * polls the request state and re-reads the values when it finishes.
 *
 * "off" means the server has sold prices switched off (404) or couldn't be
 * reached: the tile then renders nothing and the pin page is as before.
 * Never shows listings or links: those wait on the eBay terms review.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import type { AskingEstimate } from '@/hooks/useAskingPrices';
import { normaliseBasis, sourceLabel } from '@/utils/valuationDisplay';

export type SoldMarket = 'UK' | 'US';

export interface SoldValuation {
  market: SoldMarket;
  currency: string;
  low: number | null;
  fair: number;
  high: number | null;
  soldCount: number;
  calculatedAt: string;
  /** Sold confidence band ('high' | 'medium' | 'low') or the newer confidenceLabel; null when absent. */
  confidence?: string | null;
  /** "Sold on eBay UK" (newer servers' evidenceSources); empty when absent. */
  sourceLabels?: string[];
}

export type RequestState = 'none' | 'pending' | 'priced' | 'no_sales';

export interface RequestStatus {
  state: RequestState;
  checkedAt: string | null;
  nextRequestAt: string | null;
  requestsOpen: boolean;
  /** Markets a request searches (from the server); empty when unknown. */
  markets: SoldMarket[];
}

export type RequestError = 'daily_limit' | 'busy' | 'unavailable';

export type SoldPrices =
  | { status: 'loading' }
  | { status: 'off' }
  | {
      status: 'ready';
      valuations: SoldValuation[];
      request: RequestStatus;
      error: RequestError | null;
      /**
       * Asking-based v2 values from the same answer (newer servers: basis
       * asking_estimate / listings_offer_adjusted, or asking_indicative /
       * single_listing). They are never sold prices, so they are kept out of
       * `valuations` and handed to the price card's asking group instead.
       */
      askingValuations?: AskingEstimate[];
      /** True when polling hit POLL_LIMIT_MS without an answer; cleared by the next request. */
      timedOut: boolean;
      requestPrice: () => void;
    };

export const POLL_MS = 4000;
/** Stop polling after this long; the tile then offers the button again if nothing came back. */
export const POLL_LIMIT_MS = 3 * 60_000;

const CLOSED: RequestStatus = { state: 'none', checkedAt: null, nextRequestAt: null, requestsOpen: false, markets: [] };

function confidenceOf(v: Record<string, unknown>): string | null {
  if (typeof v.confidenceLabel === 'string') return v.confidenceLabel;
  const band = (v.confidence as { band?: unknown } | null | undefined)?.band;
  return typeof band === 'string' ? band : null;
}

function soldLabelsOf(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(e => (e ?? {}) as Record<string, unknown>)
    .filter(e => e.evidenceType === 'sold' && typeof e.label === 'string' && typeof e.count === 'number' && e.count > 0)
    .map(e => e.label as string);
}

/**
 * Splits a market-valuations answer into sold values and asking-based values.
 *
 * Sold and asking are kept apart (valuation UI, 11 Dec 2026): a value is
 * shown as "Sold" only when it rests on sales (soldCount > 0) and its basis
 * isn't an asking one. An asking-based v2 value (basis asking_estimate /
 * listings_offer_adjusted, or asking_indicative / single_listing) goes to
 * `asking`, so the price card shows it in the asking group rather than
 * losing it. An older 'listings' value (active listings, no offer
 * adjustment, no sales) is neither and is left out, as before.
 */
export function splitValuations(body: unknown): { sold: SoldValuation[]; asking: AskingEstimate[] } {
  const list = (body as { valuations?: unknown[] } | null)?.valuations;
  const sold: SoldValuation[] = [];
  const asking: AskingEstimate[] = [];
  if (!Array.isArray(list)) return { sold, asking };
  for (const raw of list) {
    const v = (raw ?? {}) as Record<string, unknown>;
    if ((v.market !== 'UK' && v.market !== 'US' && v.market !== 'FR') || typeof v.fair !== 'number' || !(v.fair > 0)) continue;
    const currency = typeof v.currency === 'string' ? v.currency : v.market === 'US' ? 'USD' : v.market === 'FR' ? 'EUR' : 'GBP';
    const basis = normaliseBasis(v.basis);
    if (basis === 'listings_offer_adjusted' || basis === 'single_listing') {
      const n = typeof v.nSupporting === 'number' ? v.nSupporting : typeof v.activeCount === 'number' ? v.activeCount : 0;
      asking.push({
        market: v.market,
        currency,
        basis,
        estimate: basis === 'listings_offer_adjusted' ? v.fair : null,
        indicative: basis === 'single_listing' ? v.fair : null,
        nSupporting: n,
        offerDiscount: typeof v.offerDiscount === 'number' ? v.offerDiscount : null,
        sources: askingSourcesOf(v.evidenceSources, v.market),
        evidenceRefreshedAt: typeof v.evidenceRefreshedAt === 'string' ? v.evidenceRefreshedAt : null,
      });
      continue;
    }
    if (v.market === 'FR') continue; // no French sold row on the card yet
    const soldCount = typeof v.soldCount === 'number' ? v.soldCount : 0;
    if (soldCount <= 0 || v.basis === 'listings') continue; // no sales behind it: not a sold price
    sold.push({
      market: v.market,
      currency,
      low: typeof v.low === 'number' ? v.low : null,
      fair: v.fair,
      high: typeof v.high === 'number' ? v.high : null,
      soldCount,
      calculatedAt: typeof v.calculatedAt === 'string' ? v.calculatedAt : '',
      confidence: confidenceOf(v),
      sourceLabels: soldLabelsOf(v.evidenceSources),
    });
  }
  return { sold, asking };
}

function askingSourcesOf(raw: unknown, market: string): { label: string; count: number }[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(e => (e ?? {}) as Record<string, unknown>)
    .filter(e => e.evidenceType !== 'sold' && typeof e.count === 'number' && e.count > 0)
    .map(e => ({
      label: typeof e.label === 'string' ? e.label : sourceLabel(String(e.marketplace ?? ''), market),
      count: e.count as number,
    }));
}

function toStatus(body: unknown): RequestStatus {
  const b = (body ?? {}) as Record<string, unknown>;
  const state = ['none', 'pending', 'priced', 'no_sales'].includes(String(b.state)) ? (b.state as RequestState) : 'none';
  return {
    state,
    checkedAt: typeof b.checkedAt === 'string' ? b.checkedAt : null,
    nextRequestAt: typeof b.nextRequestAt === 'string' ? b.nextRequestAt : null,
    requestsOpen: b.requestsOpen === true,
    markets: Array.isArray(b.markets) ? b.markets.filter((m): m is SoldMarket => m === 'UK' || m === 'US') : [],
  };
}

export function useSoldPrices(pinId: string | null): SoldPrices {
  const { session } = useAuth();
  const token = session?.access_token ?? null;
  const [valuations, setValuations] = useState<SoldValuation[] | null | 'off'>(null);
  const [askingValuations, setAskingValuations] = useState<AskingEstimate[]>([]);
  const [request, setRequest] = useState<RequestStatus>(CLOSED);
  const [error, setError] = useState<RequestError | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const pollStarted = useRef<number | null>(null);
  const alive = useRef(true);

  const headers = useCallback((): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);
  const base = pinId ? `${API_BASE}/pins/${encodeURIComponent(pinId)}` : null;

  const loadValuations = useCallback(async () => {
    if (!base) return;
    try {
      const r = await fetch(`${base}/market-valuations`, { headers: headers() });
      if (!alive.current) return;
      if (!r.ok) { setValuations('off'); return; }
      const split = splitValuations(await r.json());
      setAskingValuations(split.asking);
      setValuations(split.sold);
    } catch {
      if (alive.current) setValuations('off');
    }
  }, [base, headers]);

  const loadStatus = useCallback(async (): Promise<RequestStatus> => {
    if (!base) return CLOSED;
    try {
      const r = await fetch(`${base}/price-request`, { headers: headers() });
      const s = r.ok ? toStatus(await r.json()) : CLOSED;
      if (alive.current) setRequest(s);
      return s;
    } catch {
      if (alive.current) setRequest(CLOSED);
      return CLOSED;
    }
  }, [base, headers]);

  useEffect(() => {
    alive.current = true;
    setValuations(null);
    setRequest(CLOSED);
    setError(null);
    setTimedOut(false);
    if (!base || !token) {
      setValuations('off');
      return () => { alive.current = false; };
    }
    void loadValuations();
    void loadStatus().then(s => { if (s.state === 'pending') pollStarted.current = Date.now(); });
    return () => { alive.current = false; };
  }, [base, token, loadValuations, loadStatus]);

  // Poll while a request runs; re-read the values when it finishes.
  const pending = request.state === 'pending';
  useEffect(() => {
    if (!pending) return;
    if (pollStarted.current === null) pollStarted.current = Date.now();
    const t = setInterval(async () => {
      if (pollStarted.current !== null && Date.now() - pollStarted.current > POLL_LIMIT_MS) {
        clearInterval(t);
        pollStarted.current = null;
        if (alive.current) {
          setRequest(r => ({ ...r, state: 'none' }));
          setTimedOut(true);
        }
        return;
      }
      const s = await loadStatus();
      if (s.state !== 'pending') {
        clearInterval(t);
        pollStarted.current = null;
        await loadValuations();
      }
    }, POLL_MS);
    return () => clearInterval(t);
  }, [pending, loadStatus, loadValuations]);

  const requestPrice = useCallback(async () => {
    if (!base) return;
    setError(null);
    setTimedOut(false);
    setRequest(r => ({ ...r, state: 'pending' }));
    pollStarted.current = Date.now();
    try {
      const r = await fetch(`${base}/price-request`, { method: 'POST', headers: headers() });
      const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
      if (!alive.current) return;
      if (r.status === 202 || r.status === 409) return; // running; the poll takes over
      if (r.ok) {
        setRequest(prev => ({ ...prev, ...toStatus(body), requestsOpen: prev.requestsOpen, markets: prev.markets }));
        await loadValuations();
        return;
      }
      pollStarted.current = null;
      setRequest(prev => ({ ...prev, state: 'none' }));
      setError(r.status === 429 ? (body.error === 'daily_limit' ? 'daily_limit' : 'busy') : 'unavailable');
    } catch {
      if (!alive.current) return;
      pollStarted.current = null;
      setRequest(prev => ({ ...prev, state: 'none' }));
      setError('unavailable');
    }
  }, [base, headers, loadValuations]);

  if (valuations === null) return { status: 'loading' };
  if (valuations === 'off') return { status: 'off' };
  return { status: 'ready', valuations, askingValuations, request, error, timedOut, requestPrice: () => { void requestPrice(); } };
}
