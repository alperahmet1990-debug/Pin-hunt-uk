import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import type { CommunityPrice } from '@workspace/pin-repository';
import { ValueDisplay } from '../components/ui/ValueDisplay';
import { SoldPriceCard } from '../components/SoldPriceCard';
import { refreshPinMarketValue } from '../components/MarketValueSection';
import { resetCommunityPriceCacheForTests } from '../hooks/useCommunityPrice';
import { resetPriceCurrencyForTests } from '../hooks/usePriceCurrency';
import type { SoldPrices } from '../hooks/useSoldPrices';

// PRICE-02 (#706): one "Check price" button for live eBay listings and sold
// prices, hidden while both are switched off. Also the US empty state.
// fetch is mocked; nothing reaches a network.

let mockSession: { access_token: string } | null = { access_token: 'token' };
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: mockSession }) }));
let mockCommunity: CommunityPrice | null = null;
jest.mock('@/lib/communityPriceService', () => ({
  getCommunityPriceService: () => ({ getCommunityPrice: async () => mockCommunity }),
}));

type Reply = { status: number; body?: unknown };
const EMPTY = { estimates: [], comparables: [], ebayConfigured: true };
const ESTIMATE = {
  marketplace: 'EBAY_GB', currency: 'GBP', estimatedLow: 9, estimatedMid: 12, estimatedHigh: 15,
  comparableCount: 8, confidence: 'high', calculatedAt: new Date().toISOString(), expiresAt: '', stale: false,
};
const REFRESHED = {
  estimates: [ESTIMATE],
  comparables: [{ ebayItemId: '1', marketplace: 'EBAY_GB', title: 'Pin', itemUrl: null, imageUrl: null, itemPrice: 12, deliveryPrice: 0, totalPrice: 12, currency: 'GBP', condition: null }],
  ebayConfigured: true,
  cached: false,
};

let routes: { get: Reply; refresh: Reply };
let fetchMock: jest.Mock;
const reply = (r: Reply) =>
  Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body ?? {} });

const soldOff: SoldPrices = { status: 'off' };
const soldOpen = (over: Partial<Extract<SoldPrices, { status: 'ready' }>> = {}) => ({
  status: 'ready' as const,
  valuations: [],
  request: { state: 'none' as const, checkedAt: null, nextRequestAt: null, requestsOpen: true, markets: ['UK' as const] },
  error: null,
  timedOut: false,
  requestPrice: jest.fn(),
  ...over,
});

beforeEach(async () => {
  mockSession = { access_token: 'token' };
  mockCommunity = null;
  resetCommunityPriceCacheForTests();
  routes = { get: { status: 200, body: { ...EMPTY, refreshEnabled: false } }, refresh: { status: 200, body: REFRESHED } };
  fetchMock = jest.fn((url: string, init?: { method?: string }) => {
    if (url.endsWith('/market-value/refresh') && init?.method === 'POST') return reply(routes.refresh);
    if (url.endsWith('/market-value')) return reply(routes.get);
    return reply({ status: 404 });
  });
  (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
  await act(async () => resetPriceCurrencyForTests());
});

const refreshPosts = () => fetchMock.mock.calls.filter(([url, init]) => init?.method === 'POST' && String(url).endsWith('/refresh'));
const liveOn = () => { routes.get = { status: 200, body: { ...EMPTY, refreshEnabled: true } }; };
const card = () => screen.findByTestId('two-price-card');

describe('refreshPinMarketValue', () => {
  it.each([
    [{ status: 200, body: REFRESHED }, { ok: true, cached: false }],
    [{ status: 200, body: { ...REFRESHED, cached: true } }, { ok: true, cached: true }],
    [{ status: 404, body: { error: 'Not found' } }, { ok: false, error: 'unavailable' }],
    [{ status: 429, body: { error: 'daily_limit' } }, { ok: false, error: 'daily_limit' }],
    [{ status: 429, body: { error: 'This pin was just checked' } }, { ok: false, error: 'just_checked' }],
    [{ status: 503, body: { error: 'eBay is not configured' } }, { ok: false, error: 'unavailable' }],
  ])('%j -> %j', async (r, expected) => {
    routes.refresh = r;
    expect(await refreshPinMarketValue('p1', 'token')).toEqual(expected);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/pins\/p1\/market-value\/refresh$/);
    expect(init.headers.Authorization).toBe('Bearer token');
  });

  it('a network error is "unavailable"', async () => {
    fetchMock.mockImplementationOnce(() => Promise.reject(new Error('offline')));
    expect(await refreshPinMarketValue('p1', 'token')).toEqual({ ok: false, error: 'unavailable' });
  });
});

