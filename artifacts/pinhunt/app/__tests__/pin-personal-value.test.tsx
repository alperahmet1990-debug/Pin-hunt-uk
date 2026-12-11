import React from 'react';
import { render } from '@testing-library/react-native';
import PinDetailScreen from '../pin/[id]';

// Valuation UI: the price card gets the collector's own price as its personal row.

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };

// UXR-01 (#667): an uncached pin is fetched by id; hook order must stay stable.
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'p1' }),
  useRouter: () => mockRouter,
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/hooks/useColors', () => ({ useColors: () => new Proxy({}, { get: () => '#000000' }) }));
jest.mock('@/context/BlockedUsersContext', () => ({ useBlockedUsers: () => ({ blockedIds: [] }) }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: {}, getEntry: () => mockEntry, markViewed: jest.fn(), setStatus: jest.fn() }),
}));
jest.mock('@/context/BoardsContext', () => ({ useBoards: () => ({ customBoards: [] }) }));
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: null }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/components/ui/ScreenHeader', () => ({ ScreenHeader: () => null, useHeaderTopInset: () => 0 }));
jest.mock('@/components/ui', () => {
  const { View, Text } = require('react-native');
  const Stub = ({ children }: { children?: React.ReactNode }) => <View>{children}</View>;
  return {
    ScreenContainer: Stub, Chip: Stub, MetaRow: Stub, ValueDisplay: Stub, PrimaryActionBar: Stub,
    SetProgressBar: () => <View testID="set-progress-bar" />, CompactPinTile: Stub, __esModule: true, Text,
  };
});
jest.mock('@/components/QuickAddSheet', () => ({ QuickAddSheet: () => null }));
jest.mock('@/components/YourPriceEditor', () => ({ YourPriceEditor: () => null }));
jest.mock('@/components/locations/WhereItLivesRow', () => ({ WhereItLivesRow: () => null }));
jest.mock('@/lib/pinLocationService', () => ({ getPinLocationService: () => ({}) }));
jest.mock('@/components/YourPriceRow', () => ({ YourPriceRow: () => null, useHasMyPrice: () => false }));
const mockPriceCard = jest.fn();
jest.mock('@/components/PriceCard', () => ({ PriceCard: (props: unknown) => { mockPriceCard(props); return null; } }));
let mockMyPrices: { status: string; prices: { pinId: string; currency: string; amount: number }[] } = { status: 'ready', prices: [] };
jest.mock('@/hooks/useMyPinPrice', () => ({
  useMyPinPrice: () => ({ ...mockMyPrices, priceIn: (c: string) => mockMyPrices.prices.find(p => p.currency === c) ?? null }),
}));
let mockEntry: unknown;
jest.mock('@/hooks/useSoldPrices', () => ({ useSoldPrices: () => ({ status: 'off' }) }));
jest.mock('@/components/ui/PinImage', () => ({ PinImage: () => null }));
jest.mock('@/lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: false }));

let mockRepo: { getPinById: jest.Mock };
let mockPins: unknown[] = [];
let mockEnsure: jest.Mock = jest.fn().mockResolvedValue(undefined);
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: mockPins, repository: mockRepo, ensureCollections: mockEnsure }),
}));

const pin = { id: 'p1', title: 'Test Pin Title', collection: undefined, characters: [], tags: [] };
const lastProps = () => mockPriceCard.mock.calls[mockPriceCard.mock.calls.length - 1][0] as { personal: unknown; onEditPersonal?: unknown; yourPrice: unknown };

beforeEach(() => {
  mockPriceCard.mockClear();
  mockRepo = { getPinById: jest.fn().mockResolvedValue(pin) };
  mockPins = [pin];
});

describe('Pin page: personal value on the price card', () => {
  it('passes the collector\'s own price, exact, when they hold the pin (3 copies)', async () => {
    mockEntry = { pinId: 'p1', status: 'owned', quantity: 3, owned: 3, forTrade: 0, iso: false, notes: '', dateAdded: '' };
    mockMyPrices = { status: 'ready', prices: [{ pinId: 'p1', currency: 'GBP', amount: 12.5 }] };
    const { findByText } = await render(<PinDetailScreen />);
    await findByText('Test Pin Title');
    expect(lastProps().personal).toEqual({ amount: 12.5, currency: 'GBP', source: 'own' });
    expect(typeof lastProps().onEditPersonal).toBe('function');
    expect(lastProps().yourPrice).toBeNull();
  });

  it('no personal row for a pin they only want (ISO)', async () => {
    mockEntry = { pinId: 'p1', status: 'wanted', quantity: 1, owned: 0, forTrade: 0, iso: true, notes: '', dateAdded: '' };
    mockMyPrices = { status: 'ready', prices: [{ pinId: 'p1', currency: 'GBP', amount: 12.5 }] };
    const { findByText } = await render(<PinDetailScreen />);
    await findByText('Test Pin Title');
    expect(lastProps().personal).toBeNull();
  });

  it('no personal row when they hold it but have no price', async () => {
    mockEntry = { pinId: 'p1', status: 'for_trade', quantity: 1, owned: 1, forTrade: 1, iso: false, notes: '', dateAdded: '' };
    mockMyPrices = { status: 'ready', prices: [] };
    const { findByText } = await render(<PinDetailScreen />);
    await findByText('Test Pin Title');
    expect(lastProps().personal).toBeNull();
    expect(lastProps().yourPrice).not.toBeNull();
  });
});
