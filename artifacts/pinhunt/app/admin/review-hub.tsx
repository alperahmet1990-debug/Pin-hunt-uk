/**
 * Admin Review hub (#927): everything waiting for an admin, by lane, most
 * urgent first (counts from #925). "Start reviewing" runs through every lane
 * one card at a time; tapping a lane starts there.
 *
 * Plain admins only get the moderation lanes; the server decides (#925).
 */
import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Platform, RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/context/AuthContext';
import { radius, spacing } from '@/constants/theme';
import { fetchSummary, LANE_SPECS, type LaneKey, type Summary } from '@/lib/adminReview';

type FeatherName = React.ComponentProps<typeof Feather>['name'];

const LANE_ICONS: Record<LaneKey, FeatherName> = {
  reported_content: 'flag',
  trade_problems: 'alert-triangle',
  seller_matches: 'shopping-bag',
  contributed_photos: 'camera',
  board_photos: 'grid',
  pin_submissions: 'inbox',
  catalogue_validation: 'check-square',
};

export default function ReviewHubScreen() {
  const colors = useColors();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { session } = useAuth();
  const token = session?.access_token ?? null;
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (!token) { setLoading(false); return; }
    if (isRefresh) setRefreshing(true); else setLoading(true);
    setError(null);
    try {
      setSummary(await fetchSummary(token));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the review queue.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [token]);

  // Counts change as cards are reviewed: reload on every visit.
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const waiting = (summary?.lanes ?? []).filter((l) => (l.count ?? 0) > 0);
  const start = (lane?: LaneKey) => router.push({ pathname: '/admin/review-run', params: lane ? { lane } : {} } as never);

  return (
    <>
      <Stack.Screen options={{ title: 'Review' }} />
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.homeBackground }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: (Platform.OS === 'web' ? 24 : insets.bottom + 16) }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.homeCoral} />}
      >
        <View style={styles.titleRow}>
          <Text style={[styles.title, { color: colors.homeInk }]} accessibilityRole="header">Review</Text>
          {summary ? (
            <View testID="review-total" style={[styles.totalPill, { backgroundColor: summary.total ? colors.destructive : colors.homeLine }]}>
              <Text style={[styles.totalLabel, { color: summary.total ? colors.homeSurface : colors.homeMuted }]}>{summary.total > 999 ? '999+' : summary.total}</Text>
            </View>
          ) : null}
        </View>

        {loading && !summary ? (
          <View style={styles.center}><ActivityIndicator color={colors.homeCoral} /></View>
        ) : error ? (
          <View style={[styles.errorBox, { backgroundColor: colors.destructive + '12', borderColor: colors.destructive + '30' }]}>
            <Feather name="alert-circle" size={14} color={colors.destructive} />
            <Text style={[styles.errorText, { color: colors.destructive }]}>{error}</Text>
          </View>
        ) : (
          <>
            {(summary?.lanes ?? []).map((lane) => {
              const spec = LANE_SPECS[lane.key];
              if (!spec) return null;
              const count = lane.count;
              const strong = spec.urgent && (count ?? 0) > 0;
              return (
                <TouchableOpacity
                  key={lane.key}
                  testID={`lane-${lane.key}`}
                  onPress={() => start(lane.key)}
                  disabled={!count}
                  activeOpacity={0.85}
                  accessibilityRole="button"
                  accessibilityLabel={`${lane.label}, ${count === null ? 'count unavailable' : `${count} waiting`}`}
                  style={[styles.laneRow, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, opacity: count ? 1 : 0.6 }]}
                >
                  <View style={[styles.laneIcon, { backgroundColor: colors.homeAqua }]}>
                    <Feather name={LANE_ICONS[lane.key]} size={17} color={colors.homeCoralDeep} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.laneLabel, { color: colors.homeInk }]}>{lane.label}</Text>
                    <Text style={[styles.laneBlurb, { color: colors.homeMuted }]}>{count === null ? "Couldn't count, try again" : spec.blurb}</Text>
                  </View>
                  <View style={[styles.countPill, { backgroundColor: strong ? colors.destructive : colors.homeAqua }]}>
                    <Text style={[styles.countLabel, { color: strong ? colors.homeSurface : colors.homeInk }]}>{count === null ? '–' : count > 999 ? '999+' : count}</Text>
                  </View>
                </TouchableOpacity>
              );
            })}

            {waiting.length === 0 ? (
              <View style={[styles.emptyCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
                <Feather name="check-circle" size={20} color={colors.owned} />
                <Text style={[styles.emptyText, { color: colors.homeInk }]}>Nothing to review. Nice.</Text>
              </View>
            ) : (
              <TouchableOpacity
                testID="start-reviewing"
                onPress={() => start()}
                activeOpacity={0.85}
                accessibilityRole="button"
                style={[styles.startBtn, { backgroundColor: colors.homeCoral }]}
              >
                <Text style={[styles.startLabel, { color: colors.homeSurface }]}>Start reviewing</Text>
              </TouchableOpacity>
            )}
          </>
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  titleRow:   { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.xs },
  title:      { fontSize: 28, fontFamily: 'Inter_700Bold' },
  totalPill:  { minWidth: 36, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  totalLabel: { fontSize: 14, fontFamily: 'Inter_700Bold' },
  center:     { alignItems: 'center', paddingVertical: spacing.xxl },
  errorBox:   { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md, borderWidth: 1, borderRadius: radius.md },
  errorText:  { flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular' },
  laneRow:    { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: 14, borderWidth: 1, borderRadius: radius.lg, minHeight: 64 },
  laneIcon:   { width: 36, height: 36, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' },
  laneLabel:  { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  laneBlurb:  { fontSize: 12, fontFamily: 'Inter_400Regular', marginTop: 2 },
  countPill:  { minWidth: 30, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  countLabel: { fontSize: 13, fontFamily: 'Inter_700Bold' },
  emptyCard:  { flexDirection: 'row', alignItems: 'center', gap: 10, padding: spacing.lg, borderWidth: 1, borderRadius: radius.md },
  emptyText:  { flex: 1, fontSize: 14, fontFamily: 'Inter_500Medium' },
  startBtn:   { alignItems: 'center', justifyContent: 'center', paddingVertical: 16, borderRadius: radius.lg, marginTop: spacing.sm },
  startLabel: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
});
