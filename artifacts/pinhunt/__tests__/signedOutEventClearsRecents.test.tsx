/**
 * #1030: a session that ends without signOut() (expired or revoked refresh
 * token, signed out elsewhere) still clears recent catalogue searches, via
 * Supabase's SIGNED_OUT event. Other auth events leave them alone.
 */
import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AuthProvider, useAuth } from '../context/AuthContext';

type AuthCallback = (event: string, session: unknown) => void;
let mockAuthCallback: AuthCallback | null = null;
const mockSignOut = jest.fn();
const SESSION = { user: { id: 'u1', user_metadata: {} } };

jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: () => Promise.resolve({ data: { session: SESSION }, error: null }),
      onAuthStateChange: (cb: AuthCallback) => {
        mockAuthCallback = cb;
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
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

const RECENTS = ['recent_catalogue_searches', 'recent_catalogue_searches:u1', 'recent_catalogue_searches:u2'];

function User() {
  const { user } = useAuth();
  return <Text testID="user">{user?.id ?? 'none'}</Text>;
}

async function mount() {
  await render(<AuthProvider><User /></AuthProvider>);
  await waitFor(() => expect(screen.getByTestId('user').props.children).toBe('u1'));
  expect(mockAuthCallback).not.toBeNull();
}

const fire = (event: string, session: unknown) => act(async () => { mockAuthCallback!(event, session); await Promise.resolve(); });

beforeEach(async () => {
  jest.restoreAllMocks();
  mockAuthCallback = null;
  mockSignOut.mockReset().mockResolvedValue({ error: null });
  await AsyncStorage.clear();
  await AsyncStorage.multiSet([...RECENTS.map(k => [k, '["stitch"]'] as [string, string]), ['other_key', 'kept']]);
});

describe('SIGNED_OUT without signOut()', () => {
  it('removes every recents key, keeps other keys, and signs the user out of the app', async () => {
    await mount();
    await fire('SIGNED_OUT', null);
    await waitFor(async () => {
      for (const k of RECENTS) expect(await AsyncStorage.getItem(k)).toBeNull();
    });
    expect(await AsyncStorage.getItem('other_key')).toBe('kept');
    expect(screen.getByTestId('user').props.children).toBe('none');
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it('still updates the session when clearing fails', async () => {
    await mount();
    jest.spyOn(AsyncStorage, 'getAllKeys').mockRejectedValueOnce(new Error('disk'));
    await fire('SIGNED_OUT', null);
    expect(screen.getByTestId('user').props.children).toBe('none');
  });

  it('does not hold up the session update while storage is slow', async () => {
    await mount();
    jest.spyOn(AsyncStorage, 'getAllKeys').mockReturnValueOnce(new Promise(() => {}));
    await fire('SIGNED_OUT', null);
    expect(screen.getByTestId('user').props.children).toBe('none');
  });
});

describe('other auth events', () => {
  it.each(['SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED', 'PASSWORD_RECOVERY', 'INITIAL_SESSION'])('%s leaves recents alone', async (event) => {
    await mount();
    await fire(event, SESSION);
    await act(async () => { await new Promise(r => setTimeout(r, 0)); });
    for (const k of RECENTS) expect(await AsyncStorage.getItem(k)).toBe('["stitch"]');
  });
});
