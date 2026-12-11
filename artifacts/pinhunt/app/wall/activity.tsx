/**
 * Wall activity (migration 125): likes and comments on the signed-in
 * collector's wall photos from the last 60 days, newest first. Likes on one
 * photo are grouped ("@sam and 3 others liked your photo"); comments are
 * listed one by one. New lines carry a dot; opening the screen marks them
 * all seen, which clears Home's "new on your wall" line.
 */
import React, { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Stack, useFocusEffect, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { Image } from 'expo-image';
import type { WallActivityItem } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { useMarketplace } from '@/hooks/useMarketplace';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { useNow } from '@/hooks/useNow';
import { Avatar } from '@/components/Avatar';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { wallPhotoUrl } from '@/utils/communityPhoto';
import { formatDate, type HomeMarket } from '@/utils/format';
import { spacing } from '@/constants/theme';

function timeAgo(iso: string, market: HomeMarket, now: number): string {
  const min = Math.floor((now - new Date(iso).getTime()) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const days = Math.floor(hr / 24);
  if (days < 7) return `${days}d`;
  return formatDate(iso, 'medium', { market });
}

/** "@sam liked your photo" / "@sam and 3 others liked your photo" / "@sam commented: …". */
export function wallActivityText(item: WallActivityItem): string {
  const who = item.actorUsername ? `@${item.actorUsername}` : 'A collector';
  if (item.kind === 'comment') return `${who} commented: ${item.body ?? ''}`;
  if (item.otherCount === 1) return `${who} and 1 other liked your photo`;
  if (item.otherCount > 1) return `${who} and ${item.otherCount} others liked your photo`;
  return `${who} liked your photo`;
}

export default function WallActivityScreen() {
  const colors = useColors();
  const router = useRouter();
  const market = useFormatMarket();
  const now = useNow();
  const { repo, userId } = useMarketplace();
  const [items, setItems] = useState<WallActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const requestId = useRef(0);

  const load = useCallback(async (pull = false) => {
    if (!repo || !userId) { setLoading(false); return; }
    const id = ++requestId.current;
    if (pull) setRefreshing(true);
    setError(false);
    try {
      const rows = await repo.getWallActivity();
      if (id !== requestId.current) return;
      setItems(rows);
      // Keep this visit's dots, but clear the unread count for next time.
      if (rows.some(r => r.unread)) void repo.markWallActivitySeen().catch(() => {});
    } catch {
      if (id === requestId.current) setError(true);
    } finally {
      if (id === requestId.current) { setLoading(false); setRefreshing(false); }
    }
  }, [repo, userId]);

  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const renderItem = ({ item }: { item: WallActivityItem }) => (
    <TouchableOpacity
      onPress={() => router.push({ pathname: '/wall/[id]', params: { id: item.photoId } })}
      accessibilityRole="button"
      accessibilityLabel={`${item.unread ? 'New. ' : ''}${wallActivityText(item)}`}
      style={[styles.row, { borderBottomColor: colors.homeLine }, item.unread && { backgroundColor: colors.homeAqua }]}
      testID="wall-activity-row"
    >
      <View style={styles.dotSlot}>
        {item.unread ? <View style={[styles.dot, { backgroundColor: colors.homeCoral }]} testID="wall-activity-unread" /> : null}
      </View>
      <Avatar uri={item.actorAvatarUrl} name={item.actorUsername ?? 'collector'} size={36} />
      <View style={styles.body}>
        <Text style={[styles.text, { color: colors.homeInk }]} numberOfLines={3}>{wallActivityText(item)}</Text>
        <Text style={[styles.time, { color: colors.homeMuted }]}>{timeAgo(item.createdAt, market, now)}</Text>
      </View>
      <Image
        source={{ uri: wallPhotoUrl(item.imagePath) }}
        style={[styles.thumb, { backgroundColor: colors.homeLine }]}
        contentFit="cover"
        accessible={false}
      />
    </TouchableOpacity>
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.homeBackground }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader title="Wall activity" />
      {loading ? (
        <View style={styles.centred}><ActivityIndicator color={colors.homeCoral} /></View>
      ) : error && items.length === 0 ? (
        <View style={styles.centred}>
          <Text style={[styles.emptyText, { color: colors.destructive }]}>Couldn't load your wall activity.</Text>
          <TouchableOpacity onPress={() => { setLoading(true); void load(); }} accessibilityRole="button" style={styles.retry}>
            <Text style={{ color: colors.homeCoral, fontFamily: 'Inter_500Medium' }}>Try Again</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={items}
          keyExtractor={i => `${i.kind}:${i.commentId ?? i.photoId}`}
          renderItem={renderItem}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.homeCoral} />}
          contentContainerStyle={items.length === 0 ? { flexGrow: 1 } : { paddingBottom: spacing.xl }}
          ListEmptyComponent={
            <View style={styles.centred} testID="wall-activity-empty">
              <Feather name="heart" size={40} color={colors.homeMuted} />
              <Text style={[styles.emptyTitle, { color: colors.homeInk }]}>Nothing yet</Text>
              <Text style={[styles.emptyText, { color: colors.homeMuted }]}>
                When collectors like or comment on your wall photos, you'll see it here.
              </Text>
            </View>
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  centred: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.xl },
  emptyTitle: { fontSize: 17, fontFamily: 'Inter_600SemiBold' },
  emptyText: { fontSize: 14, fontFamily: 'Inter_400Regular', textAlign: 'center' },
  retry: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.md,
    paddingRight: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dotSlot: { width: 16, alignItems: 'center' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  body: { flex: 1, gap: 2 },
  text: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  time: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  thumb: { width: 48, height: 48, borderRadius: 6 },
});
