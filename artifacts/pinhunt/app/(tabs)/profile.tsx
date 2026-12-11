import { FEATURES } from '@/constants/features';
import React from 'react';
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { Avatar } from '@/components/Avatar';
import { useProfile } from '@/context/ProfileContext';
import { useAuth } from '@/context/AuthContext';
import { useSubmissionNotifications } from '@/context/SubmissionNotificationsContext';
import { useBlockedUsers } from '@/context/BlockedUsersContext';
import { useTradesWaiting } from '@/hooks/useTradesWaiting';
import { useFeature } from '@/hooks/useFeature';
import { useCommunityPricesAvailable } from '@/hooks/useCommunityPricesAvailable';
import { useCollection } from '@/context/CollectionContext';
import { SignOutUnsyncedSheet } from '@/components/SignOutUnsyncedSheet';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { buildCollectionExportText } from '@/utils/exportCollection';
import { APPEARANCE_OPTIONS, appearanceLabel, useAppearancePreference } from '@/hooks/useAppearance';
import {
  EXPORT_COLLECTION_ENABLED,
  RATE_APP_ENABLED,
  SUPPORT_EMAIL,
  feedbackMailtoUrl,
} from '@/constants/appConfig';
import { currentSupportSubject } from '@/utils/currentBuild';
import { tabScreenBottomPad } from '@/utils/tabBarSpace';
import { ProfileWallGrid } from '@/components/ProfileWallGrid';
import { useWallPhotos } from '@/hooks/useWallPhotos';
import { useWallActivityUnread } from '@/hooks/useWallActivityUnread';

// ─── Sub-components ───────────────────────────────────────────────────────────

interface SettingsRowProps {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  value?: string;
  onPress?: () => void;
  destructive?: boolean;
  last?: boolean;
  badge?: number;
}

function SettingsRow({ icon, label, value, onPress, destructive, last, badge }: SettingsRowProps) {
  const colors = useColors();
  const fg = destructive ? colors.destructive : colors.homeInk;
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={[label, value, badge ? `${badge} new` : null].filter(Boolean).join(', ')}
      style={[styles.row, !last && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.homeLine }]}
    >
      <View style={[styles.rowIcon, { backgroundColor: destructive ? colors.destructive + '18' : colors.homeAqua, borderRadius: 8 }]}>
        <Feather name={icon} size={16} color={fg} />
      </View>
      <Text style={[styles.rowLabel, { color: fg }]}>{label}</Text>
      {badge != null && badge > 0 ? (
        <View style={[styles.badgePill, { backgroundColor: colors.homeCoralDeep }]}>
          <Text style={[styles.badgePillText, { color: colors.homeSurface }]}>{badge}</Text>
        </View>
      ) : null}
      {value ? (
        <Text style={[styles.rowValue, { color: colors.homeMuted }]}>{value}</Text>
      ) : null}
      <Feather name="chevron-right" size={16} color={destructive ? colors.destructive + '88' : colors.homeMuted} />
    </TouchableOpacity>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  const colors = useColors();
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: colors.homeMuted }]}>{title.toUpperCase()}</Text>
      <View style={[styles.sectionCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, borderRadius: 14 }]}>
        {children}
      </View>
    </View>
  );
}

// ─── Location status banner ───────────────────────────────────────────────────

interface LocationStatusBannerProps {
  hasLocationSet: boolean;
  nearbyEnabled: boolean;
  radiusMiles: number;
  onPress: () => void;
}

