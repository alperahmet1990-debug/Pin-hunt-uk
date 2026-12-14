import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import type { CommunityPrice, PriceCurrency } from '@workspace/pin-repository';
import { askingLine, PriceCard } from '../components/PriceCard';
import { resetCommunityPriceCacheForTests } from '../hooks/useCommunityPrice';
import { resetPriceCurrencyForTests } from '../hooks/usePriceCurrency';
import { setFormatMarket } from '../utils/format';

// #913 (LW-P02): sold by country, then asking range, then community.

let mockSold: unknown = { status: 'off' };
jest.mock('@/hooks/useSoldPrices', () => ({ useSoldPrices: () => mockSold }));
let mockCommunity: Partial<Record<PriceCurrency, CommunityPrice | null>> = {};
jest.mock('@/lib/communityPriceService', () => ({
  getCommunityPriceService: () => ({ getCommunityPrice: async (_: string, c: PriceCurrency) => mockCommunity[c] ?? null }),
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'tok' } }) }));

let mockAsking: { status: number; body: unknown } = { status: 200, body: { asking: [] } };
let mockMarket: unknown = { estimates: [], comparables: [], ebayConfigured: true };

const soldValue = (market: 'UK' | 'US', fair: number) => ({
  market, currency: market === 'UK' ? 'GBP' : 'USD', low: fair - 5, fair, high: fair + 6, soldCount: 7, calculatedAt: '',
});
const soldReady = (valuations: unknown[], state = 'priced') => ({
  status: 'ready', valuations,
  request: { state, checkedAt: null, nextRequestAt: null, requestsOpen: true, markets: ['UK', 'US'] },
  error: null, timedOut: false, requestPrice: jest.fn(),
});
const asking = (market: 'UK' | 'US', low: number, high: number, count: number) => ({
  kind: 'asking', market, currency: market === 'UK' ? 'GBP' : 'USD', sourceId: 'x', low, median: (low + high) / 2, high, count, latestSeenDate: '2026-12-05',
});
const community = (currency: PriceCurrency, median: number, n: number): CommunityPrice => ({
  pinId: 'p1', currency, collectorCount: n, median, low: median, high: median, step: n >= 3 ? 'confident' : 'early',
});

beforeEach(() => {
  setFormatMarket('UK');
  resetCommunityPriceCacheForTests();
  resetPriceCurrencyForTests();
  mockSold = { status: 'off' };
  mockCommunity = {};
  mockAsking = { status: 200, body: { asking: [] } };
  mockMarket = { estimates: [], comparables: [], ebayConfigured: true };
  globalThis.fetch = jest.fn((url: string) => {
    const r = String(url).includes('/asking-prices') ? mockAsking : { status: 200, body: mockMarket };
    return Promise.resolve({ ok: r.status < 300, status: r.status, json: () => Promise.resolve(r.body) });
  }) as unknown as typeof fetch;
});

/** testIDs of the price rows, top to bottom. */
const rowOrder = () => screen.getAllByTestId(/^price-(sold|asking|community)-/).map(n => n.props.testID);

