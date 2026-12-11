import React from 'react';
import { Text, AppState, Linking, Platform } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { needsUpdate, noUpdateMessage, parseRequirements } from '../utils/clientRequirements';
import { CLIENT_API_LEVEL } from '../constants/clientApi';

let mockRpc: jest.Mock;
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: { rpc: (...args: unknown[]) => mockRpc(...args) },
}));
const mockUpdates = {
  isEnabled: true,
  checkForUpdateAsync: jest.fn(),
  fetchUpdateAsync: jest.fn(),
  reloadAsync: jest.fn(),
};
jest.mock('expo-updates', () => mockUpdates);

// Required after the mocks: an import would be hoisted above mockUpdates.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ClientRequirementsGate } = require('../components/ClientRequirementsGate') as typeof import('../components/ClientRequirementsGate');

const app = <ClientRequirementsGate><Text>the app</Text></ClientRequirementsGate>;
const row = (min_api_level: unknown, extra: Record<string, unknown> = {}) =>
  ({ data: [{ min_api_level, message: null, store_url: null, ...extra }], error: null });

beforeEach(() => {
  mockRpc = jest.fn();
  jest.clearAllMocks();
  mockUpdates.isEnabled = true;
});

describe('clientRequirements rules (#1099)', () => {
  it('parses a row and ignores odd values', () => {
    expect(parseRequirements([{ min_api_level: 3, message: ' Go ', store_url: 'https://x' }]))
      .toEqual({ minApiLevel: 3, message: 'Go', storeUrl: 'https://x' });
    expect(parseRequirements([{ min_api_level: 2, store_url: 'http://x' }])?.storeUrl).toBeNull();
    expect(parseRequirements([])).toBeNull();
    expect(parseRequirements(null)).toBeNull();
    expect(parseRequirements([{ min_api_level: 'abc' }])).toBeNull();
    expect(parseRequirements([{ min_api_level: 0 }])).toBeNull();
  });
  it('gates only above this build', () => {
    expect(needsUpdate(2, { minApiLevel: 2, message: null, storeUrl: null })).toBe(false);
    expect(needsUpdate(2, { minApiLevel: 3, message: null, storeUrl: null })).toBe(true);
    expect(needsUpdate(2, null)).toBe(false);
  });
  it('names the right store per platform', () => {
    expect(noUpdateMessage('ios')).toContain('the App Store');
    expect(noUpdateMessage('android')).toContain('Google Play');
  });
  it('this build is above the seeded minimum of 1', () => {
    expect(CLIENT_API_LEVEL).toBeGreaterThan(1);
  });
});

describe('ClientRequirementsGate (#1099)', () => {
  it('renders the app straight away and asks for this platform', async () => {
    mockRpc.mockResolvedValue(row(1));
    await render(app);
    expect(screen.getByText('the app')).toBeTruthy();
    await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('get_client_requirements', { p_platform: 'ios' }));
    expect(screen.getByText('the app')).toBeTruthy();
  });

  it('shows Update required below the minimum, with the server message', async () => {
    mockRpc.mockResolvedValue(row(CLIENT_API_LEVEL + 1, { message: 'Please update for trades' }));
    await render(app);
    await screen.findByTestId('update-required');
    expect(screen.getByText('Please update for trades')).toBeTruthy();
    expect(screen.queryByText('the app')).toBeNull();
  });

  it.each([
    ['a network error', () => Promise.reject(new Error('offline'))],
    ['a missing function (118 not applied)', () => Promise.resolve({ data: null, error: { code: 'PGRST202' } })],
    ['an empty reply', () => Promise.resolve({ data: [], error: null })],
  ])('never gates on %s', async (_name, reply) => {
    mockRpc.mockImplementation(reply);
    await render(app);
    await waitFor(() => expect(mockRpc).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.getByText('the app')).toBeTruthy();
  });

  it('re-checks on foreground, and a failed re-check keeps the gate', async () => {
    const listeners: ((s: string) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: (s: string) => void) => {
      listeners.push(fn);
      return { remove: jest.fn() };
    }) as never);
    mockRpc.mockResolvedValueOnce(row(1));
    await render(app);
    await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(1));
    mockRpc.mockResolvedValueOnce(row(CLIENT_API_LEVEL + 1));
    await act(async () => listeners.forEach((fn) => fn('active')));
    await screen.findByTestId('update-required');
    mockRpc.mockRejectedValueOnce(new Error('offline'));
    await act(async () => listeners.forEach((fn) => fn('active')));
    expect(screen.getByTestId('update-required')).toBeTruthy();
    // The server lowering the minimum lifts it.
    mockRpc.mockResolvedValueOnce(row(1));
    await act(async () => listeners.forEach((fn) => fn('active')));
    await screen.findByText('the app');
  });

  it('Update now installs an over-the-air update when one is available', async () => {
    mockRpc.mockResolvedValue(row(CLIENT_API_LEVEL + 1));
    mockUpdates.checkForUpdateAsync.mockResolvedValue({ isAvailable: true });
    await render(app);
    fireEvent.press(await screen.findByTestId('update-now'));
    await waitFor(() => expect(mockUpdates.reloadAsync).toHaveBeenCalled());
    expect(mockUpdates.fetchUpdateAsync).toHaveBeenCalled();
  });

  it('falls back to the store link, then says no update is available', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    mockRpc.mockResolvedValue(row(CLIENT_API_LEVEL + 1, { store_url: 'https://apps.apple.com/app/id1' }));
    mockUpdates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false });
    await render(app);
    fireEvent.press(await screen.findByTestId('update-now'));
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://apps.apple.com/app/id1'));

    open.mockRejectedValueOnce(new Error('no'));
    fireEvent.press(screen.getByTestId('update-now'));
    await screen.findByTestId('update-none');
    expect(screen.getByText('Try again')).toBeTruthy();
  });

  describe('on web', () => {
    const g = globalThis as unknown as { window?: { location?: { reload: jest.Mock } } };
    let savedWindow: unknown;
    beforeEach(() => {
      jest.replaceProperty(Platform, 'OS', 'web');
      savedWindow = g.window;
      g.window = { ...(g.window ?? {}), location: { reload: jest.fn() } } as typeof g.window;
    });
    afterEach(() => { g.window = savedWindow as typeof g.window; jest.restoreAllMocks(); });

    it('asks for the web row and reloads the page instead of an OTA update', async () => {
      mockRpc.mockResolvedValue(row(CLIENT_API_LEVEL + 1));
      await render(app);
      await waitFor(() => expect(mockRpc).toHaveBeenCalledWith('get_client_requirements', { p_platform: 'web' }));
      fireEvent.press(await screen.findByText('Reload PinHunt'));
      expect(g.window!.location!.reload).toHaveBeenCalled();
      expect(mockUpdates.checkForUpdateAsync).not.toHaveBeenCalled();
    });
  });
});
