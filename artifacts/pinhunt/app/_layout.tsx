import React, { useEffect, useRef } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { ToastProvider, ToastHost } from '@/components/ui/Toast';
import { SetCompleteWatcher } from '@/components/SetCompleteWatcher';
import { PushNotificationsHandler } from '@/components/PushNotificationsHandler';
import { ClientRequirementsGate } from '@/components/ClientRequirementsGate';
import { CollectionProvider } from '@/context/CollectionContext';
import { BoardsProvider } from '@/context/BoardsContext';
import { PinCatalogueProvider } from '@/context/PinCatalogueContext';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { ProfileProvider, useProfile } from '@/context/ProfileContext';
import { SubmissionNotificationsProvider } from '@/context/SubmissionNotificationsContext';
import { UnreadMessagesProvider } from '@/context/UnreadMessagesContext';
import { BlockedUsersProvider } from '@/context/BlockedUsersContext';
import { resolveGuardTarget } from '@/utils/recoveryLink';
import { stackHeaderOptions } from '@/utils/stackHeader';
import { useColors } from '@/hooks/useColors';
import { useStartupState } from '@/hooks/useStartupState';
import { StartupLoading, StartupUnreachable } from '@/components/StartupStatus';
import { pruneOldBannerDismissals } from '@/utils/tradeBannerDismissals';
import {
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
  useFonts,
} from '@expo-google-fonts/inter';
import { Stack, useRouter, useSegments } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';

SplashScreen.preventAutoHideAsync();
// The launch splash follows the system light/dark mode in Storybook's
// background colours (app.json). A short fade eases the hand-off into a
// non-default theme, which the splash cannot know before JS runs (#894).
// iOS only; Android ignores `fade`.
SplashScreen.setOptions({ fade: true, duration: 300 });

const queryClient = new QueryClient();

