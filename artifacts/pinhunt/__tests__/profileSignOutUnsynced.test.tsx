import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockSignOut = jest.fn();
const mockFlush = jest.fn();
let mockPending = 0;

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }), useFocusEffect: () => {} }));
jest.mock('@/components/Avatar', () => ({ Avatar: () => null }));
jest.mock('@/context/ProfileContext', () => ({
  useProfile: () => ({ profile: { username: 'sam', hasLocationSet: true, nearbyDiscoveryEnabled: true, preferredRadiusMiles: 25 }, loading: false }),
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ signOut: mockSignOut, user: null }) }));
jest.mock('@/context/SubmissionNotificationsContext', () => ({ useSubmissionNotifications: () => ({ unseenCount: 0 }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false }) }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: [] }) }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: {}, pendingCount: mockPending, flushPending: mockFlush }),
}));

import ProfileScreen from '../app/(tabs)/profile';

describe('Profile Sign Out with unsynced changes (#684)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPending = 0;
  });

  it('signs out directly when nothing is pending', async () => {
    await render(<ProfileScreen />);
    await fireEvent.press(screen.getByText('Sign Out'));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockFlush).not.toHaveBeenCalled();
    expect(screen.queryByText('Not everything has synced')).toBeNull();
  });

  it('signs out when the flush clears everything', async () => {
    mockPending = 2;
    mockFlush.mockResolvedValue(0);
    await render(<ProfileScreen />);
    await fireEvent.press(screen.getByText('Sign Out'));
    await waitFor(() => expect(mockSignOut).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('Not everything has synced')).toBeNull();
  });

  it('shows the sheet and waits for confirmation when changes remain', async () => {
    mockPending = 3;
    mockFlush.mockResolvedValue(3);
    await render(<ProfileScreen />);
    await fireEvent.press(screen.getByText('Sign Out'));
    expect(await screen.findByText('Not everything has synced')).toBeTruthy();
    expect(screen.getByText(/3 changes haven.t synced yet/)).toBeTruthy();
    expect(mockSignOut).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByText('Keep me signed in'));
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(screen.queryByText('Not everything has synced')).toBeNull();

    await fireEvent.press(screen.getByText('Sign Out'));
    await fireEvent.press(await screen.findByText('Sign out anyway'));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });
});
