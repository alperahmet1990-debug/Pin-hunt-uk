/**
 * Push notifications, app side (#35): permission is never asked at launch,
 * only once after a first message or trade; the token is registered with the
 * API; a tap opens the right screen; sign-out removes the device.
 */
import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { ASKED_KEY, askOnce, forgetDevice, LAST_USER_KEY, PUSH_REQUEST_TIMEOUT_MS, pushRoute, registerIfAllowed, TOKEN_KEY } from '@/lib/pushNotifications';

const mockPush = jest.fn();
let mockNavKey: string | undefined = 'root';
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useRootNavigationState: () => (mockNavKey ? { key: mockNavKey } : undefined),
}));

let mockLoading = false;
let mockSession: { access_token: string; user: { id: string } } | null = null;
let mockIsAdmin = false;
jest.mock('@/context/ProfileContext', () => ({
  useProfile: () => ({ profile: { isAdmin: mockIsAdmin }, loading: false }),
}));
jest.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ session: mockSession, loading: mockLoading }),
}));

import { PushNotificationsHandler } from '@/components/PushNotificationsHandler';

const N = Notifications as unknown as typeof Notifications & { __tap: (data: unknown) => void };
const TOKEN = 'ExponentPushToken[testtesttesttesttestte]';
const push = () => (globalThis as unknown as { __push: Record<string, unknown> }).__push;
const fetchMock = jest.fn();
const perm = () => Notifications.getPermissionsAsync as unknown as jest.Mock;

beforeEach(async () => {
  jest.clearAllMocks();
  (globalThis as unknown as { __push: Record<string, unknown> }).__push = {};
  await AsyncStorage.clear();
  fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200, json: async () => ({ registered: true }) });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  mockSession = null;
  mockLoading = false;
  mockIsAdmin = false;
  mockNavKey = 'root';
  perm().mockReset().mockResolvedValue({ granted: false, canAskAgain: true, status: 'undetermined' });
});

const granted = { granted: true, canAskAgain: true, status: 'granted' };
const undetermined = { granted: false, canAskAgain: true, status: 'undetermined' };

describe('pushRoute: where a tap opens', () => {
  it('a message opens its chat, a trade its trade, an admin alert its lane', () => {
    expect(pushRoute({ conversationId: 'c0ffee00-0000-4000-8000-000000000001', kind: 'message' }))
      .toBe('/community/chat/c0ffee00-0000-4000-8000-000000000001');
    expect(pushRoute({ tradeId: 't-1', kind: 'trade' })).toBe('/trade/t-1');
    expect(pushRoute({ wallPhotoId: 'p-1', kind: 'wall' })).toBe('/wall/p-1');
    expect(pushRoute({ screen: 'admin-review', lane: 'board_photos' }))
      .toEqual({ pathname: '/admin/review-run', params: { lane: 'board_photos' } });
    expect(pushRoute({ screen: 'admin-review' })).toBe('/admin/review-hub');
  });

  it('ignores anything it does not recognise or that is not an id', () => {
    expect(pushRoute(null)).toBeNull();
    expect(pushRoute({})).toBeNull();
    expect(pushRoute({ conversationId: '../../admin' })).toBeNull();
    expect(pushRoute({ tradeId: 42 })).toBeNull();
    expect(pushRoute({ wallPhotoId: 'a/b' })).toBeNull();
    expect(pushRoute({ screen: 'admin-review', lane: 'nope' })).toBe('/admin/review-hub');
    expect(pushRoute({ screen: 'settings' })).toBeNull();
  });
});

