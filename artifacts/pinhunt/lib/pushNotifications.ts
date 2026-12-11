/**
 * Push notifications, app side (#35). The server side is #34: it queues a
 * push for a new message, a trade step, or an admin alert (#930), and sends
 * it to every device registered with POST /api/push/tokens.
 *
 * Here:
 *  - permission is never asked at launch, only after the collector's first
 *    message or trade proposal (askOnce), and only once per device;
 *  - if permission is already granted, the device is registered on sign-in
 *    and on each app start while signed in (PushNotificationsHandler);
 *  - signing out removes this device's token before the session ends, so the
 *    next person to use the phone doesn't get the last account's messages.
 *    If the server can't remove it (offline, too slow, no session), the phone
 *    stops push delivery itself (releaseDevice), so it never keeps showing
 *    the signed-out account's pushes; the next sign-in registers it again;
 *  - tapping a notification opens the conversation, trade or review lane
 *    (pushRoute), checking what the push says before using it.
 */
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import type { Href } from 'expo-router';
import { API_BASE } from '@/lib/apiBase';
import { isSupabaseConfigured, supabase } from '@/lib/supabase';
import type { LaneKey } from '@/lib/adminReview';

/** Set once the permission question has been asked on this device. */
export const ASKED_KEY = 'pinhunt.push.asked';
/** The token this device last registered, so sign-out can remove it. */
export const TOKEN_KEY = 'pinhunt.push.token';
/** The last account signed in on this device (a user id), for tap routing. */
export const LAST_USER_KEY = 'pinhunt.push.lastUser';

const LANES: readonly LaneKey[] = [
  'reported_content', 'trade_problems', 'seller_matches', 'contributed_photos',
  'board_photos', 'pin_submissions', 'catalogue_validation',
];

/** Ids from a push are only used in a route if they look like ids. */
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

/** Where tapping a push opens, or null if it says nothing this app knows. */
export function pushRoute(data: unknown): Href | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  const id = (v: unknown) => (typeof v === 'string' && ID_RE.test(v) ? v : null);
  const conversationId = id(d.conversationId);
  if (conversationId) return `/community/chat/${conversationId}` as Href;
  const tradeId = id(d.tradeId);
  if (tradeId) return `/trade/${tradeId}` as Href;
  const wallPhotoId = id(d.wallPhotoId);
  if (wallPhotoId) return `/wall/${wallPhotoId}` as Href;
  if (d.screen === 'admin-review') {
    const lane = LANES.find((l) => l === d.lane);
    return (lane ? { pathname: '/admin/review-run', params: { lane } } : '/admin/review-hub') as Href;
  }
  return null;
}

/** Whether a route opens an admin screen (opened from a push for admins only). */
export function isAdminRoute(route: Href): boolean {
  const path = typeof route === 'string' ? route : String((route as { pathname?: string }).pathname ?? '');
  return path.startsWith('/admin');
}

/** Push works on a phone build only: not on web. */
export const pushSupported = (): boolean => Platform.OS === 'ios' || Platform.OS === 'android';

async function deviceToken(): Promise<string | null> {
  const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
  try {
    const res = await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : undefined);
    return res.data || null;
  } catch {
    // Simulators and builds without push credentials have no token.
    return null;
  }
}

async function ensureAndroidChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  // The server sends on channel "default".
  await Notifications.setNotificationChannelAsync('default', {
    name: 'Messages and trades',
    importance: Notifications.AndroidImportance.HIGH,
  }).catch(() => {});
}

/** Bumped by every sign-out, so a registration that was in flight can tell. */
let signOuts = 0;
/** Bumped by every registration attempt, so a late sign-out can tell a new account is in. */
let signIns = 0;

/**
 * Registers this device for the signed-in account if permission is granted.
 * Never asks. Returns whether a token was saved.
 */