describe('Price card v3 (#913)', () => {
  it('orders sold, then asking, then community; UK first for a UK collector', async () => {
    mockSold = soldReady([soldValue('US', 34), soldValue('UK', 25)]);
    mockAsking.body = { asking: [asking('US', 20, 40, 5), asking('UK', 8, 14, 9)] };
    mockCommunity = { GBP: community('GBP', 14, 11), USD: community('USD', 19, 4) };
    await render(<PriceCard pinId="p1" />);
    await screen.findByTestId('price-community-USD');
    expect(rowOrder()).toEqual([
      'price-sold-UK', 'price-sold-US', 'price-asking-UK', 'price-asking-US', 'price-community-GBP', 'price-community-USD',
    ]);
  });

  it('a US collector sees the US first in every group', async () => {
    setFormatMarket('US');
    mockSold = soldReady([soldValue('UK', 25), soldValue('US', 34)]);
    mockAsking.body = { asking: [asking('UK', 8, 14, 9), asking('US', 20, 40, 5)] };
    mockCommunity = { GBP: community('GBP', 14, 11), USD: community('USD', 19, 4) };
    await render(<PriceCard pinId="p1" />);
    await screen.findByTestId('price-community-GBP');
    expect(rowOrder()).toEqual([
      'price-sold-US', 'price-sold-UK', 'price-asking-US', 'price-asking-UK', 'price-community-USD', 'price-community-GBP',
    ]);
  });

  it('labels sold rows by country with the sale count', async () => {
    mockSold = soldReady([soldValue('UK', 25), soldValue('US', 34)]);
    await render(<PriceCard pinId="p1" />);
    const uk = await screen.findByTestId('price-sold-UK');
    expect(within(uk).getByText('Sold on eBay UK')).toBeTruthy();
    expect(within(uk).getByText('~£25')).toBeTruthy(); // rounded estimate (11 Dec policy)
    expect(within(uk).getByText('7 recent sales · £20–£31')).toBeTruthy();
    expect(within(screen.getByTestId('price-sold-US')).getByText('Sold on eBay US')).toBeTruthy();
  });

  it('shows the asking range with its listing count', async () => {
    mockAsking.body = { asking: [asking('UK', 8, 14, 9)] };
    await render(<PriceCard pinId="p1" />);
    const row = await screen.findByTestId('price-asking-UK');
    expect(row.props.accessibilityLabel).toBe('Asking on eBay UK: £8–£14 · 9 listings');
    expect(within(row).getByText('£8–£14')).toBeTruthy();
    expect(within(row).getByText('9 listings')).toBeTruthy();
  });

  it('never calls asking figures a value or sold', async () => {
    mockAsking.body = { asking: [asking('UK', 8, 14, 9), asking('US', 20, 40, 1)] };
    await render(<PriceCard pinId="p1" />);
    const group = await screen.findByTestId('price-asking');
    const text = [
      ...within(group).getAllByText(/./).map(n => String(n.props.children)),
      ...screen.getAllByTestId(/^price-asking-/).map(n => n.props.accessibilityLabel),
    ].join(' ');
    expect(text).not.toMatch(/value|sold/i);
    expect(askingLine({ market: 'US', currency: 'USD', low: 20, high: 20, count: 1 })).toBe('Asking on eBay US: $20 · 1 listing');
  });

  it('falls back to the v1 eBay UK asking estimate when the asking route is missing', async () => {
    mockAsking = { status: 404, body: { error: 'Not found' } };
    mockMarket = {
      ebayConfigured: true,
      estimates: [{ marketplace: 'EBAY_GB', currency: 'GBP', estimatedLow: 9, estimatedMid: 11, estimatedHigh: 13, comparableCount: 6, confidence: 'high', calculatedAt: '2026-12-05T00:00:00Z', expiresAt: '', stale: false }],
      comparables: Array.from({ length: 6 }, (_, i) => ({ ebayItemId: `e${i}`, marketplace: 'EBAY_GB', title: 't', itemUrl: null, imageUrl: null, itemPrice: 11, deliveryPrice: 0, totalPrice: 11, currency: 'GBP', condition: null })),
    };
    await render(<PriceCard pinId="p1" />);
    const row = await screen.findByTestId('price-asking-UK');
    expect(row.props.accessibilityLabel).toBe('Asking on eBay UK: £9–£13 · 6 listings');
  });

  it('once the asking route answers, too few UK listings means no UK asking row (no v1 fallback)', async () => {
    mockAsking.body = { asking: [asking('US', 20, 40, 5)] };
    mockMarket = {
      ebayConfigured: true,
      estimates: [{ marketplace: 'EBAY_GB', currency: 'GBP', estimatedLow: 9, estimatedMid: 11, estimatedHigh: 13, comparableCount: 6, confidence: 'high', calculatedAt: '2026-12-05T00:00:00Z', expiresAt: '', stale: false }],
      comparables: Array.from({ length: 6 }, (_, i) => ({ ebayItemId: `e${i}`, marketplace: 'EBAY_GB', title: 't', itemUrl: null, imageUrl: null, itemPrice: 11, deliveryPrice: 0, totalPrice: 11, currency: 'GBP', condition: null })),
    };
    await render(<PriceCard pinId="p1" />);
    await screen.findByTestId('price-asking-US');
    expect(screen.queryByTestId('price-asking-UK')).toBeNull();
  });

  it('server asking flag off (#1141): an empty answer shows no asking row, no error and no v1 fallback', async () => {
    // MARKET_ASKING_RANGE_ENABLED unset: /asking-prices answers 200 { asking: [] }
    // and the v1 read answers empty estimates with refreshEnabled false. Even
    // if an old v1 estimate came back, the answered route must not fall back to it.
    mockAsking = { status: 200, body: { pinId: 'p1', asking: [] } };
    mockMarket = {
      ebayConfigured: true, refreshEnabled: false,
      estimates: [{ marketplace: 'EBAY_GB', currency: 'GBP', estimatedLow: 9, estimatedMid: 11, estimatedHigh: 13, comparableCount: 6, confidence: 'high', calculatedAt: '2026-12-05T00:00:00Z', expiresAt: '', stale: false }],
      comparables: [],
    };
    await render(<PriceCard pinId="p1" />);
    expect(await screen.findByText('No prices for this pin yet.')).toBeTruthy();
    expect(screen.queryAllByTestId(/^price-asking-/)).toHaveLength(0);
    expect(screen.queryByText(/error|unavailable|went wrong/i)).toBeNull();
  });

  it('community only', async () => {
    mockCommunity = { GBP: community('GBP', 12, 1) };
    await render(<PriceCard pinId="p1" />);
    const row = await screen.findByTestId('price-community-GBP');
    expect(within(row).getByText('Community price')).toBeTruthy();
    expect(within(row).getByText('priced by 1 collector')).toBeTruthy();
    expect(screen.queryByTestId('price-sold')).toBeNull();
    expect(screen.queryByTestId('price-asking')).toBeNull();
  });

  it('nothing: one quiet line, no call to action', async () => {
    await render(<PriceCard pinId="p1" />);
    expect(await screen.findByText('No prices for this pin yet.')).toBeTruthy();
    expect(screen.queryByText(/hasn’t been priced/)).toBeNull();
    expect(screen.queryByTestId('add-your-price')).toBeNull();
  });

  it('nothing but a catalogue estimate: the estimate is the one quiet line', async () => {
    await render(<PriceCard pinId="p1" catalogueEstimateGBP={19} />);
    const line = await screen.findByTestId('price-card-empty');
    expect(line.props.children).toBe('PinHunt catalogue estimate: £19');
    expect(screen.queryByText('No prices for this pin yet.')).toBeNull();
    expect(screen.getAllByText(/catalogue estimate/)).toHaveLength(1);
  });

  it('no community figure: says when one appears (126)', async () => {
    mockSold = soldReady([soldValue('UK', 25)]);
    await render(<PriceCard pinId="p1" />);
    expect(await screen.findByText('A community price shows once 3 other collectors have priced this pin.')).toBeTruthy();
  });

  it('a community figure: no threshold line', async () => {
    mockCommunity = { GBP: community('GBP', 12, 3) };
    await render(<PriceCard pinId="p1" />);
    await screen.findByTestId('price-community-GBP');
    expect(screen.queryByTestId('community-threshold-note')).toBeNull();
  });

  it('community prices in both currencies say which is which', async () => {
    mockCommunity = { GBP: community('GBP', 14, 11), USD: community('USD', 19, 4) };
    await render(<PriceCard pinId="p1" />);
    expect(within(await screen.findByTestId('price-community-USD')).getByText('Community price (USD)')).toBeTruthy();
    expect(within(screen.getByTestId('price-community-GBP')).getByText('Community price (GBP)')).toBeTruthy();
  });

  it('"Add your price" is a small link under the card, only when the collector can price', async () => {
    const onAdd = jest.fn();
    const { rerender } = await render(<PriceCard pinId="p1" canPrice onAddPrice={onAdd} />);
    const link = await screen.findByTestId('add-your-price');
    expect(within(screen.getByTestId('price-card')).queryByTestId('add-your-price')).toBeNull();
    await fireEvent.press(link);
    expect(onAdd).toHaveBeenCalled();
    await rerender(<PriceCard pinId="p1" onAddPrice={onAdd} />);
    expect(screen.queryByTestId('add-your-price')).toBeNull();
  });

  it('shows a checking line while a sold-price request runs', async () => {
    mockSold = soldReady([], 'pending');
    await render(<PriceCard pinId="p1" />);
    expect(await screen.findByText('Checking recent eBay sales…')).toBeTruthy();
    expect(screen.queryByTestId('price-card-empty')).toBeNull();
  });
});

