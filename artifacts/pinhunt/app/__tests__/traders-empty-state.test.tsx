import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import TradersScreen from '../traders/[pinId]';

// UXR-15 (#678): the Find a Trade empty state offers a next step.
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ pinId: 'dp-001' }),
  useRouter: () => ({ push: (...a: unknown[]) => mockPush(...a), back: jest.fn() }),
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/hooks/useColors', () => ({ useColors: () => new Proxy({}, { get: () => '#000000' }) }));
jest.mock('@/lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: false }));
jest.mock('@/context/BlockedUsersContext', () => ({ useBlockedUsers: () => ({ blockedIds: new Set(), isBlocked: () => false }) }));
const mockCatalogue = { pins: [], ensurePins: jest.fn().mockResolvedValue(undefined) };
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => mockCatalogue }));
jest.mock('@/components/ui/ScreenHeader', () => ({ ScreenHeader: () => null }));
const mockShow = jest.fn();
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: (...a: unknown[]) => mockShow(...a) }) }));
const mockSetStatus = jest.fn();
let mockCollection: Record<string, { status: string }> = {};
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: mockCollection, setStatus: mockSetStatus }) }));
// Stable references: a new repo/pins array each render would re-trigger the load effect.
const mockMarketplace = { repo: { getUsersWithPinForTrade: jest.fn().mockResolvedValue([]) }, userId: 'me' };
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => mockMarketplace }));

describe('Find a Trade empty state', () => {
  beforeEach(() => { mockPush.mockClear(); mockShow.mockClear(); mockSetStatus.mockClear(); mockCollection = {}; });

  it('offers both actions when the pin is not on the ISO, and adds it with Undo', async () => {
    const { findByTestId, findByText } = await render(<TradersScreen />);
    expect(await findByText(/Add it to your ISO and we'll show it in Find Trades/)).toBeTruthy();
    expect(await findByTestId('traders-see-for-trade-posts')).toBeTruthy();
    await fireEvent.press(await findByTestId('traders-add-to-iso'));
    expect(mockSetStatus).toHaveBeenCalledWith('dp-001', 'wanted');
    expect(mockShow.mock.calls[0][0].action.label).toBe('Undo');
    mockShow.mock.calls[0][0].action.onPress();
    expect(mockSetStatus).toHaveBeenCalledWith('dp-001', 'none');
  });

  it('shows "On your ISO" when already wanted', async () => {
    mockCollection = { 'dp-001': { status: 'wanted' } };
    const { findByText, queryByTestId } = await render(<TradersScreen />);
    expect(await findByText('On your ISO')).toBeTruthy();
    expect(queryByTestId('traders-add-to-iso')).toBeNull();
  });

  it.each(['owned', 'for_trade'])('hides the ISO action when the pin is %s', async status => {
    mockCollection = { 'dp-001': { status } };
    const { findByTestId, queryByTestId, queryByText } = await render(<TradersScreen />);
    await findByTestId('traders-see-for-trade-posts');
    expect(queryByTestId('traders-add-to-iso')).toBeNull();
    expect(queryByText('On your ISO')).toBeNull();
  });

  it('links to For Trade posts', async () => {
    const { findByTestId } = await render(<TradersScreen />);
    await fireEvent.press(await findByTestId('traders-see-for-trade-posts'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(tabs)/community', params: { filter: 'for_trade' } });
  });
});
