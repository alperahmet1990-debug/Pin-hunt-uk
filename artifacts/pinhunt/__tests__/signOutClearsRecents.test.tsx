/**
 * #1017: signing out removes recent catalogue searches from the device (every
 * account's and the signed-out list), and still signs out if that fails.
 */
import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { clearAllCatalogueRecents } from '../utils/recentSearches';

const mockSignOut = jest.fn();

jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: { user: { id: 'u1', user_metadata: {} } } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
      signOut: () => mockSignOut(),
    },
  },
}));
jest.mock('@/lib/demoMode', () => ({
  isDemoMode: false,
  DEMO_SESSION: null,
  DEMO_PROFILE: null,
  demoStartsSignedOut: () => false,
  demoAgeStatus: () => null,
}));
jest.mock('expo-linking', () => ({
  getInitialURL: () => Promise.resolve(null),
  addEventListener: () => ({ remove: () => {} }),
  createURL: (p: string) => `pinhunt://${p}`,
}));
jest.mock('@workspace/pin-repository', () => ({ SIGNUP_AGE_METADATA_KEY: 'adult' }));

async function seed() {
  await AsyncStorage.multiSet([
    ['recent_catalogue_searches', '["minnie"]'],
    ['recent_catalogue_searches:u1', '["stitch"]'],
    ['recent_catalogue_searches:u2', '["dumbo"]'],
    ['recent_searches', '["kept"]'],
    ['other_key', 'kept'],
  ]);
}

beforeEach(async () => {
  jest.restoreAllMocks();
  mockSignOut.mockReset().mockResolvedValue({ error: null });
  await AsyncStorage.clear();
  await seed();
});

describe('clearAllCatalogueRecents', () => {
  it('removes the plain and per-account keys and leaves other keys', async () => {
    await clearAllCatalogueRecents();
    const keys = [...(await AsyncStorage.getAllKeys())].sort();
    expect(keys).toEqual(['other_key', 'recent_searches']);
  });

  it('never throws when storage fails', async () => {
    jest.spyOn(AsyncStorage, 'getAllKeys').mockRejectedValueOnce(new Error('disk'));
    await expect(clearAllCatalogueRecents()).resolves.toBeUndefined();
  });
});

describe('signOut', () => {
  let auth: ReturnType<typeof useAuth>;
  function Grab() {
    auth = useAuth();
    return <Text testID="user">{auth.user?.id ?? 'none'}</Text>;
  }

  it('clears recent catalogue searches, then signs out', async () => {
    await render(<AuthProvider><Grab /></AuthProvider>);
    await act(async () => { await auth.signOut(); });
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem('recent_catalogue_searches')).toBeNull();
    expect(await AsyncStorage.getItem('recent_catalogue_searches:u1')).toBeNull();
    expect(await AsyncStorage.getItem('recent_catalogue_searches:u2')).toBeNull();
    expect(await AsyncStorage.getItem('other_key')).toBe('kept');
    expect(screen.getByTestId('user')).toBeTruthy();
  });

  it('still signs out when clearing recents fails', async () => {
    await render(<AuthProvider><Grab /></AuthProvider>);
    jest.spyOn(AsyncStorage, 'getAllKeys').mockRejectedValueOnce(new Error('disk'));
    await act(async () => { await auth.signOut(); });
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });
});