describe('Price card: valuation kinds kept apart (11 Dec 2026)', () => {
  const estimate = (over: Record<string, unknown> = {}) => ({
    kind: 'asking_estimate', market: 'UK', currency: 'GBP', basis: 'asking_estimate',
    estimate: 21.25, estimateDisplay: '~£20', indicative: null, nSupporting: 5, count: 5,
    offerDiscount: 0.15, discountPolicy: 'all',
    evidenceSources: [
      { sourceId: 'ebay_uk', marketplace: 'ebay', market: 'UK', evidenceType: 'asking', count: 3, newestObservedAt: '2026-12-10', label: 'Listed on eBay UK' },
      { sourceId: 'sg_vinted_uk', marketplace: 'vinted', market: 'UK', evidenceType: 'asking', count: 2, newestObservedAt: '2026-12-09', label: 'Listed on Vinted UK' },
    ],
    evidenceRefreshedAt: '2026-12-10T08:00:00Z',
    ...over,
  });

  it('new server: offer-adjusted asking estimate with source labels, count, discount note and confidence', async () => {
    mockAsking.body = { asking: [], estimates: [estimate()] };
    await render(<PriceCard pinId="p1" />);
    const row = await screen.findByTestId('price-asking-UK');
    expect(within(row).getByText('Listed on eBay UK · Listed on Vinted UK')).toBeTruthy();
    expect(within(row).getByText('~£20')).toBeTruthy();
    expect(within(row).getByText('5 listings · −15% offer-adjusted')).toBeTruthy();
    expect(within(row).getByText('Estimate from listings')).toBeTruthy();
    expect(within(screen.getByTestId('price-asking')).getByText('Current listings')).toBeTruthy();
  });

  it('new server: a single listing shows its exact asking price and no figure', async () => {
    mockAsking.body = { asking: [], estimates: [estimate({ basis: 'asking_indicative', estimate: null, indicative: 12.5, nSupporting: 1, offerDiscount: null, evidenceSources: [{ sourceId: 'ebay_uk', marketplace: 'ebay', market: 'UK', evidenceType: 'asking', count: 1, label: 'Listed on eBay UK' }] })] };
    await render(<PriceCard pinId="p1" />);
    const row = await screen.findByTestId('price-asking-UK');
    expect(within(row).getByText('1 listing at £12.50 (asking)')).toBeTruthy();
    expect(within(row).getByText('Indicative only')).toBeTruthy();
    expect(within(row).queryByText(/~/)).toBeNull();
  });

  it('new server: range labels per source when there is no estimate', async () => {
    mockAsking.body = { asking: [{ ...asking('UK', 8, 14, 9), sources: [{ sourceId: 'ebay_uk', marketplace: 'ebay', label: 'Listed on eBay UK', count: 9 }] }] };
    await render(<PriceCard pinId="p1" />);
    const row = await screen.findByTestId('price-asking-UK');
    expect(within(row).getByText('Listed on eBay UK')).toBeTruthy();
    expect(within(row).getByText('£8–£14')).toBeTruthy();
    expect(within(row).getByText('Asking range')).toBeTruthy();
  });

  it('a French estimate stays in euros, after the home markets', async () => {
    mockAsking.body = { asking: [asking('UK', 8, 14, 9)], estimates: [estimate({ market: 'FR', currency: 'EUR', estimate: 30, evidenceSources: [{ marketplace: 'vinted', market: 'FR', evidenceType: 'asking', count: 4, label: 'Listed on Vinted FR' }] })] };
    await render(<PriceCard pinId="p1" />);
    const fr = await screen.findByTestId('price-asking-FR');
    expect(within(fr).getByText('~€30')).toBeTruthy();
    expect(rowOrder()).toEqual(['price-asking-UK', 'price-asking-FR']);
  });

  it('old server shapes (no new fields) still read: sold band from confidence, asking range as before', async () => {
    mockSold = soldReady([{ ...soldValue('UK', 147), confidence: 'high' }]);
    mockAsking.body = { asking: [asking('UK', 8, 14, 9)] };
    await render(<PriceCard pinId="p1" />);
    const sold = await screen.findByTestId('price-sold-UK');
    expect(within(sold).getByText('~£150')).toBeTruthy();
    expect(within(sold).getByText('High confidence')).toBeTruthy();
    expect(within(sold).getByText('Sold on eBay UK')).toBeTruthy();
    expect(within(screen.getByTestId('price-asking-UK')).getByText('Asking on eBay UK')).toBeTruthy();
  });

  it('sold and asking confidence never share wording', async () => {
    mockSold = soldReady([{ ...soldValue('UK', 25), confidence: 'medium' }]);
    mockAsking.body = { asking: [], estimates: [estimate()] };
    await render(<PriceCard pinId="p1" />);
    await screen.findByTestId('price-asking-UK');
    expect(screen.getByTestId('confidence-price-sold-UK').props.children).toBe('Medium confidence');
    expect(screen.getByTestId('confidence-price-asking-UK').props.children).toBe('Estimate from listings');
  });

  it('community shows its evidence step', async () => {
    mockCommunity = { GBP: community('GBP', 23, 4) };
    await render(<PriceCard pinId="p1" />);
    const row = await screen.findByTestId('price-community-GBP');
    expect(within(row).getByText('~£25')).toBeTruthy();
    expect(within(row).getByText('Confident')).toBeTruthy();
    expect(within(screen.getByTestId('price-community')).getByText("Members' prices")).toBeTruthy();
  });

  it('personal value: exact, only when passed in, never rounded', async () => {
    await render(<PriceCard pinId="p1" personal={{ amount: 23.5, currency: 'GBP', source: 'purchase' }} />);
    const row = await screen.findByTestId('price-personal-GBP');
    expect(within(row).getByText('You paid')).toBeTruthy();
    expect(within(row).getByText('£23.50')).toBeTruthy();
    expect(within(row).getByText('Your own figure')).toBeTruthy();
    expect(screen.queryByTestId('price-card-empty')).toBeNull();
  });

  it('no personal row without the prop', async () => {
    mockCommunity = { GBP: community('GBP', 12, 1) };
    await render(<PriceCard pinId="p1" />);
    await screen.findByTestId('price-community-GBP');
    expect(screen.queryByTestId('price-personal')).toBeNull();
  });

  it('asking-based v2 values from market-valuations show in the asking group, never as sold', async () => {
    mockSold = { ...soldReady([soldValue('UK', 25)]), askingValuations: [
      { market: 'US', currency: 'USD', basis: 'listings_offer_adjusted', estimate: 33, indicative: null, nSupporting: 3, offerDiscount: 0.15, sources: [{ label: 'Listed on eBay US', count: 3 }], evidenceRefreshedAt: null },
    ] };
    await render(<PriceCard pinId="p1" />);
    const row = await screen.findByTestId('price-asking-US');
    expect(within(row).getByText('~$35')).toBeTruthy();
    expect(within(row).getByText('Listed on eBay US')).toBeTruthy();
    expect(screen.queryByTestId('price-sold-US')).toBeNull();
    expect(screen.getByTestId('price-sold-UK')).toBeTruthy();
  });

  it('the asking route wins over a v2 asking value for the same market', async () => {
    mockSold = { ...soldReady([]), askingValuations: [
      { market: 'UK', currency: 'GBP', basis: 'listings_offer_adjusted', estimate: 50, indicative: null, nSupporting: 3, offerDiscount: 0.15, sources: [], evidenceRefreshedAt: null },
    ] };
    mockAsking.body = { asking: [], estimates: [estimate()] };
    await render(<PriceCard pinId="p1" />);
    const row = await screen.findByTestId('price-asking-UK');
    expect(within(row).getByText('~£20')).toBeTruthy();
    expect(screen.getAllByTestId(/^price-asking-UK$/)).toHaveLength(1);
  });
});
