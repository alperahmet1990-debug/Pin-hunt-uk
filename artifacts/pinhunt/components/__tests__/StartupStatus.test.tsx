import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { SPINNER_DELAY_MS, StartupLoading, StartupUnreachable } from '../StartupStatus';
import { useStartupState } from '../../hooks/useStartupState';

// #892: what AuthGuard shows before it can route. Never an empty screen.

let mockAuth = { loading: false, startupFailed: false, retryStartup: jest.fn() };
let mockProfile = { loading: false, loadTimedOut: false, refreshProfile: jest.fn(async () => {}) };
jest.mock('@/context/AuthContext', () => ({ useAuth: () => mockAuth }));
jest.mock('@/context/ProfileContext', () => ({ useProfile: () => mockProfile }));

let state: ReturnType<typeof useStartupState>;
function Grab() {
  state = useStartupState();
  return null;
}

beforeEach(() => {
  mockAuth = { loading: false, startupFailed: false, retryStartup: jest.fn() };
  mockProfile = { loading: false, loadTimedOut: false, refreshProfile: jest.fn(async () => {}) };
});

describe('useStartupState', () => {
  it('is loading while the session or the profile is checked', async () => {
    mockAuth.loading = true;
    await render(<Grab />);
    expect(state.status).toBe('loading');
    mockAuth.loading = false;
    mockProfile.loading = true;
    await render(<Grab />);
    expect(state.status).toBe('loading');
  });

  it('is ready once both are known', async () => {
    await render(<Grab />);
    expect(state.status).toBe('ready');
  });

  it('retries the session check when that failed', async () => {
    mockAuth = { ...mockAuth, loading: true, startupFailed: true };
    await render(<Grab />);
    expect(state.status).toBe('unreachable');
    if (state.status === 'unreachable') state.retry();
    expect(mockAuth.retryStartup).toHaveBeenCalled();
    expect(mockProfile.refreshProfile).not.toHaveBeenCalled();
  });

  it('reloads the profile when that timed out', async () => {
    mockProfile = { ...mockProfile, loadTimedOut: true };
    await render(<Grab />);
    expect(state.status).toBe('unreachable');
    if (state.status === 'unreachable') state.retry();
    expect(mockProfile.refreshProfile).toHaveBeenCalled();
  });
});

describe('StartupLoading', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('shows a spinner only if start-up is slow', async () => {
    await render(<StartupLoading />);
    expect(screen.getByTestId('startup-loading')).toBeTruthy();
    expect(screen.queryByTestId('startup-spinner')).toBeNull();
    await act(async () => { jest.advanceTimersByTime(SPINNER_DELAY_MS); });
    expect(screen.getByTestId('startup-spinner')).toBeTruthy();
  });
});

describe('StartupUnreachable', () => {
  it('says PinHunt cannot be reached and offers Try again', async () => {
    const onRetry = jest.fn();
    await render(<StartupUnreachable onRetry={onRetry} />);
    expect(screen.getByText("Can't reach PinHunt")).toBeTruthy();
    fireEvent.press(screen.getByText('Try again'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
