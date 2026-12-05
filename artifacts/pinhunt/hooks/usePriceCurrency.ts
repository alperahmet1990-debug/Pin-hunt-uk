/**
 * Which currency prices show in (#511, HM-04 #564).
 *
 * It starts on the collector's home market (UK -> £, US -> $; set from the
 * profile through utils/format.ts). Switching to the other currency on the
 * value card, "Your price" or "Price my trade pins" is a peek for this
 * session: it isn't saved, and it resets when the home market changes.
 * Pounds and dollars are never converted.
 */
import { useSyncExternalStore } from 'react';
import type { PriceCurrency } from '@workspace/pin-repository';
import { formatMarket, setFormatMarket, subscribeFormatMarket, type HomeMarket } from '@/utils/format';

export const currencyForMarket = (market: HomeMarket): PriceCurrency => (market === 'US' ? 'USD' : 'GBP');

let peek: PriceCurrency | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());

subscribeFormatMarket(() => {
  peek = null;
  notify();
});

/** Show prices in this currency for now (a peek; the home market is unchanged). */
export function setPriceCurrency(c: PriceCurrency) {
  peek = c === currencyForMarket(formatMarket()) ? null : c;
  notify();
}

/** For tests: back to the UK home market with no peek. */
export function resetPriceCurrencyForTests() {
  peek = null;
  setFormatMarket('UK');
  notify();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const homeSnapshot = (): PriceCurrency => currencyForMarket(formatMarket());
const shownSnapshot = (): PriceCurrency => peek ?? homeSnapshot();

/**
 * [currency shown, change it (peek), the home market's currency]
 *
 * Read through useSyncExternalStore, not a render-time read of `peek`: the
 * app builds with React Compiler (app.json), which memoises a hook whose
 * tracked values don't change, so a plain read kept showing the old currency
 * and the UK £ / US $ switch did nothing on device.
 */
export function usePriceCurrency(): [PriceCurrency, (c: PriceCurrency) => void, PriceCurrency] {
  const shown = useSyncExternalStore(subscribe, shownSnapshot, shownSnapshot);
  const home = useSyncExternalStore(subscribe, homeSnapshot, homeSnapshot);
  return [shown, setPriceCurrency, home];
}
