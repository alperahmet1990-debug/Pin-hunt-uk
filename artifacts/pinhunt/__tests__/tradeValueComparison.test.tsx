import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react-native';
import type { CommunityPrice, PriceCurrency } from '@workspace/pin-repository';
import { TradeValueComparison, tradeSides } from '../components/TradeValueComparison';
import { resetTradeValuesForTests } from '../hooks/useTradeValues';
import { resetTileSoldValuesForTests } from '../hooks/useTileSoldValues';
import { resetPriceCurrencyForTests } from '../hooks/usePriceCurrency';
import { setFormatMarket } from '../utils/format';

jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'tok', user: { id: 'u1' } } }) }));
let mockCommunity: CommunityPrice[] = [];
jest.mock('@/lib/communityPriceService', () => ({
  getCommunityPriceService: () => ({ getCommunityPrices: async (_ids: string[], c: PriceCurrency) => mockCommunity.filter(p => p.currency === c) }),
}));

let soldValues: Record<string, unknown> = {};
let askingFor: Record<string, unknown> = {};

beforeEach(() => {
  setFormatMarket('UK');
  resetTradeValuesForTests();
  resetTileSoldValuesForTests();
  resetPriceCurrencyForTests();
  soldValues = {};
  askingFor = {};
  mockCommunity = [];
  globalThis.fetch = jest.fn((url: string) => {
    const u = String(url);
    if (u.includes('/sold-values')) return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ values: soldValues }) });
    const id = decodeURIComponent(u.split('/pins/')[1].split('/')[0]);
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(askingFor[id] ?? { asking: [] }) });
  }) as unknown as typeof fetch;
});

const est = (estimate: number) => ({ asking: [], estimates: [{ market: 'UK', currency: 'GBP', basis: 'asking_estimate', estimate, nSupporting: 4, offerDiscount: 0.15 }] });
const community = (pinId: string, median: number): CommunityPrice => ({ pinId, currency: 'GBP', collectorCount: 3, median, low: median, high: median, step: 'confident' });

describe('Trade value comparison', () => {
  it('totals each side by kind with coverage, and says roughly balanced when both sides are fully valued', async () => {
    soldValues = { a: { currency: 'GBP', fair: 20, soldCount: 5 }, b: { currency: 'GBP', fair: 11, soldCount: 3 }, c: { currency: 'GBP', fair: 12, soldCount: 2 } };
    await render(<TradeValueComparison give={[{ pinhuntId: 'a' }]} get={[{ pinhuntId: 'b' }, { pinhuntId: 'c' }]} />);
    await waitFor(() => expect(screen.getByTestId('trade-values-verdict').props.children).toBe('Roughly balanced on sold prices'));
    const sold = screen.getByTestId('trade-values-sold');
    expect(within(sold).getByText('~£20')).toBeTruthy();
    expect(within(sold).getByText('~£25')).toBeTruthy();
    expect(within(sold).getByText('1 of 1 pin valued')).toBeTruthy();
    expect(within(sold).getByText('2 of 2 pins valued')).toBeTruthy();
  });

  it('partial coverage: not enough values to compare', async () => {
    soldValues = { a: { currency: 'GBP', fair: 20, soldCount: 5 } };
    await render(<TradeValueComparison give={[{ pinhuntId: 'a' }]} get={[{ pinhuntId: 'b' }]} />);
    await waitFor(() => expect(screen.getByTestId('trade-values-sold')).toBeTruthy());
    expect(screen.getByTestId('trade-values-verdict').props.children).toBe('Not enough values to compare');
    expect(within(screen.getByTestId('trade-values-sold')).getByText('0 of 1 pin valued')).toBeTruthy();
  });

  it('uses the offer-adjusted asking estimate (newer servers) and community, and says which side is higher', async () => {
    askingFor = { a: est(40), b: est(15) };
    mockCommunity = [community('a', 30)];
    await render(<TradeValueComparison give={[{ pinhuntId: 'a' }]} get={[{ pinhuntId: 'b' }]} />);
    await waitFor(() => expect(screen.getByTestId('trade-values-verdict').props.children).toBe('Your side is higher on asking estimates'));
    expect(within(screen.getByTestId('trade-values-asking')).getByText('~£40')).toBeTruthy();
    expect(within(screen.getByTestId('trade-values-community')).getByText('~£30')).toBeTruthy();
  });

  it('old asking answers (range only) and single listings are never summed', async () => {
    askingFor = {
      a: { asking: [{ kind: 'asking', market: 'UK', currency: 'GBP', low: 8, median: 11, high: 14, count: 9 }] },
      b: { asking: [], estimates: [{ market: 'UK', basis: 'asking_indicative', indicative: 12.5, nSupporting: 1 }] },
    };
    await render(<TradeValueComparison give={[{ pinhuntId: 'a' }]} get={[{ pinhuntId: 'b' }]} />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(3));
    expect(screen.queryByTestId('trade-values-asking')).toBeNull();
    expect(screen.getByTestId('trade-values-verdict').props.children).toBe('Not enough values to compare');
  });

  it('quantities multiply, and nothing is converted from another currency', () => {
    const values = (id: string) => (id === 'a' ? { sold: { value: 10, currency: 'GBP' } } : { sold: { value: 20, currency: 'USD' } });
    const s = tradeSides([{ pinhuntId: 'a', qty: 2 }], [{ pinhuntId: 'b' }], values, 'GBP');
    expect(s.give.totals[0]).toMatchObject({ total: 20, copiesValued: 2 });
    expect(s.verdict.comparable).toBe(false);
  });

  it('never mentions payment', async () => {
    soldValues = { a: { currency: 'GBP', fair: 90, soldCount: 5 }, b: { currency: 'GBP', fair: 10, soldCount: 3 } };
    await render(<TradeValueComparison give={[{ pinhuntId: 'a' }]} get={[{ pinhuntId: 'b' }]} />);
    await waitFor(() => expect(screen.getByTestId('trade-values-verdict').props.children).toBe('Your side is higher on sold prices'));
    const text = screen.getAllByText(/./).map(n => String(n.props.children)).join(' ');
    expect(text).not.toMatch(/pay|cash|escrow|top up|add money/i);
  });
});