export async function registerIfAllowed(accessToken: string | undefined): Promise<boolean> {
  if (!accessToken || !pushSupported()) return false;
  signIns += 1;
  const mine = signIns;
  const started = signOuts;
  // Takes a registration back off the server; if the server won't confirm
  // (the session may already be revoked), stops delivery on the phone
  // instead, unless a newer sign-in has taken the device since.
  const undo = async (token: string) => {
    const removed = await removeOnServer(token, accessToken).catch(() => false);
    if (!removed && signIns === mine) await releaseDevice();
  };
  let posted: string | null = null;
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (!perm.granted) return false;
    await ensureAndroidChannel();
    const token = await deviceToken();
    if (!token) return false;
    // Set before sending: a request cut off by the time limit may still have
    // landed, so the catch below undoes it either way.
    posted = token;
    const res = await fetchWithin(`${API_BASE}/push/tokens`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, platform: Platform.OS }),
    });
    if (!res.ok) return false;
    if (signOuts !== started) {
      // Signed out while this was in flight: take the token off that account.
      await undo(token);
      return false;
    }
    await AsyncStorage.setItem(TOKEN_KEY, token);
    if (signOuts !== started) {
      // A sign-out landed while the token was being saved.
      await AsyncStorage.removeItem(TOKEN_KEY);
      await undo(token);
      return false;
    }
    return true;
  } catch {
    // Registered on the server but not saved here: undo it, so a later
    // sign-out isn't left with nothing to remove. Retried on the next
    // sign-in or app start; push is never in the way.
    if (posted) await undo(posted).catch(() => {});
    return false;
  }
}

/** The current session's access token, read when needed (it refreshes). */
export async function currentAccessToken(): Promise<string | undefined> {
  if (!isSupabaseConfigured) return undefined;
  try {
    return (await supabase.auth.getSession()).data.session?.access_token ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * After a first message or trade proposal: asks for permission once per
 * device (never again after an answer, either way), then registers.
 */
export async function askOnce(token?: string): Promise<boolean> {
  if (!pushSupported()) return false;
  try {
    const accessToken = token ?? (await currentAccessToken());
    if (!accessToken) return false;
    // Asked before: nothing to do. Registration on sign-in and app start is
    // PushNotificationsHandler's, so sending a message never re-registers.
    if (await AsyncStorage.getItem(ASKED_KEY)) return false;
    const perm = await Notifications.getPermissionsAsync();
    if (perm.granted) {
      await AsyncStorage.setItem(ASKED_KEY, '1');
      return registerIfAllowed(accessToken);
    }
    if (!perm.canAskAgain) {
      await AsyncStorage.setItem(ASKED_KEY, '1');
      return false;
    }
    await AsyncStorage.setItem(ASKED_KEY, '1');
    const answer = await Notifications.requestPermissionsAsync();
    return answer.granted ? registerIfAllowed(accessToken) : false;
  } catch {
    return false;
  }
}

/** A push-token request is given up after this long, so none hangs on a stalled network. */
export const PUSH_REQUEST_TIMEOUT_MS = 8000;

async function fetchWithin(url: string, init: RequestInit): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PUSH_REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function removeOnServer(token: string, accessToken: string): Promise<boolean> {
  try {
    const res = await fetchWithin(`${API_BASE}/push/tokens`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Stops push delivery on this device without the server: the push token stops
 * working (the server drops it at its next send), and the device forgets it.
 * The next sign-in with permission registers a new one. Never throws.
 */
export async function releaseDevice(): Promise<void> {
  try {
    if (pushSupported()) await Notifications.unregisterForNotificationsAsync();
  } catch {
    // Nothing more the device can do.
  }
  await AsyncStorage.removeItem(TOKEN_KEY).catch(() => {});
}

/**
 * On sign-out, before the session ends: removes this device's token from the
 * account, using a fresh access token (the one in context may have expired).
 * If the server can't confirm the removal, the device releases the token
 * itself, so it never goes on showing the signed-out account's pushes.
 * Never throws.
 */
export async function forgetDevice(accessToken: string | undefined): Promise<void> {
  signOuts += 1;
  const ins = signIns;
  // If another account has signed in since (this can finish late, after the
  // sign-out's time limit), the device now belongs to them: leave it alone.
  const stillSignedOut = () => signIns === ins;
  try {
    const token = await AsyncStorage.getItem(TOKEN_KEY);
    if (!token) return;
    const fresh = (await currentAccessToken()) ?? accessToken;
    if (fresh && (await removeOnServer(token, fresh))) {
      if (stillSignedOut()) await AsyncStorage.removeItem(TOKEN_KEY);
      return;
    }
    if (stillSignedOut()) await releaseDevice();
  } catch {
    if (stillSignedOut()) await releaseDevice();
  }
}