describe('askOnce: the permission prompt', () => {
  it('asks the first time, then registers the token with the API', async () => {
    push().answer = granted;
    perm()
      .mockResolvedValueOnce(undetermined)
      .mockResolvedValue(granted) as never;
    expect(await askOnce('access-1')).toBe(true);
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/push\/tokens$/);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer access-1');
    expect(JSON.parse(init.body)).toEqual({ token: TOKEN, platform: 'ios' });
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it('never asks twice, whatever the answer was', async () => {
    perm().mockResolvedValue(undetermined) as never;
    push().answer = { granted: false, canAskAgain: true, status: 'denied' };
    expect(await askOnce('access-1')).toBe(false);
    expect(await askOnce('access-1')).toBe(false);
    expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('after the first answer, sending more messages never re-registers', async () => {
    push().answer = granted;
    perm().mockResolvedValueOnce(undetermined).mockResolvedValue(granted) as never;
    expect(await askOnce('access-1')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await askOnce('access-1')).toBe(false);
    expect(await askOnce('access-1')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not ask when the phone will not show the prompt again', async () => {
    perm().mockResolvedValue({ granted: false, canAskAgain: false, status: 'denied' }) as never;
    expect(await askOnce('access-1')).toBe(false);
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(ASKED_KEY)).toBe('1');
  });

  it('signed out: nothing at all', async () => {
    expect(await askOnce(undefined)).toBe(false);
    expect(Notifications.getPermissionsAsync).not.toHaveBeenCalled();
  });

  it('a failed registration is not an error the collector sees', async () => {
    perm().mockResolvedValue(granted) as never;
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(askOnce('access-1')).resolves.toBe(false);
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBeNull();
  });
});

describe('registerIfAllowed and forgetDevice', () => {
  it('without permission, no token is read and nothing is sent', async () => {
    perm().mockResolvedValue(undetermined) as never;
    expect(await registerIfAllowed('access-1')).toBe(false);
    expect(Notifications.getExpoPushTokenAsync).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sign-out removes this device from the account', async () => {
    await AsyncStorage.setItem(TOKEN_KEY, TOKEN);
    await forgetDevice('access-1');
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/push\/tokens$/);
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(init.body)).toEqual({ token: TOKEN });
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('a failed removal stops delivery on the phone itself', async () => {
    await AsyncStorage.setItem(TOKEN_KEY, TOKEN);
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({}) });
    await forgetDevice('access-1');
    expect(fetchMock.mock.calls[0][1].method).toBe('DELETE');
    expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('a successful removal leaves the phone registered with the OS', async () => {
    await AsyncStorage.setItem(TOKEN_KEY, TOKEN);
    await forgetDevice('access-1');
    expect(Notifications.unregisterForNotificationsAsync).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('signing out while a registration is in flight takes the token off that account', async () => {
    perm().mockResolvedValue(granted) as never;
    let finishPost: (v: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((r) => { finishPost = r; }));
    const registering = registerIfAllowed('access-1');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await forgetDevice('access-1'); // nothing saved yet: no DELETE from here
    finishPost({ ok: true, status: 200, json: async () => ({}) });
    expect(await registering).toBe(false);
    expect(fetchMock.mock.calls.map((c) => c[1].method)).toEqual(['POST', 'DELETE']);
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBe('Bearer access-1');
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('sign-out with no registered device sends nothing, and never throws', async () => {
    await forgetDevice('access-1');
    expect(fetchMock).not.toHaveBeenCalled();
    await AsyncStorage.setItem(TOKEN_KEY, TOKEN);
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(forgetDevice('access-1')).resolves.toBeUndefined();
  });
});

describe('PushNotificationsHandler', () => {
  it('never asks for permission at launch', async () => {
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    perm().mockResolvedValue(undetermined) as never;
    await render(<PushNotificationsHandler />);
    await waitFor(() => expect(Notifications.getPermissionsAsync).toHaveBeenCalled());
    expect(Notifications.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('registers on sign-in when permission was already given', async () => {
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    perm().mockResolvedValue(granted) as never;
    await render(<PushNotificationsHandler />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
  });

  it('a tap opens the conversation', async () => {
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    await render(<PushNotificationsHandler />);
    await act(async () => N.__tap({ conversationId: 'conv-9', kind: 'message' }));
    expect(mockPush).toHaveBeenCalledWith('/community/chat/conv-9');
  });

  it('the tap that launched the app opens its trade, once', async () => {
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    push().launch = { notification: { request: { content: { data: { tradeId: 'tr-1' } } } } };
    const { rerender } = await render(<PushNotificationsHandler />);
    await act(async () => { await rerender(<PushNotificationsHandler />); });
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/trade/tr-1');
  });

  it('a tap that arrives after one account signs out never opens for a different account', async () => {
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    const { rerender } = await render(<PushNotificationsHandler />);
    mockSession = null;
    await act(async () => { await rerender(<PushNotificationsHandler />); });
    await act(async () => N.__tap({ tradeId: 'tr-3' }));
    mockSession = { access_token: 'access-2', user: { id: 'u2' } };
    await act(async () => { await rerender(<PushNotificationsHandler />); });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('while the session is still being restored, nothing is released', async () => {
    await AsyncStorage.setItem(TOKEN_KEY, TOKEN);
    mockLoading = true;
    const { rerender } = await render(<PushNotificationsHandler />);
    await act(async () => { await Promise.resolve(); });
    expect(Notifications.unregisterForNotificationsAsync).not.toHaveBeenCalled();
    // The session comes back: the phone stays registered.
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    mockLoading = false;
    await act(async () => { await rerender(<PushNotificationsHandler />); });
    expect(Notifications.unregisterForNotificationsAsync).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it('a session that ended without signing out: the token left behind is released', async () => {
    await AsyncStorage.setItem(TOKEN_KEY, TOKEN);
    await render(<PushNotificationsHandler />);
    await waitFor(() => expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1));
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a tap that launches the app signed out opens only for the account last signed in', async () => {
    await AsyncStorage.setItem(LAST_USER_KEY, 'u1');
    push().launch = { notification: { request: { content: { data: { tradeId: 'tr-5' } } } } };
    const { rerender } = await render(<PushNotificationsHandler />);
    mockSession = { access_token: 'access-2', user: { id: 'u2' } };
    await act(async () => { await rerender(<PushNotificationsHandler />); });
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('the same account signing back in still opens it', async () => {
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    const { rerender } = await render(<PushNotificationsHandler />);
    mockSession = null;
    await act(async () => { await rerender(<PushNotificationsHandler />); });
    await act(async () => N.__tap({ tradeId: 'tr-4' }));
    mockSession = { access_token: 'access-1b', user: { id: 'u1' } };
    await act(async () => { await rerender(<PushNotificationsHandler />); });
    expect(mockPush).toHaveBeenCalledWith('/trade/tr-4');
  });

  it('a tap before sign-in waits until its account is signed in', async () => {
    await AsyncStorage.setItem(LAST_USER_KEY, 'u1');
    const { rerender } = await render(<PushNotificationsHandler />);
    await act(async () => N.__tap({ tradeId: 'tr-2' }));
    expect(mockPush).not.toHaveBeenCalled();
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    await act(async () => { await rerender(<PushNotificationsHandler />); });
    expect(mockPush).toHaveBeenCalledWith('/trade/tr-2');
  });

  it('a tap with no known account is dropped, not opened for whoever signs in', async () => {
    const { rerender } = await render(<PushNotificationsHandler />);
    await act(async () => N.__tap({ tradeId: 'tr-3' }));
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    await act(async () => { await rerender(<PushNotificationsHandler />); });
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe('late sign-out and unsaved registration', () => {
  it('a sign-out that finishes after the next account signed in leaves the phone alone', async () => {
    await AsyncStorage.setItem(TOKEN_KEY, TOKEN);
    perm().mockResolvedValue(granted) as never;
    let finishDelete: (v: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((r) => { finishDelete = r; }));
    const signingOut = forgetDevice('access-1');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const registering = registerIfAllowed('access-2'); // the next account
    finishDelete({ ok: false, status: 503, json: async () => ({}) });
    await signingOut;
    await registering;
    expect(Notifications.unregisterForNotificationsAsync).not.toHaveBeenCalled();
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it('registered on the server but not saved on the phone: the registration is undone', async () => {
    perm().mockResolvedValue(granted) as never;
    (AsyncStorage.setItem as jest.Mock).mockImplementationOnce(() => Promise.reject(new Error('disk full')));
    expect(await registerIfAllowed('access-1')).toBe(false);
    expect(fetchMock.mock.calls.map((c) => c[1].method)).toEqual(['POST', 'DELETE']);
  });

  it('a stalled registration is given up after the time limit, and undone', async () => {
    perm().mockResolvedValue(granted) as never;
    jest.useFakeTimers();
    try {
      fetchMock.mockImplementationOnce((_u: string, init: { signal: AbortSignal }) => new Promise((_r, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      }));
      const registering = registerIfAllowed('access-1');
      await jest.advanceTimersByTimeAsync(PUSH_REQUEST_TIMEOUT_MS + 10);
      expect(await registering).toBe(false);
      expect(fetchMock.mock.calls.map((c) => c[1].method)).toEqual(['POST', 'DELETE']);
      expect(fetchMock.mock.calls[0][1].signal).toBeDefined();
      expect(fetchMock.mock.calls[1][1].signal).toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('signed out mid-registration and the undo is refused: the phone stops delivery itself', async () => {
    perm().mockResolvedValue(granted) as never;
    let finishPost: (v: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((r) => { finishPost = r; }));
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) }); // the undo
    const registering = registerIfAllowed('access-1');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await forgetDevice('access-1');
    finishPost({ ok: true, status: 200, json: async () => ({}) });
    expect(await registering).toBe(false);
    expect(fetchMock.mock.calls.map((c) => c[1].method)).toEqual(['POST', 'DELETE']);
    expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(await AsyncStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('the POST may have landed and the undo fails too: the phone stops delivery itself', async () => {
    perm().mockResolvedValue(granted) as never;
    fetchMock.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({}) });
    expect(await registerIfAllowed('access-1')).toBe(false);
    expect(fetchMock.mock.calls.map((c) => c[1].method)).toEqual(['POST', 'DELETE']);
    expect(Notifications.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
  });

  it('a refused undo leaves the phone alone if a newer sign-in has taken it', async () => {
    perm().mockResolvedValue(granted) as never;
    let finishPost: (v: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise((r) => { finishPost = r; }));
    fetchMock.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) }); // the undo
    const registering = registerIfAllowed('access-1');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await forgetDevice('access-1');
    const next = registerIfAllowed('access-2'); // the next account signs in
    finishPost({ ok: true, status: 200, json: async () => ({}) });
    await registering;
    await next;
    expect(Notifications.unregisterForNotificationsAsync).not.toHaveBeenCalled();
  });
});

describe('admin taps', () => {
  it('an admin-review push opens the lane for an admin', async () => {
    mockIsAdmin = true;
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    await render(<PushNotificationsHandler />);
    await act(async () => N.__tap({ screen: 'admin-review', lane: 'board_photos' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/admin/review-run', params: { lane: 'board_photos' } });
  });

  it('is ignored for anyone else; their other taps still open', async () => {
    mockSession = { access_token: 'access-1', user: { id: 'u1' } };
    await render(<PushNotificationsHandler />);
    await act(async () => N.__tap({ screen: 'admin-review', lane: 'board_photos' }));
    await act(async () => N.__tap({ screen: 'admin-review' }));
    expect(mockPush).not.toHaveBeenCalled();
    await act(async () => N.__tap({ tradeId: 'tr-1' }));
    expect(mockPush).toHaveBeenCalledWith('/trade/tr-1');
  });
});
