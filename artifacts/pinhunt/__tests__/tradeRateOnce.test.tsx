/**
 * "Rate this Trade" is offered only until the collector has rated: not after
 * rating here, not when a rating already exists, and a refused second rating
 * counts as rated instead of an error.
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const at = (m: number) => `2026-11-14T10:0${m}:00Z`;
const completed = {
  id: 't1', initiatorId: 'u1', recipientId: 'u2', status: 'completed', messages: [],
  initiatorPostedAt: at(1), recipientPostedAt: at(1), initiatorReceivedAt: at(2), recipientReceivedAt: at(3),
  createdAt: at(0), updatedAt: at(3), items: [],
};
const mockHasRated = jest.fn();
const mockCreateRating = jest.fn();
const mockRepo: Record<string, unknown> = {
  getTrade: () => Promise.resolve(completed),
  getPotentialTrades: () => Promise.resolve([]),
  getTraderRating: () => Promise.resolve(null),
  getConversationIdForTrade: () => Promise.resolve('c1'),
  hasRatedTrade: (...a: unknown[]) => mockHasRated(...a),
  createTradeRating: (...a: unknown[]) => mockCreateRating(...a),
};

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: require('react-native').View,
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ id: 't1' }),
  useFocusEffect: () => {},
  Stack: { Screen: () => null },
}));
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: false,
  supabase: { channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel: jest.fn() },
}));
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: mockRepo, userId: 'u1' }) }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: {}, restoreEntries: jest.fn(), ready: true }),
}));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: [], ensurePins: () => Promise.resolve() }) }));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn(), hide: jest.fn() }) }));

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)); };
const renderTrade = async () => {
  const TradeScreen = require('../app/trade/[id]').default;
  await render(<TradeScreen />);
  await act(settle);
};

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
  globalThis.fetch = jest.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ values: {} }) })) as unknown as typeof fetch;
});

describe('Rate this Trade', () => {
  it('is not offered when the collector has already rated the trade', async () => {
    mockHasRated.mockResolvedValue(true);
    await renderTrade();
    expect(mockHasRated).toHaveBeenCalledWith('t1', 'u1');
    expect(screen.queryByText('Rate this Trade')).toBeNull();
  });

  it('goes away once the collector rates, and stays away after Done', async () => {
    mockHasRated.mockResolvedValue(false);
    mockCreateRating.mockResolvedValue({ id: 'r1' });
    await renderTrade();
    await act(async () => { fireEvent.press(screen.getByText('Rate this Trade')); });
    await act(async () => { fireEvent.press(screen.getByText('Positive')); });
    expect(mockCreateRating).toHaveBeenCalledWith({ tradeId: 't1', isPositive: true, comment: undefined });
    expect(screen.getByText('Rating submitted! 👍')).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByText('Done')); });
    expect(screen.queryByText('Rate this Trade')).toBeNull();
    expect(screen.queryByText('Rate this trade')).toBeNull();
  });

  it('treats a refused second rating as rated, without an error alert', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockHasRated.mockResolvedValue(false);
    mockCreateRating.mockRejectedValue(Object.assign(new Error('You have already rated this trade.'), { cause: { code: '23505' } }));
    await renderTrade();
    await act(async () => { fireEvent.press(screen.getByText('Rate this Trade')); });
    await act(async () => { fireEvent.press(screen.getByText('Negative')); });
    expect(screen.getByText("You've already rated this trade.")).toBeTruthy();
    expect(alert).not.toHaveBeenCalledWith('Rating failed', expect.anything());
    await act(async () => { fireEvent.press(screen.getByText('Done')); });
    expect(screen.queryByText('Rate this Trade')).toBeNull();
    alert.mockRestore();
  });

  it('is still offered when the check fails; the server has the last word', async () => {
    mockHasRated.mockRejectedValue(new Error('offline'));
    await renderTrade();
    expect(screen.getByText('Rate this Trade')).toBeTruthy();
  });
});
