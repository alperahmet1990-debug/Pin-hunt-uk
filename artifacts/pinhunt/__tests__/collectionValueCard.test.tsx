import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react-native';
import { CollectionValueCard } from '../components/CollectionValueCard';
import { collectionValuePins } from '../hooks/useCollectionValues';
import { resetTradeValuesForTests } from '../hooks/useTradeValues';
import { resetTileSoldValuesForTests } from '../hooks/useTileSoldValues';
import { resetPriceCurrencyForTests } from '../hooks/usePriceCurrency';
import { setFormatMarket } from '../utils/format';
import type { CollectionMap } from '../types/collection';

// Valuation UI wiring: My Collection's value totals, copies from the per-copy holding.
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'tok', user: { id: 'u1' } } }) }));
const mockGetMy = jest.fn();
jest.mock('@/lib/communityPriceService', () => ({
  getCommunityPriceService: () => ({
    getCommunityPrices: async () => [{ pinId: 'b', currency: 'GBP', collectorCount: 3, median: 23, low: 20, high: 25, step: 'confident' }],
    getMyPinPrices: (ids: string[]) => mockGetMy(ids),
  }),
}));

const entry = (pinId: string, h: { owned: number; forTrade?: number; iso?: boolean }) => ({
  pinId, status: h.owned > 0 ? (h.forTrade ? 'for_trade' : 'owned') : 'wanted', quantity: Math.max(1, h.owned),
  owned: h.owned, forTrade: h.forTrade ?? 0, iso: h.iso ?? false, notes: '', dateAdded: '',
}) as CollectionMap[string];

const collection: CollectionMap = {
  a: entry('a', { owned: 3 }),
  b: entry('b', { owned: 2, forTrade: 2 }),
  c: entry('c', { owned: 0, iso: true }),
  d: entry('d', { owned: 1 }),
};

beforeEach(() => {
  setFormatMarket('UK');
  resetTradeValuesForTests();
  resetTileSoldValuesForTests();
  resetPriceCurrencyForTests();
  mockGetMy.mockReset().mockResolvedValue([{ pinId: 'a', currency: 'GBP', amount: 12.5, updatedAt: '' }, { pinId: 'd', currency: 'USD', amount: 9, updatedAt: '' }]);
  globalThis.fetch = jest.fn((url: string) => {
    if (String(url).includes('/sold-values')) {
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ values: { a: { currency: 'GBP', fair: 10, soldCount: 4 } } }) });
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  }) as unknown as typeof fetch;
});

describe('collectionValuePins', () => {
  it('counts copies through the per-copy holding and leaves ISO-only pins out', () => {
    expect(collectionValuePins(collection)).toEqual([
      { pinhuntId: 'a', qty: 3 }, { pinhuntId: 'b', qty: 2 }, { pinhuntId: 'd', qty: 1 },
    ]);
  });

  it('older entries without per-copy fields fall back to their legacy quantity', () => {
    const legacy = { e: { pinId: 'e', status: 'owned', quantity: 4, notes: '', dateAdded: '' } } as CollectionMap;
    expect(collectionValuePins(legacy)).toEqual([{ pinhuntId: 'e', qty: 4 }]);
  });
});

describe('CollectionValueCard', () => {
  it('a pin with 3 copies counts 3 in the totals; coverage is per pin; batched only', async () => {
    await render(<CollectionValueCard pins={collectionValuePins(collection)} />);
    await waitFor(() => expect(screen.getByTestId('value-total-sold-GBP')).toBeTruthy());
    const sold = screen.getByTestId('value-total-sold-GBP');
    expect(within(sold).getByText('~£30')).toBeTruthy(); // £10 × 3 copies
    expect(within(sold).getByText('1 of 3 pins valued · 3 copies')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('value-total-community-GBP')).toBeTruthy());
    expect(within(screen.getByTestId('value-total-community-GBP')).getByText('~£45')).toBeTruthy(); // £23 × 2
    await waitFor(() => expect(screen.getByTestId('value-total-personal-GBP')).toBeTruthy());
    expect(within(screen.getByTestId('value-total-personal-GBP')).getByText('£37.50')).toBeTruthy(); // exact, £12.50 × 3
    // The dollar price is never converted or shown in a pound total.
    expect(screen.queryByTestId('value-total-personal-USD')).toBeNull();
    // One sold-values request and one my-prices call for the whole list; no asking reads.
    expect((globalThis.fetch as jest.Mock).mock.calls).toHaveLength(1);
    expect(mockGetMy).toHaveBeenCalledTimes(1);
  });

  it('nothing held: no card', async () => {
    await render(<CollectionValueCard pins={[]} />);
    expect(screen.queryByTestId('collection-value-summary')).toBeNull();
  });
});