// ─── Auth + profile guard ─────────────────────────────────────────────────────
// Watches session and profile state, redirecting as needed:
//   • No session → /(auth)/login
//   • Session + age declined → /not-eligible (and Delete account) only (LP-8)
//   • Session + age not confirmed → /confirm-age (LP-8)
//   • Session + no username → /complete-profile
//   • Session + username → /(tabs) (if still in auth group)
//   • Recovery session → /(auth)/update-password only, until the password is set
function AuthGuard({ children }: { children: React.ReactNode }) {
  const { session, isRecovery } = useAuth();
  const { needsUsername, needsAgeConfirmation, ageDeclined } = useProfile();
  const startup = useStartupState();
  const segments = useSegments();
  const router = useRouter();
  const pendingRedirect = useRef<string | null>(null);

  // Route only once the session and profile are known (#892).
  const loading = startup.status !== 'ready';

  useEffect(() => {
    if (loading) return;

    const target = resolveGuardTarget({
      hasSession: !!session,
      isRecovery,
      needsUsername,
      needsAgeConfirmation,
      ageDeclined,
      segments,
    });

    if (!target) {
      pendingRedirect.current = null;
      return;
    }

    // Auth and profile state can update more than once before the route's
    // segments catch up. Avoid dispatching the same REPLACE action twice:
    // the duplicate would reach the newly-mounted child navigator and show a
    // development warning even though the first redirect succeeded.
    if (pendingRedirect.current !== target) {
      pendingRedirect.current = target;
      router.replace(target);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, isRecovery, loading, needsUsername, needsAgeConfirmation, ageDeclined, segments]);

  if (startup.status === 'unreachable') return <StartupUnreachable onRetry={startup.retry} />;
  if (startup.status === 'loading') return <StartupLoading />;

  return <>{children}</>;
}

// ─── Navigation ───────────────────────────────────────────────────────────────
function RootLayoutNav() {
  // Headers follow the in-app Appearance (#262).
  const colors = useColors();
  return (
    <Stack screenOptions={stackHeaderOptions(colors)}>
      <Stack.Screen name="(auth)" options={{ headerShown: false }} />
      <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
      <Stack.Screen name="complete-profile" options={{ headerShown: false }} />
      <Stack.Screen name="confirm-age" options={{ headerShown: false, gestureEnabled: false }} />
      <Stack.Screen name="not-eligible" options={{ headerShown: false, gestureEnabled: false }} />
      <Stack.Screen name="search" options={{ headerShown: false, animation: 'fade' }} />
      <Stack.Screen name="edit-profile" options={{ title: 'Edit Profile' }} />
      <Stack.Screen name="find-collectors" options={{ title: 'Find Collectors' }} />
      <Stack.Screen name="collector/[username]" options={{ title: 'Collector' }} />
      <Stack.Screen name="pin/[id]" options={{ title: 'Pin Detail' }} />
      <Stack.Screen name="board/[id]" options={{ title: 'Board' }} />
      <Stack.Screen name="wall/new" options={{ title: 'Add to your wall' }} />
      <Stack.Screen name="wall/activity" options={{ title: 'Wall activity' }} />
      <Stack.Screen name="wall/[id]" options={{ title: 'Photo' }} />
      <Stack.Screen name="board-scan-preview" options={{ title: "Board scan (preview)" }} />
      <Stack.Screen name="board-scan/index" options={{ title: 'Scan a board' }} />
      <Stack.Screen name="board-scan/[id]" options={{ title: 'Your board' }} />
      <Stack.Screen name="places/index" options={{ title: 'Where your pins live' }} />
      <Stack.Screen name="places/[id]" options={{ title: 'Place' }} />
      <Stack.Screen name="places/home" options={{ title: 'Find them a home' }} />
      <Stack.Screen name="sell/[pinId]" options={{ title: 'List for Sale' }} />
      <Stack.Screen name="my-listings" options={{ title: 'My Listings' }} />
      <Stack.Screen name="about" options={{ title: 'About PinHunt' }} />
      <Stack.Screen name="delete-account" options={{ title: 'Delete Account' }} />
      <Stack.Screen name="trading-safely" options={{ title: 'Trading safely' }} />
      <Stack.Screen name="legal/[doc]" options={{ title: 'Legal' }} />
      <Stack.Screen name="add-pin" options={{ title: 'Add Pin' }} />
      <Stack.Screen name="my-submissions" options={{ title: 'My Submissions' }} />
      <Stack.Screen name="my-trades" options={{ title: 'Trades' }} />
      <Stack.Screen name="submission/[id]" options={{ title: 'Submission' }} />
      <Stack.Screen name="edit-submission/[id]" options={{ title: 'Edit Submission' }} />
      <Stack.Screen name="catalogue" options={{ title: 'Catalogue' }} />
      <Stack.Screen name="browse-catalogue" options={{ title: 'Catalogue' }} />
      <Stack.Screen name="scan-pick" options={{ headerShown: false, presentation: 'fullScreenModal' }} />
      <Stack.Screen name="new-pins" options={{ title: 'New in the catalogue' }} />
      <Stack.Screen name="traders/[pinId]" options={{ title: 'Traders' }} />
      <Stack.Screen name="trade/[id]" options={{ title: 'Trade' }} />
      {/* Collectors Nearby (task #5) */}
      <Stack.Screen name="nearby" options={{ title: 'Collectors Nearby' }} />
      {/* Community (task #3) */}
      <Stack.Screen name="community/post/[id]" options={{ title: 'Post' }} />
      <Stack.Screen name="community/create-post" options={{ title: 'New Post' }} />
      <Stack.Screen name="community/conversations" options={{ title: 'Messages' }} />
      <Stack.Screen name="community/chat/[id]" options={{ title: 'Chat' }} />
      <Stack.Screen name="community/start-conversation" options={{ title: 'New Message' }} />
      {/* Admin area — nested Stack with its own layout guard */}
      <Stack.Screen name="admin" options={{ headerShown: false }} />
    </Stack>
  );
}

// ─── Root layout ──────────────────────────────────────────────────────────────
export default function RootLayout() {
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
  });

  useEffect(() => {
    if (fontsLoaded || fontError) {
      SplashScreen.hideAsync();
    }
  }, [fontsLoaded, fontError]);

  // One-off storage housekeeping: prune stale trade-banner dismissal keys.
  useEffect(() => {
    pruneOldBannerDismissals();
  }, []);

  if (!fontsLoaded && !fontError) return null;

  return (
    <SafeAreaProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <ProfileProvider>
              <PinCatalogueProvider>
                <CollectionProvider>
                  <BoardsProvider>
                    <SubmissionNotificationsProvider>
                      <UnreadMessagesProvider>
                      <GestureHandlerRootView style={{ flex: 1 }}>
                        <KeyboardProvider>
                          {/* Innermost on purpose: no existing provider moves (see CLAUDE.md). */}
                          <ToastProvider>
                            {/* Also innermost (B-P0-05b, #17): only needs the session. */}
                            <BlockedUsersProvider>
                              {/* Outside AuthGuard so it also works signed out (#1099). */}
                              <ClientRequirementsGate>
                                <AuthGuard>
                                  <RootLayoutNav />
                                  <PushNotificationsHandler />
                                </AuthGuard>
                              </ClientRequirementsGate>
                              <ToastHost />
                              <SetCompleteWatcher />
                            </BlockedUsersProvider>
                          </ToastProvider>
                        </KeyboardProvider>
                      </GestureHandlerRootView>
                      </UnreadMessagesProvider>
                    </SubmissionNotificationsProvider>
                  </BoardsProvider>
                </CollectionProvider>
              </PinCatalogueProvider>
            </ProfileProvider>
          </AuthProvider>
        </QueryClientProvider>
      </ErrorBoundary>
    </SafeAreaProvider>
  );
}
