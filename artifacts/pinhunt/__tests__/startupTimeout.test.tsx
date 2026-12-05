import React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { AuthProvider, useAuth } from '../context/AuthContext';
import { STARTUP_TIMEOUT_MS } from '../lib/withTimeout';

// #892: when Supabase doesn't answer at start-up, the session check gives up
// after STARTUP_TIMEOUT_MS instead of loading forever, can be retried, and
// still takes a late answer.

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const SESSION = { user: { id: 'u1', user_metadata: {} } };
const mockGetSession = jest.fn();

jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    auth: {
      getSession: () => mockGetSession(),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }),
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

const flush = () => act(async () => { await Promise.resolve(); });
const wait = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); await Promise.resolve(); });

beforeEach(() => {
  jest.useFakeTimers();
  mockGetSession.mockReset();
});
afterEach(() => jest.useRealTimers());

describe('session check', () => {
  let auth: ReturnType<typeof useAuth>;
  function Grab() {
    auth = useAuth();
    return <Text testID="state">{`${auth.loading ? 'loading' : 'done'} ${auth.startupFailed ? 'failed' : 'ok'}`}</Text>;
  }
  const state = () => screen.getByTestId('state').props.children;

  it('gives up after the time limit, and a late answer still ends the wait', async () => {
    const pending = deferred<{ data: { session: unknown } }>();
    mockGetSession.mockReturnValue(pending.promise);
    await render(<AuthProvider><Grab /></AuthProvider>);
    expect(state()).toBe('loading ok');
    await wait(STARTUP_TIMEOUT_MS - 1);
    expect(state()).toBe('loading ok');
    await wait(1);
    expect(state()).toBe('loading failed');

    await act(async () => { pending.resolve({ data: { session: SESSION } }); });
    expect(state()).toBe('done ok');
    expect(auth.session).toBe(SESSION);
  });

  it('ends the wait on a failed check instead of loading forever', async () => {
    mockGetSession.mockReturnValue(Promise.reject(new Error('Network request failed')));
    await render(<AuthProvider><Grab /></AuthProvider>);
    await flush();
    expect(state()).toBe('loading failed');
  });

  it('checks again on retry', async () => {
    mockGetSession.mockReturnValueOnce(Promise.reject(new Error('down')));
    await render(<AuthProvider><Grab /></AuthProvider>);
    await flush();
    expect(state()).toBe('loading failed');

    mockGetSession.mockReturnValueOnce(Promise.resolve({ data: { session: null } }));
    await act(async () => { auth.retryStartup(); });
    await flush();
    expect(mockGetSession).toHaveBeenCalledTimes(2);
    expect(state()).toBe('done ok');
  });
});