function LocationStatusBanner({ hasLocationSet, nearbyEnabled, radiusMiles, onPress }: LocationStatusBannerProps) {
  const colors = useColors();

  const active   = hasLocationSet && nearbyEnabled;
  const setOnly  = hasLocationSet && !nearbyEnabled;
  // not set = neither flag

  const iconName: keyof typeof Feather.glyphMap = active ? 'map-pin' : setOnly ? 'map-pin' : 'map-pin';
  const iconColor  = active ? colors.owned : setOnly ? '#F59E0B' : colors.homeMuted;
  const borderColor = active ? colors.owned + '40' : setOnly ? '#F59E0B40' : colors.homeLine;
  const bgColor    = active ? colors.owned + '12' : setOnly ? '#F59E0B12' : colors.homeAqua;

  const headline = active
    ? `Discoverable · Within ${radiusMiles} miles`
    : setOnly
    ? 'Set location'
    : 'Set location';

  const detail = active
    ? 'You appear in Collectors Nearby searches'
    : setOnly
    ? 'Turn on "Appear in Collectors Nearby" in Edit Profile'
    : 'Add your postcode in Edit Profile to appear in nearby searches';

  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.75}
      accessibilityRole="button"
      accessibilityLabel={`${headline}. ${detail}`}
      style={[
        styles.locationBanner,
        { backgroundColor: bgColor, borderColor, marginHorizontal: 16 },
      ]}
    >
      <View style={[styles.locationIconWrap, { backgroundColor: iconColor + '20' }]}>
        <Feather name={iconName} size={16} color={iconColor} />
      </View>
      <View style={styles.locationText}>
        <Text style={[styles.locationHeadline, { color: iconColor }]}>{headline}</Text>
        <Text style={[styles.locationDetail, { color: colors.homeMuted }]}>{detail}</Text>
      </View>
      <Feather name="chevron-right" size={14} color={colors.homeMuted} />
    </TouchableOpacity>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { profile, loading } = useProfile();
  const { signOut } = useAuth();
  const { unseenCount } = useSubmissionNotifications();
  const isAdmin = profile?.isAdmin === true;
  const { enabled: canContribute } = useFeature('catalogue_contributions');
  const { blockedUsers } = useBlockedUsers();
  // Community prices setting (CV-03, #514), once migration 065 is live.
  const communityPricesOn = useCommunityPricesAvailable();
  // Trades where the next step is the collector's (migration 071).
  const { count: tradesWaiting } = useTradesWaiting();

  const { collection, pendingCount, flushPending } = useCollection();
  // Your wall (migration 119): photos of your boards, shown on your profile.
  const wall = useWallPhotos({ mine: true });
  const { count: wallActivity } = useWallActivityUnread();
  const [unsyncedCount, setUnsyncedCount] = React.useState<number | null>(null);

  // Sign Out (#684): nothing pending → sign out as before. Otherwise try to
  // push first, and only warn if something still hasn't synced.
  const handleSignOut = async () => {
    if (!pendingCount) {
      signOut();
      return;
    }
    const remaining = await flushPending();
    if (remaining > 0) setUnsyncedCount(remaining);
    else signOut();
  };
  const { pins } = usePinCatalogue();
  // Contact us (#941): a mail draft to the legal pages' contact address, with the
  // app version in the subject. Hidden until that address is set.
  const contactUrl = feedbackMailtoUrl(SUPPORT_EMAIL, currentSupportSubject());
  // Appearance (#224): System · Light Side · Dark Side, on its own settings screen.
  const appearance = useAppearancePreference();

  const exportCollection = async () => {
    const titles: Record<string, string> = {};
    for (const p of pins) titles[p.id] = p.title;
    const text = buildCollectionExportText(collection, titles);
    if (!text) {
      Alert.alert('Nothing to export', 'Add pins to your collection, For Trade or ISO lists first.');
      return;
    }
    try {
      await Share.share({ message: text, title: 'My PinHunt collection' });
    } catch {
      Alert.alert('Could not share', 'Please try again.');
    }
  };

  const topPad = Platform.OS === 'web' ? Math.max(insets.top, 67) : insets.top;
  // Clears the floating web tab bar (#260).
  const botPad = tabScreenBottomPad(insets.bottom + 80);

  // Avatar initials from display name, username, or email
  const { user } = useAuth();
  const nameForInitials = profile?.username || user?.email || '?';
  const avatarInitials = nameForInitials
    .split(/[\s@]/)
    .map((n: string) => n[0]?.toUpperCase() ?? '')
    .join('')
    .slice(0, 2);

  const joinYear = profile?.createdAt ? new Date(profile.createdAt).getFullYear() : null;

  return (
    <View style={[styles.root, { backgroundColor: colors.homeBackground }]}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingTop: topPad + 16, paddingBottom: botPad }}
      >
        {loading ? (
          <View style={{ flex: 1, alignItems: 'center', paddingTop: 60 }}>
            <ActivityIndicator color={colors.homeCoral} />
          </View>
        ) : (
          <>
            {/* Profile card */}
            <View style={[styles.profileCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, borderRadius: 16, marginHorizontal: 16 }]}>
              <Avatar uri={profile?.avatarUrl} name={nameForInitials} size={80} />

              <Text style={[styles.displayName, { color: colors.homeInk }]}>
                {profile?.username ? `@${profile.username}` : 'Your Profile'}
              </Text>

              {profile?.tradingRegion && (
                <View style={styles.regionRow}>
                  <Feather name="map-pin" size={12} color={colors.homeMuted} />
                  <Text style={[styles.region, { color: colors.homeMuted }]}>{profile.tradingRegion}</Text>
                </View>
              )}

              {profile?.bio ? (
                <Text style={[styles.bio, { color: colors.homeMuted }]} numberOfLines={2}>
                  {profile.bio}
                </Text>
              ) : null}

              {joinYear && (
                <Text style={[styles.memberSince, { color: colors.homeMuted }]}>
                  Member since {joinYear}
                </Text>
              )}

            </View>

            {/* Your wall — Instagram-style grid of your board photos (119) */}
            {wall.available && (
              <ProfileWallGrid
                title="YOUR WALL"
                photos={wall.photos}
                loading={wall.loading}
                error={wall.error}
                hasMore={wall.hasMore}
                loadingMore={wall.loadingMore}
                onLoadMore={() => { void wall.loadMore(); }}
                onRetry={() => { void wall.reload(); }}
                onOpen={photo => router.push({ pathname: '/wall/[id]', params: { id: photo.id } })}
                onAdd={() => router.push('/wall/new')}
                headerAction={
                  <TouchableOpacity
                    onPress={() => router.push('/wall/activity')}
                    accessibilityRole="button"
                    accessibilityLabel={wallActivity > 0 ? `Wall activity, ${wallActivity} new` : 'Wall activity'}
                    hitSlop={10}
                    style={styles.wallActivityLink}
                    testID="wall-activity-link"
                  >
                    <Feather name="heart" size={13} color={colors.homeCoral} />
                    <Text style={[styles.wallActivityLabel, { color: colors.homeCoral }]}>
                      {wallActivity > 0 ? `Activity · ${wallActivity} new` : 'Activity'}
                    </Text>
                  </TouchableOpacity>
                }
                emptyText={profile?.profileVisibility === 'private'
                  ? 'Share photos of your pinboards. Your profile is private, so only you can see them.'
                  : 'Share photos of your pinboards. Other collectors see them on your profile.'}
              />
            )}
            {wall.available && profile?.profileVisibility === 'private' && wall.photos.length > 0 && (
              <Text style={[styles.wallPrivateNote, { color: colors.homeMuted }]}>
                Your profile is private, so only you can see your wall.
              </Text>
            )}

            {/* Location / Nearby status */}
            {FEATURES.collectorsNearby && (
              <LocationStatusBanner
                hasLocationSet={profile?.hasLocationSet ?? false}
                nearbyEnabled={profile?.nearbyDiscoveryEnabled ?? false}
                radiusMiles={profile?.preferredRadiusMiles ?? 25}
                onPress={() =>
                  profile?.hasLocationSet && profile?.nearbyDiscoveryEnabled
                    ? router.push('/nearby')
                    : router.push({ pathname: '/edit-profile', params: { section: 'location' } })
                }
              />
            )}

            {/* You: your profile and activity (#942: only the end section is "Account") */}
            <Section title="You">
              <SettingsRow
                icon="edit-2"
                label="Edit Profile"
                onPress={() => router.push('/edit-profile')}
              />
              <SettingsRow
                icon="users"
                label="Find Collectors"
                onPress={() => router.push('/find-collectors')}
              />
              {FEATURES.marketplaceListings && (
                <SettingsRow
                  icon="shopping-bag"
                  label="My Marketplace Listings"
                  onPress={() => router.push('/my-listings')}
                />
              )}
              <SettingsRow
                icon="repeat"
                label="Trades"
                onPress={() => router.push('/my-trades')}
                badge={tradesWaiting}
              />
              <SettingsRow
                icon="upload"
                label="My submissions"
                onPress={() => router.push('/my-submissions')}
                badge={unseenCount}
                last
              />
            </Section>

            {/* Beta features (feature_flags, migration 039) */}
            {canContribute && (
              <Section title="Beta">
                <SettingsRow
                  icon="camera"
                  label="Contribute pictures"
                  onPress={() => router.push('/contribute' as any)}
                  last
                />
              </Section>
            )}

            {/* Safety (B-P0-05b, #17) */}
            <Section title="Privacy and safety">
              <SettingsRow
                icon="slash"
                label="Blocked users"
                value={blockedUsers.length ? String(blockedUsers.length) : undefined}
                onPress={() => router.push('/settings/blocked-users' as any)}
                last={!communityPricesOn}
              />
              {communityPricesOn && (
                <SettingsRow
                  icon="tag"
                  label="Community prices"
                  onPress={() => router.push('/settings/community-prices' as any)}
                  last
                />
              )}
            </Section>

            {/* App Settings */}
            <Section title="App">
              {/* Home market (HM-02, #562): prices, events and dates. */}
              <SettingsRow
                icon="globe"
                label="Home market"
                value={profile?.homeMarket === 'US' ? '🇺🇸 US' : '🇬🇧 UK'}
                onPress={() => router.push('/settings/home-market' as any)}
              />
              <SettingsRow
                icon={APPEARANCE_OPTIONS.find(o => o.value === appearance)?.icon ?? 'smartphone'}
                label="Appearance"
                value={appearanceLabel(appearance)}
                onPress={() => router.push('/settings/appearance')}
                last={!EXPORT_COLLECTION_ENABLED}
              />
              {EXPORT_COLLECTION_ENABLED && (
                <SettingsRow icon="download" label="Export Collection" onPress={exportCollection} last />
              )}
            </Section>

            {/* Support */}
            <Section title="Support">
              <SettingsRow
                icon="info"
                label="About PinHunt"
                onPress={() => router.push('/about' as any)}
                last={!contactUrl && !RATE_APP_ENABLED}
              />
              {contactUrl && (
                <SettingsRow
                  icon="mail"
                  label="Contact us / Report a problem"
                  onPress={() => { void Linking.openURL(contactUrl); }}
                  last={!RATE_APP_ENABLED}
                />
              )}
              {RATE_APP_ENABLED && <SettingsRow icon="star" label="Rate the App" last />}
            </Section>

            {/* Legal */}
            <Section title="Legal">
              <SettingsRow icon="lock" label="Privacy Policy" onPress={() => router.push('/legal/privacy' as any)} />
              <SettingsRow icon="file-text" label="Terms of Use" onPress={() => router.push('/legal/terms' as any)} last />
            </Section>

            {/* Admin */}
            {isAdmin && (
              <Section title="Admin">
                <SettingsRow
                  icon="settings"
                  label="Admin Area"
                  onPress={() => router.push('/admin' as any)}
                  last
                />
              </Section>
            )}

            {/* Sign out */}
            <Section title="Account">
              <SettingsRow
                icon="log-out"
                label="Sign Out"
                destructive
                onPress={handleSignOut}
              />
              <SettingsRow
                icon="trash-2"
                label="Delete Account"
                destructive
                onPress={() => router.push('/delete-account' as any)}
                last
              />
            </Section>

            <View style={styles.footer}>
              <Text style={[styles.footerText, { color: colors.homeMuted }]}>
                PinHunt · v0.1
              </Text>
            </View>
          </>
        )}
      </ScrollView>
      <SignOutUnsyncedSheet
        count={unsyncedCount ?? 0}
        visible={unsyncedCount !== null}
        onKeep={() => setUnsyncedCount(null)}
        onSignOut={() => {
          setUnsyncedCount(null);
          signOut();
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wallActivityLink: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 24 },
  wallActivityLabel: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  wallPrivateNote: { fontSize: 12, fontFamily: 'Inter_400Regular', marginHorizontal: 16, marginTop: 6 },
  root: { flex: 1 },
  profileCard: {
    alignItems: 'center',
    padding: 24,
    borderWidth: 1,
    marginBottom: 24,
    gap: 6,
  },
  displayName: { fontSize: 20, fontFamily: 'Inter_700Bold' },
  regionRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  region: { fontSize: 13, fontFamily: 'Inter_400Regular' },
  bio: { fontSize: 13, fontFamily: 'Inter_400Regular', textAlign: 'center', lineHeight: 18, paddingHorizontal: 8 },
  memberSince: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  section: { marginBottom: 20, marginHorizontal: 16 },
  sectionTitle: { fontSize: 11, fontFamily: 'Inter_600SemiBold', marginBottom: 8, letterSpacing: 0.8 },
  sectionCard: { overflow: 'hidden', borderWidth: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 13,
    gap: 12,
  },
  rowIcon: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
  rowLabel: { flex: 1, fontSize: 14, fontFamily: 'Inter_500Medium' },
  rowValue: { fontSize: 13, fontFamily: 'Inter_400Regular', marginRight: 4 },
  badgePill: {
    backgroundColor: '#EF4444',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
    minWidth: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgePillText: { fontSize: 11, fontFamily: 'Inter_700Bold', color: '#fff' },
  footer: { alignItems: 'center', paddingTop: 8, gap: 4 },
  footerText: { fontSize: 11, fontFamily: 'Inter_400Regular' },
  // Location status banner
  locationBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 20,
  },
  locationIconWrap: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  locationText: { flex: 1 },
  locationHeadline: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  locationDetail: { fontSize: 12, fontFamily: 'Inter_400Regular', marginTop: 1, lineHeight: 16 },
});
