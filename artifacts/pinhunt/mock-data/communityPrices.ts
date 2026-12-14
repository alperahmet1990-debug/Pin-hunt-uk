/**
 * Demo-mode community prices (#511). Mock data only: used by the screenshot
 * harness, never by a build that talks to Supabase.
 *
 * Other collectors' prices are seeded per demo pin so every state can be
 * shown; the demo collector's own prices live in memory. The totals follow
 * the same rules as get_community_prices (065, 126): nothing below 3
 * collectors, the median only below 5, a 10th–90th percentile range from 5,
 * outliers trimmed from 5, whole pounds or dollars, never individual
 * amounts, and never the viewer's own price.
 */
import {
  COMMUNITY_PRICE_MIN_COLLECTORS,
  normalisePriceAmount,
  type CommunityPrice,
  type MyPinPrice,
  type PriceCurrency,
} from '@workspace/pin-repository';
import type { CommunityPriceService } from '@/lib/communityPriceService';
import { demoMyPricesOn } from '@/lib/demoMode';

const CONFIDENT_MIN = COMMUNITY_PRICE_MIN_COLLECTORS;

/** Other collectors' prices, by pin and currency. */
const SEED: Record<string, Partial<Record<PriceCurrency, number[]>>> = {
  // Confident in both currencies.
  'dp-001': { GBP: [12, 13, 14, 14, 15, 16, 12, 18, 14, 13, 15], USD: [16, 18, 19, 20] },
  // Below the threshold (two collectors, one collector): nothing shown.
  'dp-002': { GBP: [12, 15] },
  'dp-003': { GBP: [9] },
  // dp-004: nobody yet.
  // Confident, far above the market.
  'dp-005': { GBP: [25, 28, 30, 30, 32, 35, 26, 29, 31] },
  'dp-010': { GBP: [6, 7, 8] },
};

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(sorted: number[], p: number): number {
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
}

const whole = (n: number) => Math.round(n);

export function summarise(pinId: string, currency: PriceCurrency, amounts: number[]): CommunityPrice | null {
  let kept = [...amounts].sort((a, b) => a - b);
  if (kept.length >= 5) {
    const m = median(kept);
    kept = kept.filter(a => a <= m * 3 && a >= m / 3);
  }
  const n = kept.length;
  if (n < CONFIDENT_MIN) return null;
  const m = whole(median(kept));
  return {
    pinId,
    currency,
    collectorCount: n,
    median: m,
    low: n >= 5 ? whole(percentile(kept, 0.1)) : m,
    high: n >= 5 ? whole(percentile(kept, 0.9)) : m,
    step: 'confident',
  };
}

export function createDemoCommunityPrices(): CommunityPriceService {
  const mine = new Map<string, MyPinPrice>();
  let include = true;
  const key = (pinId: string, currency: PriceCurrency) => `${pinId}|${currency}`;
  // `?demo_my_prices=1` (screenshots only): a few of the demo collector's own prices.
  if (demoMyPricesOn()) {
    for (const [pinId, amount] of [['dp-001', 14.5], ['dp-002', 16], ['dp-005', 32]] as const) {
      mine.set(key(pinId, 'GBP'), { pinId, currency: 'GBP', amount, updatedAt: '2026-12-01T10:00:00.000Z' });
    }
  }

  // Other collectors only: the viewer's own price never counts toward what
  // they see (126).
  const amountsFor = (pinId: string, currency: PriceCurrency) => SEED[pinId]?.[currency] ?? [];

  return {
    async setMyPinPrice(pinId, currency, amount) {
      mine.set(key(pinId, currency), {
        pinId, currency, amount: normalisePriceAmount(amount), updatedAt: new Date().toISOString(),
      });
    },
    async clearMyPinPrice(pinId, currency) {
      mine.delete(key(pinId, currency));
    },
    async getMyPinPrices(pinIds) {
      const wanted = new Set(pinIds);
      return [...mine.values()].filter(p => wanted.has(p.pinId));
    },
    async getCommunityPrice(pinId, currency) {
      return summarise(pinId, currency, amountsFor(pinId, currency));
    },
    async getCommunityPrices(pinIds, currency) {
      return [...new Set(pinIds)]
        .map(id => summarise(id, currency, amountsFor(id, currency)))
        .filter((p): p is CommunityPrice => p !== null);
    },
    async getMyCommunityPriceSetting() {
      return include;
    },
    async setMyCommunityPriceSetting(value) {
      include = value;
    },
  };
}
