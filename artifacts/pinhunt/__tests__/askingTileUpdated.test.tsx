import React from 'react';
import { render, screen, within } from '@testing-library/react-native';
import { ValueDisplay } from '../components/ui/ValueDisplay';
import { formatUpdated } from '../components/MarketValueSection';
import { resetCommunityPriceCacheForTests } from '../hooks/useCommunityPrice';
import { resetPriceCurrencyForTests } from '../hooks/usePriceCurrency';

// UXR-38 (#704): the asking-price tile says how recent its figure is.

jest.mock('@/hooks/useSoldPrices', () => ({ useSoldPrices: () => ({ status: 'off' }) }));
jest.mock('@/lib/communityPriceService', () => ({
  getCommunityPriceService: () => ({ getCommunityPrice: async () => null }),
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: null }) }));

const NOW = new Date('2026-11-29T12:00:00Z');
const estimate = (calculatedAt: string) => ({
  estimates: [{
    marketplace: 'EBAY_GB', currency: 'GBP', estimatedLow: 10, estimatedMid: 14, estimatedHigh: 20,
    comparableCount: 6, confidence: 'high', calculatedAt, expiresAt: '2027-01-01T00:00:00Z', stale: false,
  }],
  comparables: [{ ebayItemId: '1', marketplace: 'EBAY_GB', title: 'Pin', itemUrl: null, imageUrl: null, itemPrice: 12, deliveryPrice: null, totalPrice: 12, currency: 'GBP', condition: null }],
  ebayConfigured: true,
});

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  resetCommunityPriceCacheForTests();
  resetPriceCurrencyForTests();
});
afterEach(() => jest.useRealTimers());

function mockFetch(body: unknown) {
  globalThis.fetch = jest.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve(body) })) as unknown as typeof fetch;
}

describe('formatUpdated', () => {
  it('words the age', () => {
    expect(formatUpdated('2026-11-29T01:00:00Z', Date.now())).toBe('updated today');
    expect(formatUpdated('2026-11-28T01:00:00Z', Date.now())).toBe('updated yesterday');
    expect(formatUpdated('2026-11-24T12:00:00Z', Date.now())).toBe('updated 5 days ago');
  });
  it('is empty for missing or invalid dates', () => {
    expect(formatUpdated('', Date.now())).toBe('');
    expect(formatUpdated(null, Date.now())).toBe('');
    expect(formatUpdated('nope', Date.now())).toBe('');
  });
});

describe('Asking price tile (UXR-38)', () => {
  it('shows how recent the asking price is', async () => {
    mockFetch(estimate('2026-11-24T12:00:00Z'));
    await render(<ValueDisplay pinId="p1" />);
    const tile = await screen.findByTestId('market-price-tile');
    expect(within(tile).getByText(/6 eBay UK listings · updated 5 days ago/)).toBeTruthy();
  });

  it('leaves the date out when it is invalid', async () => {
    mockFetch(estimate('garbage'));
    await render(<ValueDisplay pinId="p1" />);
    const tile = await screen.findByTestId('market-price-tile');
    expect(within(tile).getByText(/6 eBay UK listings/)).toBeTruthy();
    expect(within(tile).queryByText(/updated/)).toBeNull();
  });
});
