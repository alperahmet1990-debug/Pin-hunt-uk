/**
 * #1160 (migration 128): a finished trade whose other collector deleted their
 * account is kept for 12 months as a minimal record. The trade screen says
 * so, offers no rating, and looks nothing up about the deleted collector.
 */
import React from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const at = (m: number) => `2026-11-14T10:0${m}:00Z`;
// The other collector (u2) deleted their account: their id is '' (migration 128).
const completed = {
  id: 't1', initiatorId: 'u1', recipientId: '', counterpartyDeleted: true, status: 'completed', messages: [],
  initiatorPostedAt: at(1), recipientPostedAt: at(1), initiatorReceivedAt: at(2), recipientReceivedAt: at(3),
  createdAt: at(0), updatedAt: at(3), items: [],
};
const mockHasRated = jest.fn();
const mockPotential = jest.fn((..._a: unknown[]) => Promise.resolve([]));
const mockUsername = jest.fn((..._a: unknown[]) => Promise.resolve(null));
const mockCreateRating = jest.fn();
const mockRepo: Record<string, unknown> = {
  getTrade: () => Promise.resolve(completed),
  getPotentialTrades: (...a: unknown[]) => mockPotential(...a),
  getProfileUsername: (...a: unknown[]) => mockUsername(...a),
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

describe('Trade with a deleted account (#1160)', () => {
  it('says the record is kept for 12 months, with no rating and no look-ups', async () => {
    mockHasRated.mockResolvedValue(false);
    await renderTrade();
    expect(screen.getByTestId('trade-counterparty-deleted')).toBeTruthy();
    expect(screen.getByText(/The other collector deleted their account\. PinHunt keeps this record of the pins, dates and outcome for 12 months\./)).toBeTruthy();
    expect(screen.queryByText('Rate this Trade')).toBeNull();
    expect(screen.queryByText('Rate this trade')).toBeNull();
    expect(mockPotential).not.toHaveBeenCalled();
    expect(mockUsername).not.toHaveBeenCalled();
  });
});
