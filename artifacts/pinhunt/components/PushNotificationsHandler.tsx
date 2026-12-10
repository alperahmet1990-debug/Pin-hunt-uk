/**
 * Push notifications in the running app (#35). Renders nothing.
 *  - Registers this device when someone signs in, if permission was already
 *    given (never asks: see usePushPrompt).
 *  - Tapping a notification opens its conversation, trade or review lane,
 *    including one that launched the app. A tap before anyone is signed in
 *    waits until they are, but is dropped if a different account signs in
 *    than the one last signed in when it arrived.
 * Mounted inside AuthGuard, so start-up checks are done before it routes.
 */
import { useCallback, useEffect, useRef } from 'react';
import * as Notifications from 'expo-notifications';
import { useRootNavigationState, useRouter, type Href } from 'expo-router';
import { useAuth } from '@/context/AuthContext';
import { pushRoute, pushSupported, registerIfAllowed } from '@/lib/pushNotifications';

// A push that arrives while the app is open still shows as a banner.
if (pushSupported()) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

export function PushNotificationsHandler() {
  const { session } = useAuth();
  const router = useRouter();
  const navReady = !!useRootNavigationState()?.key;
  const userId = session?.user?.id;
  const accessToken = useRef(session?.access_token);
  accessToken.current = session?.access_token;
  const pending = useRef<{ route: Href; forUser: string | null } | null>(null);
  // The last account signed in on this device, kept through a sign-out.
  const lastUser = useRef<string | null>(userId ?? null);
  if (userId) lastUser.current = userId;
  const canOpen = !!userId && navReady;
  const canOpenRef = useRef(canOpen);
  canOpenRef.current = canOpen;

  // A new sign-in (not every token refresh) registers this device.
  useEffect(() => {
    if (userId) void registerIfAllowed(accessToken.current);
  }, [userId]);

  const open = useCallback((data: unknown) => {
    const route = pushRoute(data);
    if (!route) return;
    if (canOpenRef.current) router.push(route);
    else pending.current = { route, forUser: lastUser.current };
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
    // Meant for another account: don't open it for this one.
    if (forUser && forUser !== userId) return;
    router.push(route);
  }, [canOpen, router, userId]);

  return null;
}
