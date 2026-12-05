import { useSyncExternalStore } from 'react';
import { formatMarket, subscribeFormatMarket, type HomeMarket } from '@/utils/format';

const subscribe = (listener: () => void) => subscribeFormatMarket(() => listener());

/**
 * The collector's home market, for formatting dates and numbers in render.
 *
 * Pass it on: `formatDate(iso, 'medium', { market })`. React Compiler caches
 * each formatted value until its inputs change, so a date formatted without
 * the market keeps the old format after the home market changes. With the
 * market as an input it updates at once, without remounting the screen.
 * `__tests__/compilerSafety.test.js` checks every call passes one.
 */
export function useFormatMarket(): HomeMarket {
  return useSyncExternalStore(subscribe, formatMarket, formatMarket);
}
