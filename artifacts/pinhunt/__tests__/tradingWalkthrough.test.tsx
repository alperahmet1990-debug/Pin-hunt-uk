/**
 * Trading walk-through fixes (Dec 2026): Trades list dates, a way out of
 * "Trade not found", and your own tracking on the trade.
 */
import React from 'react';
import { ScrollView } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

let mockParams: Record<string, string> = {};
let mockTrade: Record<string, unknown> | null = null;
let mockTrades: Record<string, unknown>[] = [];
let mockCanGoBack = true;
let mockTitle: string | undefined;
const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockRepo = {
  getTrade: () => Promise.resolve(mockTrade),
  getUserTrades: () => Promise.resolve(mockTrades),
  getProfileUsername: () => Promise.resolve('bea'),
  getPotentialTrades: () => Promise.resolve([]),
  getTraderRating: () => Promise.resolve(null),
  getPinsByIds: () => Promise.resolve([]),
  getContactPreferences: () => Promise.resolve({ acceptsMessages: true, acceptsTradeRequests: true }),
};

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: require('react-native').View,
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockBack, replace: mockReplace, canGoBack: () => mockCanGoBack }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => { require('react').useEffect(cb, [cb]); },
  Stack: { Screen: (p: { options?: { title?: string } }) => { mockTitle = p.options?.title; return null; } },
}));
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: false,
  supabase: { channel: () => ({ on() { return this; }, subscribe() { return this; } }), removeChannel: jest.fn() },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, session: null }) }));
jest.mock('@/context/UnreadMessagesContext', () => ({ useUnreadMessages: () => ({ totalUnread: 0, markRead: jest.fn(), refresh: jest.fn() }) }));
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: mockRepo, userId: 'u1' }) }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {} }) }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: [], ensurePins: () => Promise.resolve() }) }));

const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setTimeout(r, 0)); };
const base = { id: 't1', initiatorId: 'u2', recipientId: 'u1', messages: [], createdAt: '2026-12-04T10:00:00Z', updatedAt: '2026-12-06T09:00:00Z' };

beforeEach(() => { mockCanGoBack = true; mockReplace.mockClear(); mockBack.mockClear(); mockParams = { id: 't1' }; });

describe('Trades list', () => {
  it('dates a proposal by when it was proposed, written like the trade timeline', async () => {
    mockTrades = [
      { ...base, status: 'pending', otherUsername: 'bea' },
      { ...base, id: 't2', status: 'accepted', otherUsername: 'cal' },
    ];
    const MyTrades = require('../app/my-trades').default;
    await render(<MyTrades />);
    await settle();
    expect(screen.getByText('Proposed · 4 Dec 2026')).toBeTruthy();
    expect(screen.getByText('In progress · 6 Dec 2026')).toBeTruthy();
  });
});

describe('Trade screen', () => {
  it('"Trade not found" offers a way out, to Trades when there is no history', async () => {
    mockTrade = null;
    mockCanGoBack = false;
    const TradeScreen = require('../app/trade/[id]').default;
    await render(<TradeScreen />);
    await settle();
    expect(screen.getByText('Trade not found.')).toBeTruthy();
    // No trade to name, so not "Trade with the other collector".
    expect(mockTitle).toBe('Trade');
    await fireEvent.press(screen.getByRole('button', { name: 'Go to Trades' }));
    expect(mockReplace).toHaveBeenCalledWith('/my-trades');
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('shows your own tracking once you have posted, as well as theirs', async () => {
    mockTrade = {
      ...base, status: 'accepted',
      recipientPostedAt: '2026-12-05T10:00:00Z', recipientCarrier: 'Royal Mail', recipientTracking: 'AB123456789GB',
      initiatorPostedAt: '2026-12-05T11:00:00Z', initiatorTracking: 'ZZ1',
    };
    const TradeScreen = require('../app/trade/[id]').default;
    await render(<TradeScreen />);
    await settle();
    expect(screen.getByText('Your tracking: Royal Mail · AB123456789GB')).toBeTruthy();
    expect(screen.getByText('Their tracking: ZZ1')).toBeTruthy();
  });

  // At 320×568 the jump to the latest message hid "Pins in this trade"
  // while Accept/Decline were on screen.
  const contentScroll = async () => {
    const TradeScreen = require('../app/trade/[id]').default;
    await render(<TradeScreen />);
    await settle();
    const spy = jest.spyOn(ScrollView.prototype, 'scrollToEnd').mockImplementation(() => {});
    spy.mockClear();
    screen.getByTestId('trade-scroll').props.onContentSizeChange(390, 2000);
    const calls = spy.mock.calls.length;
    spy.mockRestore();
    return calls;
  };

  it('opens a proposal at the top, not scrolled to the chat', async () => {
    mockTrade = { ...base, status: 'pending' };
    expect(await contentScroll()).toBe(0);
  });

  it('still opens an agreed trade at the latest message', async () => {
    mockTrade = { ...base, status: 'accepted' };
    expect(await contentScroll()).toBeGreaterThan(0);
  });
});
