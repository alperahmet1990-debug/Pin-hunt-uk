// Selling is not in V1 (#1178): /sell/[pinId] and /my-listings can't be opened
// directly, and no V1 screen links to them.
import React from 'react';
import { render } from '@testing-library/react-native';

const mockRouter = { back: jest.fn(), replace: jest.fn(), push: jest.fn(), canGoBack: jest.fn(() => false) };
let mockParams: Record<string, string> = {};

jest.mock('@/constants/features', () => ({
  FEATURES: { marketplaceListings: false, collectorsNearby: false, inPersonTrading: false, internationalTrading: false },
}));
jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/lib/supabase', () => ({ supabase: null, isSupabaseConfigured: false }));

import SellRoute from '../app/sell/[pinId]';
import MyListingsRoute from '../app/my-listings';

// Entry points (Pin detail, Profile) are checked in marketplaceFlag.test.js and profileRows.test.tsx.

beforeEach(() => {
  jest.clearAllMocks();
  mockRouter.canGoBack.mockReturnValue(false);
  mockParams = {};
});

describe('cold deep link or web URL', () => {
  it('/sell/[pinId] lands on that pin page', async () => {
    mockParams = { pinId: 'pin-123' };
    const view = await render(<SellRoute />);
    expect(view.toJSON()).toBeNull();
    expect(mockRouter.replace).toHaveBeenCalledWith({ pathname: '/pin/[id]', params: { id: 'pin-123' } });
    expect(mockRouter.back).not.toHaveBeenCalled();
  });

  it('/sell with no pin id lands on Home', async () => {
    await render(<SellRoute />);
    expect(mockRouter.replace).toHaveBeenCalledWith('/');
  });

  it('/my-listings lands on Profile', async () => {
    const view = await render(<MyListingsRoute />);
    expect(view.toJSON()).toBeNull();
    expect(mockRouter.replace).toHaveBeenCalledWith('/profile');
    expect(mockRouter.back).not.toHaveBeenCalled();
  });
});

describe('in-app navigation', () => {
  it.each([
    ['/sell/[pinId]', SellRoute],
    ['/my-listings', MyListingsRoute],
  ])('%s goes back without rendering', async (_route, Route) => {
    mockRouter.canGoBack.mockReturnValue(true);
    mockParams = { pinId: 'pin-123' };
    const view = await render(<Route />);
    expect(view.toJSON()).toBeNull();
    expect(mockRouter.back).toHaveBeenCalledTimes(1);
    expect(mockRouter.replace).not.toHaveBeenCalled();
  });
});