describe('Check price button', () => {
  it('both off (production today): no button', async () => {
    await render(<ValueDisplay pinId="p1" sold={soldOff} />);
    await card();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId('check-price')).toBeNull();
  });

  it('signed out: no button even with live refresh on', async () => {
    mockSession = null;
    liveOn();
    await render(<ValueDisplay pinId="p1" sold={soldOff} />);
    await card();
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId('check-price')).toBeNull();
  });

  it('live only: refreshes live prices and the asking price appears', async () => {
    liveOn();
    await render(<ValueDisplay pinId="p1" sold={soldOff} />);
    const button = await screen.findByRole('button', { name: 'Check price' });
    expect(screen.getByText('Checks live eBay UK listings.')).toBeTruthy();
    await act(async () => { fireEvent.press(button); });
    expect(refreshPosts()).toHaveLength(1);
    expect(await screen.findByTestId('market-price-tile')).toBeTruthy();
    expect(await screen.findByText('Updated with live eBay listings just now.')).toBeTruthy();
  });

  it('sold only: starts the sold request, no live call', async () => {
    const sold = soldOpen();
    await render(<ValueDisplay pinId="p1" sold={sold} />);
    const button = await screen.findByRole('button', { name: 'Check price' });
    expect(screen.getByText('Checks recent eBay sales.')).toBeTruthy();
    await act(async () => { fireEvent.press(button); });
    expect(sold.requestPrice).toHaveBeenCalledTimes(1);
    expect(refreshPosts()).toHaveLength(0);
  });

  it('both on: one tap starts both', async () => {
    liveOn();
    const sold = soldOpen();
    await render(<ValueDisplay pinId="p1" sold={sold} />);
    await screen.findByText('Checks live eBay listings and recent eBay sales.');
    await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Check price' })); });
    expect(sold.requestPrice).toHaveBeenCalledTimes(1);
    expect(refreshPosts()).toHaveLength(1);
  });

  it('a market that already has a sold price does not ask again', async () => {
    liveOn();
    const sold = soldOpen({ valuations: [{ market: 'UK', currency: 'GBP', low: 1, fair: 2, high: 3, soldCount: 4, calculatedAt: '' }] });
    await render(<ValueDisplay pinId="p1" sold={sold} />);
    await act(async () => { fireEvent.press(await screen.findByRole('button', { name: 'Check price' })); });
    expect(sold.requestPrice).not.toHaveBeenCalled();
    expect(refreshPosts()).toHaveLength(1);
  });

  it('while a sold request runs: "Checking prices…" and the button is disabled', async () => {
    const sold = soldOpen({ request: { state: 'pending', checkedAt: null, nextRequestAt: null, requestsOpen: true, markets: ['UK'] } });
    await render(<ValueDisplay pinId="p1" sold={sold} />);
    const button = await screen.findByRole('button', { name: 'Checking prices' });
    expect(screen.getByText('Checking prices…')).toBeTruthy();
    await act(async () => { fireEvent.press(button); });
    expect(sold.requestPrice).not.toHaveBeenCalled();
  });

  it('429 daily_limit: shows the daily-limit message', async () => {
    liveOn();
    routes.refresh = { status: 429, body: { error: 'daily_limit' } };
    await render(<ValueDisplay pinId="p1" sold={soldOff} />);
    await act(async () => { fireEvent.press(await screen.findByRole('button', { name: 'Check price' })); });
    expect(await screen.findByText('You’ve used today’s price checks. Try again tomorrow.')).toBeTruthy();
  });

  it('cached answer: says the listings were already checked', async () => {
    liveOn();
    routes.refresh = { status: 200, body: { ...REFRESHED, cached: true } };
    await render(<ValueDisplay pinId="p1" sold={soldOff} />);
    await act(async () => { fireEvent.press(await screen.findByRole('button', { name: 'Check price' })); });
    expect(await screen.findByText('Live eBay listings were already checked in the last day.')).toBeTruthy();
  });

  it('keeps sold and asking prices apart: the refresh never touches the sold request', async () => {
    liveOn();
    const sold = soldOpen({ request: { state: 'no_sales', checkedAt: null, nextRequestAt: null, requestsOpen: true, markets: ['UK'] } });
    await render(<ValueDisplay pinId="p1" sold={sold} />);
    await act(async () => { fireEvent.press(await screen.findByRole('button', { name: 'Check price' })); });
    expect(sold.requestPrice).not.toHaveBeenCalled();
  });
});

describe('Add your price wording', () => {
  it('owners see plain "Add your price", also beside a community price', async () => {
    mockCommunity = { pinId: 'p1', currency: 'GBP', collectorCount: 2, median: 10, low: 9, high: 11, entries: [9, 11], step: 'early' };
    await render(<ValueDisplay pinId="p1" sold={soldOff} canPrice onAddPrice={() => {}} />);
    await card();
    expect(await screen.findByRole('button', { name: 'Add your price' })).toBeTruthy();
    expect(screen.queryByText(/Own this pin\?/)).toBeNull();
  });
});

describe('US view', () => {
  it('no US prices at all: one plain explanation instead of two empty boxes', async () => {
    await render(<ValueDisplay pinId="p1" sold={soldOff} canPrice onAddPrice={() => {}} />);
    await card();
    await act(async () => { fireEvent.press(screen.getByRole('radio', { name: 'US prices, dollars' })); });
    const box = await screen.findByTestId('us-prices-empty');
    expect(within(box).getByText('No US prices for this pin yet')).toBeTruthy();
    expect(within(box).getByText(/doesn’t track eBay US asking prices yet/)).toBeTruthy();
    expect(screen.queryByTestId('market-price-empty')).toBeNull();
    expect(screen.queryByText('US asking prices are coming.')).toBeNull();
    expect(screen.getByText('Add your price')).toBeTruthy();
  });

  it('UK view is unchanged', async () => {
    await render(<ValueDisplay pinId="p1" sold={soldOff} />);
    await card();
    expect(screen.queryByTestId('us-prices-empty')).toBeNull();
    expect(await screen.findByTestId('market-price-empty')).toBeTruthy();
  });
});

describe('SoldPriceCard with the page-level button', () => {
  it('hideRequestButton: no "Get a price", and points to Check price', async () => {
    await render(<SoldPriceCard pinId="p1" sold={soldOpen()} hideRequestButton />);
    expect(screen.getByTestId('sold-price-empty')).toBeTruthy();
    expect(screen.queryByText('Get a price')).toBeNull();
    expect(screen.getByText(/Tap Check price below\./)).toBeTruthy();
  });

  it('without it: "Get a price" as before', async () => {
    await render(<SoldPriceCard pinId="p1" sold={soldOpen()} />);
    expect(screen.getByText('Get a price')).toBeTruthy();
  });
});
