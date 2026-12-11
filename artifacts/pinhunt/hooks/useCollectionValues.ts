/**
 * useCollectionValues(pins): the collection's pins as ValuedPin rows for
 * CollectionValueSummary (valuation UI, 11 Dec 2026).
 *
 * Batched only, never one request per pin: sold from POST
 * /api/pins/sold-values (chunks of 100), community from one
 * getCommunityPrices call, and personal (the collector's own "Your price")
 * from one getMyPinPrices call. Asking estimates have no batch route, so the
 * collection totals leave them out. Copies come from the caller (per-copy
 * owned count, total_owned_qty), so a pin with 3 copies counts 3 times.
 */
import { useEffect, useMemo, useState } from 'react';
import { getCommunityPriceService } from '@/lib/communityPriceService';
import { useTradeValues } from '@/hooks/useTradeValues';
import type { CollectionMap } from '@/types/collection';
import { copiesOf } from '@/utils/holding';
import type { Amount, ValuedPin } from '@/utils/valuationDisplay';

export interface CollectionPin {
  pinhuntId: string;
  /** Copies held (per-copy owned count). */
  qty: number;
}

/**
 * Held pins and their copies, read through the per-copy holding (copiesOf:
 * total_owned_qty, For Trade copies included). ISO-only pins hold no copies
 * and are left out.
 */
export function collectionValuePins(collection: CollectionMap): CollectionPin[] {
  const out: CollectionPin[] = [];
  for (const entry of Object.values(collection)) {
    const qty = copiesOf(entry);
    if (qty > 0) out.push({ pinhuntId: entry.pinId, qty });
  }
  return out;
}

export function useCollectionValues(pins: readonly CollectionPin[]): { currency: string; valued: ValuedPin[] } {
  const ids = useMemo(() => pins.map(p => p.pinhuntId), [pins]);
  const { currency, valuesFor } = useTradeValues(ids, { asking: false });
  const idsKey = useMemo(() => [...new Set(ids)].sort().join('\n'), [ids]);
  const [personal, setPersonal] = useState<Map<string, Amount>>(new Map());

  useEffect(() => {
    const service = getCommunityPriceService();
    const list = idsKey ? idsKey.split('\n') : [];
    if (!service || list.length === 0) { setPersonal(new Map()); return; }
    let alive = true;
    service.getMyPinPrices(list)
      .then(prices => {
        if (!alive) return;
        // Only the home currency: never converted, never mixed.
        setPersonal(new Map(prices.filter(p => p.currency === currency).map(p => [p.pinId, { value: p.amount, currency: p.currency }])));
      })
      .catch(() => { if (alive) setPersonal(new Map()); });
    return () => { alive = false; };
  }, [idsKey, currency]);

  const valued = useMemo(
    () => pins.map(p => ({ pinhuntId: p.pinhuntId, qty: p.qty, ...valuesFor(p.pinhuntId), personal: personal.get(p.pinhuntId) ?? null })),
    [pins, valuesFor, personal],
  );
  return { currency, valued };
}
