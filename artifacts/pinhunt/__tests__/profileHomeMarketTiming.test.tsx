import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { formatDate, formatMarket, setFormatMarket } from '../utils/format';
import { ProfileProvider, useProfile } from '../context/ProfileContext';

// React Compiler audit: screens render as soon as ProfileContext stops
// loading. The home market must already be set by then, or their first
// formatted dates and prices (which the compiler keeps) come out in UK format
// for a US collector.

let mockProfile: { username: string; homeMarket: 'UK' | 'US' } = { username: 'sam', homeMarket: 'US' };
let mockSession: { user: { id: string; user_metadata: Record<string, unknown> } } | null = { user: { id: 'u1', user_metadata: {} } };
const mockUpdate = jest.fn();

jest.mock('@/lib/supabase', () => ({ supabase: {}, isSupabaseConfigured: true }));
jest.mock('@/lib/demoMode', () => ({ isDemoMode: false, DEMO_PROFILE: null, demoAgeStatus: () => null }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: mockSession }) }));
jest.mock('@workspace/pin-repository', () => ({
  SIGNUP_AGE_METADATA_KEY: 'adult',
  createSupabaseUserRepository: () => ({
    getMyProfile: async () => mockProfile,
    updateMyProfile: (...args: unknown[]) => mockUpdate(...args),
  }),
  getMyAgeStatus: async () => 'confirmed',
  confirmMyAge: async () => 'confirmed',
  confirmMyAgeFromSignup: async () => 'confirmed',
}));

const firstSeen: string[] = [];
function Screen() {
  const [seen] = React.useState(() => `${formatMarket()} ${formatDate(new Date('2026-11-08T12:00:00'), 'medium')}`);
  React.useEffect(() => { firstSeen.push(seen); }, [seen]);
  return <Text testID="screen">{seen}</Text>;
}

// Like AuthGuard in app/_layout.tsx: nothing until the profile has loaded.
function Guard() {
  const { loading } = useProfile();
  return loading ? null : <Screen />;
}

beforeEach(() => {
  firstSeen.length = 0;
  mockProfile = { username: 'sam', homeMarket: 'US' };
  mockSession = { user: { id: 'u1', user_metadata: {} } };
  setFormatMarket('UK');
});

it('a US collector’s first screen already uses US formats', async () => {
  await render(<ProfileProvider><Guard /></ProfileProvider>);
  await screen.findByTestId('screen');
  expect(firstSeen).toEqual(['US Nov 8, 2026']);
});

it('a UK collector stays on UK', async () => {
  mockProfile = { username: 'sam', homeMarket: 'UK' };
  await render(<ProfileProvider><Guard /></ProfileProvider>);
  await screen.findByTestId('screen');
  expect(firstSeen).toEqual(['UK 8 Nov 2026']);
});

it('changing the home market applies before the new profile is shown', async () => {
  let api: ReturnType<typeof useProfile> | null = null;
  function Grab() { api = useProfile(); return null; }
  await render(<ProfileProvider><Grab /><Guard /></ProfileProvider>);
  await screen.findByTestId('screen');
  mockUpdate.mockResolvedValue({ username: 'sam', homeMarket: 'UK' });
  await act(async () => { await api!.updateMyProfile({ homeMarket: 'UK' } as never); });
  expect(formatMarket()).toBe('UK');
});

it('signing out goes back to UK', async () => {
  const view = await render(<ProfileProvider><Guard /></ProfileProvider>);
  await screen.findByTestId('screen');
  expect(formatMarket()).toBe('US');
  mockSession = null;
  await view.rerender(<ProfileProvider><Guard /></ProfileProvider>);
  await waitFor(() => expect(formatMarket()).toBe('UK'));
});
