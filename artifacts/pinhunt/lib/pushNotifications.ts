/**
 * Push notifications, app side (#35). The server side is #34: it queues a
 * push for a new message, a trade step, or an admin alert (#930), and sends
 * it to every device registered with POST /api/push/tokens.
 *
 * Here:
 *  - permission is never asked at launch, only after the collector's first
 *    message or trade proposal (askOnce), and only once per device;
 *  - if permission is already granted, the device is registered on sign-in;
 *  - signing out removes this device's token, so the next person to use the
 *    phone doesn't get the last account's messages;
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
  if (d.screen === 'admin-review') {
    const lane = LANES.find((l) => l === d.lane);
    return (lane ? { pathname: '/admin/review-run', params: { lane } } : '/admin/review-hub') as Href;
  }
  return null;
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

/**
 * Registers this device for the signed-in account if permission is granted.
 * Never asks. Returns whether a token was saved.
 */
export async function registerIfAllowed(accessToken: string | undefined): Promise<boolean> {
  if (!accessToken || !pushSupported()) return false;
  try {
    const perm = await Notifications.getPermissionsAsync();
    if (!perm.granted) return false;
    await ensureAndroidChannel();
    const token = await deviceToken();
    if (!token) return false;
    const res = await fetch(`${API_BASE}/push/tokens`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, platform: Platform.OS }),
    });
    if (!res.ok) return false;
    await AsyncStorage.setItem(TOKEN_KEY, token);
    return true;
  } catch {
    // Retried on the next sign-in or app start; push is never in the way.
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
    if (await AsyncStorage.getItem(ASKED_KEY)) return registerIfAllowed(accessToken);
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

/** On sign-out: removes this device's token from the account. */
export async function forgetDevice(accessToken: string | undefined): Promise<void> {
  try {
    const token = await AsyncStorage.getItem(TOKEN_KEY);
    if (!token) return;
    await AsyncStorage.removeItem(TOKEN_KEY);
    if (!accessToken) return;
    await fetch(`${API_BASE}/push/tokens`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
  } catch {
    // Signing out must never fail because of this.
  }
}
