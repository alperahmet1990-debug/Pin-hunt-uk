/**
 * useTradeValues(pinIds): per-pin sold, asking and community values in the
 * collector's home market, for trade value totals (valuation UI, 11 Dec 2026).
 *
 * - sold: the batched POST /api/pins/sold-values (useSoldValueLookup);
 * - asking: GET /api/pins/:id/asking-prices, only a newer server's
 *   offer-adjusted estimate (basis asking_estimate). A single listing is never
 *   a value, and older servers' asking ranges are not summed;
 * - community: one getCommunityPrices call for the list.
 * Values stay unrounded here; display rounds them. Nothing is converted:
 * only figures in the home currency are returned.
 */
import { useEffect, useMemo, useState } from 'react';
import type { PriceCurrency } from '@workspace/pin-repository';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { getCommunityPriceService } from '@/lib/communityPriceService';
import { toAskingEstimates } from '@/hooks/useAskingPrices';
import { usePriceCurrency } from '@/hooks/usePriceCurrency';
import { useSoldValueLookup } from '@/hooks/useTileSoldValues';
import type { Amount } from '@/utils/valuationDisplay';

export interface PinTradeValues {
  sold?: Amount;
  asking?: Amount;
  community?: Amount;
}

// Per market and pin: the asking estimate (null = none). Session cache.
const askingCache = new Map<string, Amount | null>();
const askingInflight = new Set<string>();

export function resetTradeValuesForTests() {
  askingCache.clear();
  askingInflight.clear();
}

async function loadAsking(pinId: string, market: 'UK' | 'US', token: string): Promise<void> {
  const key = `${market}|${pinId}`;
  askingInflight.add(key);
  try {
    const r = await fetch(`${API_BASE}/pins/${encodeURIComponent(pinId)}/asking-prices`, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) { askingCache.set(key, null); return; }
    const e = toAskingEstimates(await r.json()).find(x => x.market === market && x.basis === 'listings_offer_adjusted' && x.estimate);
    askingCache.set(key, e ? { value: e.estimate as number, currency: e.currency } : null);
  } catch {
    askingCache.set(key, null);
  } finally {
    askingInflight.delete(key);
  }
}

/**
 * `asking: false` skips the per-pin asking reads (there is no batch asking
 * route): long lists such as the whole collection use sold and community only.
 */
export function useTradeValues(pinIds: readonly string[], options: { asking?: boolean } = {}): { currency: PriceCurrency; valuesFor: (pinId: string) => PinTradeValues } {
  const withAsking = options.asking !== false;
  const { session } = useAuth();
  const token = session?.access_token ?? null;
  const [, , homeCurrency] = usePriceCurrency();
  const market: 'UK' | 'US' = homeCurrency === 'USD' ? 'US' : 'UK';
  const idsKey = useMemo(() => [...new Set(pinIds)].sort().join('\n'), [pinIds]);
  const ids = useMemo(() => (idsKey ? idsKey.split('\n') : []), [idsKey]);
  const { lookup: soldFor } = useSoldValueLookup(ids);
  const [askingVersion, setAskingVersion] = useState(0);
  const [community, setCommunity] = useState<Map<string, Amount>>(new Map());

  useEffect(() => {
    if (!withAsking || !token || ids.length === 0) return;
    const missing = ids.filter(id => !askingCache.has(`${market}|${id}`) && !askingInflight.has(`${market}|${id}`));
    if (!missing.length) return;
    let alive = true;
    void Promise.all(missing.map(id => loadAsking(id, market, token))).then(() => { if (alive) setAskingVersion(v => v + 1); });
    return () => { alive = false; };
  }, [ids, market, token, withAsking]);

  useEffect(() => {
    const service = getCommunityPriceService();
    if (!service || ids.length === 0) { setCommunity(new Map()); return; }
    let alive = true;
    service.getCommunityPrices(ids, homeCurrency)
      .then(list => {
        if (!alive) return;
        setCommunity(new Map(list.map(p => [p.pinId, { value: p.median, currency: p.currency }])));
      })
      .catch(() => { if (alive) setCommunity(new Map()); });
    return () => { alive = false; };
  }, [ids, homeCurrency]);

  const valuesFor = useMemo(() => (pinId: string): PinTradeValues => {
    const out: PinTradeValues = {};
    const sold = soldFor(pinId);
    if (sold && sold.currency === homeCurrency && sold.fair > 0) out.sold = { value: sold.fair, currency: sold.currency };
    const asking = withAsking ? askingCache.get(`${market}|${pinId}`) : undefined;
    if (asking && asking.currency === homeCurrency) out.asking = asking;
    const c = community.get(pinId);
    if (c && c.currency === homeCurrency) out.community = c;
    return out;
    // askingVersion: a new lookup when asking answers arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [soldFor, community, market, homeCurrency, askingVersion, withAsking]);

  return { currency: homeCurrency, valuesFor };
}
