/**
 * Admin layout — guards all /admin/* routes behind the is_admin DB flag.
 * Non-admins are immediately redirected back to the Profile tab.
 *
 * Catalogue-editing routes are additionally App Creator only (migration
 * 041): plain admins see a locked state there. The database and API server
 * enforce the same rule — this is just so admins don't hit failing saves.
 *
 * The Admin home is the first screen of this nested stack, so it gets no
 * native back button (#994). It shows a chevron that leaves Admin: back to
 * where it was opened from (Profile), or to the Profile tab when there is
 * no history (e.g. a deep link). The edge swipe still pops the root stack.
 */
import React, { useCallback, useEffect } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { Stack, useNavigation, useRouter, useSegments } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useMyAccess } from '@/hooks/useMyAccess';
import { useProfile } from '@/context/ProfileContext';
import { useAuth } from '@/context/AuthContext';
import { useColors } from '@/hooks/useColors';
import { IconButton } from '@/components/ui/Button';

// First path segment under /admin that only the App Creator may open.
const APP_CREATOR_ROUTES = new Set([
  'catalogue', 'pin', 'import', 'catalogue-validation', 'image-backfill',
  'ebay-image-dryrun', 'vision-test', 'research-review', 'bulk-images', 'board-scans', 'board-scan', 'ebay-photos',
]);

export default function AdminLayout() {
  const { profile, loading } = useProfile();
  const { session } = useAuth();
  const router = useRouter();
  // This layout's own navigation is the "admin" route in the root stack, so
  // canGoBack() here sees the history before Admin (the nested stack's first
  // screen has none of its own).
  const navigation = useNavigation();
  const colors = useColors();
  const segments = useSegments();
  const { isAppCreator, loading: accessLoading } = useMyAccess();
  const adminRoute = (segments as string[])[(segments as string[]).indexOf('admin') + 1];
  const creatorOnly = !!adminRoute && APP_CREATOR_ROUTES.has(adminRoute);

  useEffect(() => {
    if (loading) return;
    if (!session || !profile?.isAdmin) {
      router.replace('/(tabs)/profile');
    }
  }, [loading, session, profile, router]);

  const closeAdmin = useCallback(() => {
    if (navigation.canGoBack()) router.back();
    else router.replace('/(tabs)/profile');
  }, [navigation, router]);

  if (loading || (creatorOnly && accessLoading)) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.homeBackground }}>
        <ActivityIndicator color={colors.homeCoral} />
      </View>
    );
  }

  // Render null while redirect fires for non-admins
  if (!profile?.isAdmin) return null;

  if (creatorOnly && !isAppCreator) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24, backgroundColor: colors.homeBackground }}>
        <Stack.Screen options={{ title: 'Admin' }} />
        <Feather name="lock" size={28} color={colors.homeMuted} />
        <Text style={{ fontSize: 14, fontFamily: 'Inter_400Regular', textAlign: 'center', color: colors.homeMuted }}>
          Catalogue editing is limited to the App Creator.
        </Text>
      </View>
    );
  }

  return (
    <Stack screenOptions={{ headerBackTitle: 'Back' }}>
      <Stack.Screen
        name="index"
        options={{
          title: 'Admin',
          headerLeft: ({ tintColor }) => (
            <IconButton
              icon="chevron-left"
              iconSize={28}
              accessibilityLabel="Close Admin"
              color={typeof tintColor === 'string' ? tintColor : colors.homeInk}
              onPress={closeAdmin}
              testID="admin-close"
            />
          ),
        }}
      />
      <Stack.Screen name="submissions"  options={{ title: 'Submission Queue' }} />
      <Stack.Screen name="review/[id]"  options={{ title: 'Review Submission' }} />
      <Stack.Screen name="catalogue"    options={{ title: 'Catalogue' }} />
      <Stack.Screen name="pin/[id]"     options={{ title: 'Pin Editor' }} />
      <Stack.Screen name="community-moderation" options={{ title: 'Community Moderation' }} />
      <Stack.Screen name="catalogue-validation" options={{ title: 'Catalogue Validation' }} />
      <Stack.Screen name="board-scans"  options={{ title: 'Board Scans' }} />
      <Stack.Screen name="board-scan/[id]" options={{ title: 'Board' }} />
      <Stack.Screen name="review-hub"   options={{ title: 'Review' }} />
      <Stack.Screen name="review-run"   options={{ title: 'Review' }} />
      <Stack.Screen name="review-batch" options={{ title: 'Approve as a batch' }} />
      <Stack.Screen name="photo-copies" options={{ title: 'Small Photo Copies' }} />
    </Stack>
  );
}
