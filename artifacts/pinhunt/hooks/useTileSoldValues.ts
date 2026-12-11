/**
 * useTileSoldValues(pinIds): "UK sold ~£12" labels for a list of pin tiles (#915).
 *
 * One POST /api/pins/sold-values per list (in chunks of 100 for longer
 * lists), never one call per tile. Only the collector's home market, and
 * only published sold values: a pin without one gets no label at all.
 *
 * Results are cached per market and pin for the session, so scrolling back,
 * switching tabs or opening the same set again doesn't ask again. When the
 * server has sold values switched off (404) the hook stops asking. Both reset
 * when the signed-in account changes.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { API_BASE } from '@/lib/apiBase';
import { usePriceCurrency } from '@/hooks/usePriceCurrency';
import { formatMoney } from '@/utils/format';

export type TileMarket = 'UK' | 'US';
export interface TileSoldValue { currency: string; fair: number; soldCount: number }

export const SOLD_VALUES_CHUNK = 100;
/** A list request that hasn't answered by then is dropped: no labels, try again next visit. */
export const SOLD_VALUES_TIMEOUT_MS = 10_000;

/** "UK sold ~£12" */
export function soldTileLabel(market: TileMarket, v: TileSoldValue): string {
  return `${market} sold ~${formatMoney(v.fair, v.currency, { whole: true })}`;
}

const cache = new Map<string, TileSoldValue | null>();
const inflight = new Set<string>();
const listeners = new Set<() => void>();
let off = false;
/** Whose answers the cache holds: another account (or signing out) starts afresh. */
let cacheUser: string | null = null;
const keyOf = (market: TileMarket, id: string) => `${market}|${id}`;
const notify = () => listeners.forEach(l => l());

/** For tests: forget cached values and the switched-off flag. */
export function resetTileSoldValuesForTests() {
  cache.clear();
  inflight.clear();
  off = false;
  cacheUser = null;
}

async function fetchChunk(ids: string[], market: TileMarket, token: string) {
  ids.forEach(id => inflight.add(keyOf(market, id)));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SOLD_VALUES_TIMEOUT_MS);
  try {
    const r = await fetch(`${API_BASE}/pins/sold-values`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pinIds: ids, market }),
      signal: controller.signal,
    });
    if (r.status === 404) { off = true; return; }
    if (!r.ok) return; // try again on the next visit
    const body = (await r.json()) as { values?: Record<string, unknown> };
    for (const id of ids) {
      const v = body.values?.[id] as Partial<TileSoldValue> | undefined;
      cache.set(keyOf(market, id), v && typeof v.fair === 'number' && typeof v.currency === 'string'
        ? { currency: v.currency, fair: v.fair, soldCount: typeof v.soldCount === 'number' ? v.soldCount : 0 }
        : null);
    }
  } catch {
    // Network trouble or a timeout: no labels, nothing else changes.
  } finally {
    clearTimeout(timer);
    ids.forEach(id => inflight.delete(keyOf(market, id)));
    notify();
  }
}

/** Returns a lookup: the tile label for a pin id, or undefined. */
export function useTileSoldValues(pinIds: readonly string[]): (pinId: string) => string | undefined {
  const { market, lookup } = useSoldValueLookup(pinIds);
  return useCallback((pinId: string) => {
    const v = lookup(pinId);
    return v ? soldTileLabel(market, v) : undefined;
  }, [market, lookup]);
}

/**
 * The same batched, cached sold values, unformatted (trade value totals,
 * valuation UI). Home market only.
 */
export function useSoldValueLookup(pinIds: readonly string[]): { market: TileMarket; lookup: (pinId: string) => TileSoldValue | undefined } {
  const { session } = useAuth();
  const token = session?.access_token ?? null;
  const userId = session?.user?.id ?? null;
  const [, , homeCurrency] = usePriceCurrency();
  const market: TileMarket = homeCurrency === 'USD' ? 'US' : 'UK';
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const l = () => setVersion(v => v + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);

  // A stable key, so a re-render with the same list doesn't ask again.
  const idsKey = useMemo(() => [...new Set(pinIds)].join('\n'), [pinIds]);

  useEffect(() => {
    if (userId !== cacheUser) {
      cache.clear();
      off = false;
      cacheUser = userId;
    }
    if (!token || off || !idsKey) return;
    const missing = idsKey.split('\n').filter(id => !cache.has(keyOf(market, id)) && !inflight.has(keyOf(market, id)));
    for (let i = 0; i < missing.length; i += SOLD_VALUES_CHUNK) {
      void fetchChunk(missing.slice(i, i + SOLD_VALUES_CHUNK), market, token);
    }
  }, [idsKey, market, token, userId]);

  const lookup = useCallback((pinId: string) => cache.get(keyOf(market, pinId)) ?? undefined,
    // A new function whenever results arrive, so memoised lists re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [market, version]);
  return { market, lookup };
}
