import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import PinDetailScreen from '../pin/[id]';

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn(() => true) };

// UXR-01 (#667): an uncached pin is fetched by id; hook order must stay stable.
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'p1' }),
  useRouter: () => mockRouter,
  Stack: { Screen: () => null },
}));
jest.mock('@/hooks/useColors', () => ({ useColors: () => new Proxy({}, { get: () => '#000000' }) }));
jest.mock('@/context/BlockedUsersContext', () => ({ useBlockedUsers: () => ({ blockedIds: [] }) }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: {}, getEntry: () => undefined, markViewed: jest.fn(), setStatus: jest.fn() }),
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
jest.mock('@/components/SoldPriceCard', () => ({ SoldPriceCard: () => null }));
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

describe('Pin detail: uncached pin', () => {
  let errorSpy: jest.SpyInstance;
  beforeEach(() => { errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => errorSpy.mockRestore());

  it('shows a spinner, then the pin, with no hook-order error', async () => {
    let resolve!: (p: unknown) => void;
    mockRepo = { getPinById: jest.fn(() => new Promise(r => { resolve = r; })) };
    const { queryByText, findByText, queryByTestId } = await render(<PinDetailScreen />);
    expect(queryByTestId('pin-loading')).toBeTruthy();
    expect(queryByText('Pin not found.')).toBeNull();
    resolve(pin);
    expect(await findByText('Test Pin Title')).toBeTruthy();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('shows "Pin not found." only after the fetch resolves to null', async () => {
    let resolve!: (p: unknown) => void;
    mockRepo = { getPinById: jest.fn(() => new Promise(r => { resolve = r; })) };
    const { queryByText, findByText } = await render(<PinDetailScreen />);
    expect(queryByText('Pin not found.')).toBeNull();
    resolve(null);
    expect(await findByText('Pin not found.')).toBeTruthy();
  });

  it('"Go Back" from a pin opened by link (no history) goes Home instead of doing nothing', async () => {
    mockRepo = { getPinById: jest.fn().mockResolvedValue(null) };
    mockRouter.canGoBack.mockReturnValueOnce(false);
    const { findByText } = await render(<PinDetailScreen />);
    await fireEvent.press(await findByText('Go Back'));
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
    expect(mockRouter.back).not.toHaveBeenCalled();
  });
});

// UXR-02 (#668): set progress waits for the whole set to load.
describe('Pin detail: set progress', () => {
  const setPin = { id: 'p1', title: 'Set Pin', collection: 'Big Set', characters: [], tags: [] };
  const mate = { id: 'p2', title: 'Mate', collection: 'Big Set', characters: [], tags: [] };
  beforeEach(() => {
    mockRepo = { getPinById: jest.fn() };
    mockPins = [setPin, mate];
  });
  afterEach(() => { mockPins = []; mockEnsure = jest.fn().mockResolvedValue(undefined); });

  it('hides the count and bar while ensureCollections is pending, then shows them', async () => {
    let resolve!: () => void;
    mockEnsure = jest.fn(() => new Promise<void>(r => { resolve = r; }));
    const { queryByText, findByText, queryByTestId } = await render(<PinDetailScreen />);
    expect(queryByText('MORE FROM THIS SET')).toBeTruthy();
    expect(queryByText('0/2')).toBeNull();
    expect(queryByTestId('set-progress-bar')).toBeNull();
    resolve();
    expect(await findByText('0/2')).toBeTruthy();
    expect(queryByTestId('set-progress-bar')).toBeTruthy();
  });

  it('retries once, then renders no count when it still fails', async () => {
    mockEnsure = jest.fn().mockRejectedValue(new Error('boom'));
    const { queryByText, queryByTestId } = await render(<PinDetailScreen />);
    await waitFor(() => expect(mockEnsure).toHaveBeenCalledTimes(2));
    await new Promise(r => setTimeout(r, 0));
    expect(queryByText('0/2')).toBeNull();
    expect(queryByTestId('set-progress-bar')).toBeNull();
    expect(queryByText('MORE FROM THIS SET')).toBeTruthy();
  });

  it('succeeds when the retry resolves', async () => {
    mockEnsure = jest.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(undefined);
    const { findByText } = await render(<PinDetailScreen />);
    expect(await findByText('0/2')).toBeTruthy();
  });
});
