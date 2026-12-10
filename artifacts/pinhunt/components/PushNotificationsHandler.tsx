/**
 * Push notifications in the running app (#35). Renders nothing.
 *  - Registers this device when someone signs in, if permission was already
 *    given (never asks: see usePushPrompt).
 *  - Tapping a notification opens its conversation, trade or review lane,
 *    including one that launched the app. A tap before anyone is signed in
 *    waits until they are, but is dropped if a different account signs in
 *    than the one last signed in on this device (kept across restarts).
 *  - While nobody is signed in, a push arriving in the app isn't shown, and
 *    a token left registered (a session that ended without signing out) is
 *    released on the device.
 * Mounted inside AuthGuard, so start-up checks are done before it routes.
 */
import { useCallback, useEffect, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { useRootNavigationState, useRouter, type Href } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { useProfile } from '@/context/ProfileContext';
import { isAdminRoute, LAST_USER_KEY, pushRoute, pushSupported, registerIfAllowed, releaseDevice, TOKEN_KEY } from '@/lib/pushNotifications';

/** Whether someone is signed in, for the in-app banner below. */
let signedIn = false;

// A push that arrives while the app is open still shows as a banner.
if (pushSupported()) {
  Notifications.setNotificationHandler({
    // Signed out: an in-app push isn't shown (it was for the last account).
    handleNotification: async () => ({
      shouldShowBanner: signedIn,
      shouldShowList: signedIn,
      shouldPlaySound: signedIn,
      shouldSetBadge: false,
    }),
  });
}

export function PushNotificationsHandler() {
  const { session, loading } = useAuth();
  const { profile, loading: profileLoading } = useProfile();
  // Admin screens open from a push only for an admin (the screens and their
  // API check the role too).
  const isAdmin = !!profile?.isAdmin;
  const isAdminRef = useRef(isAdmin);
  isAdminRef.current = isAdmin;
  const router = useRouter();
  const navReady = !!useRootNavigationState()?.key;
  const userId = session?.user?.id;
  const accessToken = useRef(session?.access_token);
  accessToken.current = session?.access_token;
  const pending = useRef<{ route: Href; forUser: string | null } | null>(null);
  // The last account signed in on this device, kept through a sign-out.
  const lastUser = useRef<string | null>(userId ?? null);
  if (userId) lastUser.current = userId;
  signedIn = !!userId;
  // The account signed in before this app start, read once before any write.
  const storedLast = useRef<Promise<string | null> | null>(null);
  if (!storedLast.current) storedLast.current = AsyncStorage.getItem(LAST_USER_KEY).catch(() => null);
  const canOpen = !!userId && navReady && !profileLoading;
  const canOpenRef = useRef(canOpen);
  canOpenRef.current = canOpen;

  // A new sign-in (not every token refresh) registers this device.
  useEffect(() => {
    if (userId) {
      void AsyncStorage.setItem(LAST_USER_KEY, userId).catch(() => {});
      void registerIfAllowed(accessToken.current);
    } else if (!loading && pushSupported()) {
      // Nobody signed in, but a token is still registered: release it here.
      void AsyncStorage.getItem(TOKEN_KEY).then((t) => (t ? releaseDevice() : undefined)).catch(() => {});
    }
  }, [userId, loading]);

  const open = useCallback((data: unknown) => {
    const route = pushRoute(data);
    if (!route) return;
    if (canOpenRef.current) {
      if (!isAdminRoute(route) || isAdminRef.current) router.push(route);
    } else pending.current = { route, forUser: lastUser.current };
  }, [router]);

  useEffect(() => {
    if (!pushSupported()) return;
    // The tap that launched the app, read once.
    const launch = Notifications.getLastNotificationResponse();
    if (launch) {
      Notifications.clearLastNotificationResponse();
      open(launch.notification.request.content.data);
    }
    const sub = Notifications.addNotificationResponseReceivedListener((r) => open(r.notification.request.content.data));
    return () => sub.remove();
  }, [open]);

  useEffect(() => {
    if (!canOpen || !pending.current) return;
    const { route, forUser } = pending.current;
    pending.current = null;
    let active = true;
    void (async () => {
      // Meant for another account: don't open it for this one.
      const owner = forUser ?? (await storedLast.current);
      // No known owner: don't guess, drop it.
      if (active && owner && owner === userId && (!isAdminRoute(route) || isAdmin)) router.push(route);
    })();
    return () => { active = false; };
  }, [canOpen, router, userId, isAdmin]);

  return null;
}
