import React from 'react';
import { act, render } from '@testing-library/react-native';
import { ProfileProvider, useProfile } from '../context/ProfileContext';
import { STARTUP_TIMEOUT_MS } from '../lib/withTimeout';

// #892: a profile that doesn't arrive in time ends the wait with
// loadTimedOut (the can't-reach screen), never a redirect to complete the
// profile, and a late answer or a refresh still loads it.

const mockGetMyProfile = jest.fn();

jest.mock('@/lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }));
jest.mock('@/lib/demoMode', () => ({ isDemoMode: false, DEMO_PROFILE: null, demoAgeStatus: () => null }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { user: { id: 'u1', user_metadata: {} } } }) }));
jest.mock('@workspace/pin-repository', () => ({
  SIGNUP_AGE_METADATA_KEY: 'adult',
  createSupabaseUserRepository: () => ({ getMyProfile: (id: string) => mockGetMyProfile(id) }),
  getMyAgeStatus: async () => 'confirmed',
  confirmMyAge: async () => 'confirmed',
  confirmMyAgeFromSignup: async () => 'confirmed',
}));

let profile: ReturnType<typeof useProfile>;
function Grab() {
  profile = useProfile();
  return null;
}

const flush = () => act(async () => { await Promise.resolve(); });
const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); await Promise.resolve(); });

beforeEach(() => {
  jest.useFakeTimers();
  mockGetMyProfile.mockReset();
});
afterEach(() => jest.useRealTimers());

it('times out without sending the collector to complete their profile, then takes a late answer', async () => {
  let resolve!: (p: { username: string; homeMarket: 'UK' }) => void;
  mockGetMyProfile.mockReturnValue(new Promise((res) => { resolve = res; }));
  await render(<ProfileProvider><Grab /></ProfileProvider>);
  expect(profile.loading).toBe(true);
  await wait(STARTUP_TIMEOUT_MS - 1);
  expect(profile.loadTimedOut).toBe(false);
  await wait(1);
  await flush();
  expect(profile.loading).toBe(false);
  expect(profile.loadTimedOut).toBe(true);
  expect(profile.needsUsername).toBe(false);
  expect(profile.needsAgeConfirmation).toBe(false);

  await act(async () => { resolve({ username: 'sam', homeMarket: 'UK' }); });
  expect(profile.loadTimedOut).toBe(false);
  expect(profile.profile?.username).toBe('sam');
});

it('loads again on refresh after a time-out', async () => {
  mockGetMyProfile.mockReturnValueOnce(new Promise(() => {}));
  await render(<ProfileProvider><Grab /></ProfileProvider>);
  await wait(STARTUP_TIMEOUT_MS);
  await flush();
  expect(profile.loadTimedOut).toBe(true);

  mockGetMyProfile.mockReturnValueOnce(Promise.resolve({ username: 'sam', homeMarket: 'UK' }));
  await act(async () => { await profile.refreshProfile(); });
  expect(profile.loadTimedOut).toBe(false);
  expect(profile.loading).toBe(false);
  expect(profile.profile?.username).toBe('sam');
});

it('a profile that arrives in time loads as before', async () => {
  mockGetMyProfile.mockReturnValue(Promise.resolve({ username: 'sam', homeMarket: 'UK' }));
  await render(<ProfileProvider><Grab /></ProfileProvider>);
  await flush();
  expect(profile.loading).toBe(false);
  expect(profile.loadTimedOut).toBe(false);
  expect(profile.profile?.username).toBe('sam');
});
