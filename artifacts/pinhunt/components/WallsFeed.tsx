/**
 * Community › Walls (migration 125): the newest wall photos from collectors
 * the viewer may see, Instagram-style. Each card shows who posted it, the
 * photo (double-tap to like), like and comment counts and the caption.
 * Tapping the photo's comment icon or "View all comments" opens the photo.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Feather, Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import type { WallFeedItem } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { useMarketplace } from '@/hooks/useMarketplace';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { useNow } from '@/hooks/useNow';
import { useToast } from '@/components/ui/Toast';
import { Avatar } from '@/components/Avatar';
import { wallPhotoUrl } from '@/utils/communityPhoto';
import { formatDate, type HomeMarket } from '@/utils/format';
import { spacing } from '@/constants/theme';

export const WALLS_FEED_PAGE = 20;
/** Two taps within this many ms on a photo count as a double-tap like. */
const DOUBLE_TAP_MS = 300;
/** Widest a card is drawn (tablets, wide web). */
const MAX_CARD_WIDTH = 600;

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

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function WallCard({ item, width, onLike, signedIn }: {
  item: WallFeedItem;
  width: number;
  onLike: (item: WallFeedItem, liked: boolean) => void;
  signedIn: boolean;
}) {
  const colors = useColors();
  const router = useRouter();
  const market = useFormatMarket();
  const now = useNow();
  const lastTap = useRef(0);
  const [burst, setBurst] = useState(false);
  const open = () => router.push({ pathname: '/wall/[id]', params: { id: item.id } });

  const onPhotoPress = () => {
    const t = Date.now();
    if (signedIn && t - lastTap.current < DOUBLE_TAP_MS) {
      lastTap.current = 0;
      setBurst(true);
      setTimeout(() => setBurst(false), 700);
      if (!item.likedByMe) onLike(item, true);
    } else {
      lastTap.current = t;
    }
  };

  return (
    <View
      style={[styles.card, { width, backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
      testID="walls-feed-card"
    >
      <View style={styles.cardHeader}>
        <TouchableOpacity
          onPress={() => item.ownerUsername && router.push({ pathname: '/collector/[username]', params: { username: item.ownerUsername } })}
          accessibilityRole="link"
          accessibilityLabel={`View @${item.ownerUsername ?? 'collector'}'s profile`}
          style={styles.owner}
        >
          <Avatar uri={item.ownerAvatarUrl} name={item.ownerUsername ?? 'collector'} size={32} />
          <Text style={[styles.ownerName, { color: colors.homeInk }]} numberOfLines={1}>@{item.ownerUsername ?? 'collector'}</Text>
        </TouchableOpacity>
        <Text style={[styles.time, { color: colors.homeMuted }]}>{timeAgo(item.createdAt, market, now)}</Text>
      </View>

      <Pressable onPress={onPhotoPress} onLongPress={open} accessible={false} testID="walls-feed-photo">
        <Image
          source={{ uri: wallPhotoUrl(item.imagePath) }}
          style={{ width: width - 2, height: width - 2, backgroundColor: colors.homeLine }}
          contentFit="cover"
          accessibilityLabel={item.caption ? `Photo: ${item.caption}` : `Photo by @${item.ownerUsername ?? 'a collector'}`}
        />
        {burst ? (
          <View pointerEvents="none" style={styles.burst} testID="walls-feed-burst">
            <Ionicons name="heart" size={88} color="#FFFFFF" style={styles.burstIcon} />
          </View>
        ) : null}
      </Pressable>

      <View style={styles.actions}>
        <TouchableOpacity
          onPress={() => onLike(item, !item.likedByMe)}
          disabled={!signedIn}
          accessibilityRole="button"
          accessibilityLabel={item.likedByMe ? 'Unlike photo' : 'Like photo'}
          accessibilityState={{ selected: item.likedByMe }}
          hitSlop={8}
          style={styles.action}
          testID="walls-feed-like"
        >
          <Ionicons
            name={item.likedByMe ? 'heart' : 'heart-outline'}
            size={24}
            color={item.likedByMe ? colors.destructive : colors.homeInk}
          />
          <Text style={[styles.count, { color: colors.homeInk }]}>{item.likeCount}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={open}
          accessibilityRole="button"
          accessibilityLabel={`Comments, ${plural(item.commentCount, 'comment')}`}
          hitSlop={8}
          style={styles.action}
          testID="walls-feed-comments"
        >
          <Ionicons name="chatbubble-outline" size={22} color={colors.homeInk} />
          <Text style={[styles.count, { color: colors.homeInk }]}>{item.commentCount}</Text>
        </TouchableOpacity>
      </View>

      {item.caption ? (
        <Text style={[styles.caption, { color: colors.homeInk }]} numberOfLines={3}>
          <Text style={styles.captionName}>@{item.ownerUsername ?? 'collector'} </Text>
          {item.caption}
        </Text>
      ) : null}
      {item.commentCount > 0 ? (
        <TouchableOpacity onPress={open} accessibilityRole="button" style={styles.viewComments}>
          <Text style={[styles.viewCommentsText, { color: colors.homeMuted }]}>
            {item.commentCount === 1 ? 'View 1 comment' : `View all ${item.commentCount} comments`}
          </Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

export function WallsFeed({ bottomPad }: { bottomPad: number }) {
  const colors = useColors();
  const router = useRouter();
  const toast = useToast();
  const { repo, userId } = useMarketplace();
  const { width: screenWidth } = useWindowDimensions();
  const cardWidth = Math.min(screenWidth - spacing.md * 2, MAX_CARD_WIDTH);

  const [items, setItems] = useState<WallFeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState(false);
  const requestId = useRef(0);
  const likeBusy = useRef(new Set<string>());

  const reload = useCallback(async (pull = false) => {
    if (!repo) { setLoading(false); return; }
    const id = ++requestId.current;
    if (pull) setRefreshing(true);
    setError(false);
    try {
      const page = await repo.getWallsFeed({ limit: WALLS_FEED_PAGE });
      if (id !== requestId.current) return;
      setItems(page);
      setHasMore(page.length === WALLS_FEED_PAGE);
    } catch {
      if (id === requestId.current) setError(true);
    } finally {
      if (id === requestId.current) { setLoading(false); setRefreshing(false); }
    }
  }, [repo]);

  useEffect(() => { void reload(); }, [reload]);
  // Pick up likes/comments made on the photo screen when coming back.
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) { firstFocus.current = false; return; }
    void reload();
  }, [reload]));

  const loadMore = useCallback(async () => {
    if (!repo || loadingMore || !hasMore || items.length === 0) return;
    const id = requestId.current;
    setLoadingMore(true);
    try {
      const page = await repo.getWallsFeed({ before: items[items.length - 1].createdAt, limit: WALLS_FEED_PAGE });
      if (id !== requestId.current) return;
      setItems(prev => [...prev, ...page.filter(p => !prev.some(q => q.id === p.id))]);
      setHasMore(page.length === WALLS_FEED_PAGE);
    } catch {
      // Leave what is shown; scrolling again retries.
    } finally {
      setLoadingMore(false);
    }
  }, [repo, loadingMore, hasMore, items]);

  const onLike = useCallback(async (item: WallFeedItem, liked: boolean) => {
    if (!repo || !userId || likeBusy.current.has(item.id)) return;
    likeBusy.current.add(item.id);
    const patch = (fn: (i: WallFeedItem) => WallFeedItem) =>
      setItems(prev => prev.map(i => (i.id === item.id ? fn(i) : i)));
    patch(i => ({ ...i, likedByMe: liked, likeCount: Math.max(0, i.likeCount + (liked ? 1 : -1)) }));
    try {
      const s = await repo.setWallPhotoLike(item.id, liked);
      patch(i => ({ ...i, ...s }));
    } catch {
      patch(() => item);
      toast.show({ message: liked ? "Couldn't like the photo." : "Couldn't remove your like." });
    } finally {
      likeBusy.current.delete(item.id);
    }
  }, [repo, userId, toast]);

  if (loading) {
    return <View style={styles.center}><ActivityIndicator color={colors.homeCoral} /></View>;
  }
  if (error && items.length === 0) {
    return (
      <View style={styles.center}>
        <Text style={[styles.errorText, { color: colors.destructive }]}>Couldn't load the walls.</Text>
        <TouchableOpacity onPress={() => { setLoading(true); void reload(); }} accessibilityRole="button" style={styles.retry}>
          <Text style={{ color: colors.homeCoral, fontFamily: 'Inter_500Medium' }}>Try Again</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <FlatList
      data={items}
      keyExtractor={i => i.id}
      renderItem={({ item }) => <WallCard item={item} width={cardWidth} onLike={onLike} signedIn={!!userId} />}
      contentContainerStyle={{ padding: spacing.md, paddingBottom: bottomPad, gap: spacing.md, alignItems: 'center' }}
      showsVerticalScrollIndicator={false}
      onEndReached={() => { void loadMore(); }}
      onEndReachedThreshold={0.6}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => reload(true)} tintColor={colors.homeCoral} />}
      ListFooterComponent={loadingMore ? <ActivityIndicator color={colors.homeCoral} style={{ marginVertical: spacing.md }} /> : null}
      ListEmptyComponent={
        <View style={styles.empty} testID="walls-feed-empty">
          <Feather name="image" size={40} color={colors.homeMuted} />
          <Text style={[styles.emptyTitle, { color: colors.homeInk }]}>No walls yet</Text>
          <Text style={[styles.emptySub, { color: colors.homeMuted }]}>
            Share a photo of your pinboard and it'll show here for other collectors.
          </Text>
          {userId ? (
            <TouchableOpacity
              onPress={() => router.push('/wall/new')}
              style={[styles.emptyBtn, { backgroundColor: colors.homeCoral }]}
              accessibilityRole="button"
            >
              <Feather name="plus" size={14} color={colors.homeSurface} />
              <Text style={[styles.emptyBtnLabel, { color: colors.homeSurface }]}>Add to your wall</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      }
      testID="walls-feed"
    />
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.xl },
  errorText: { fontSize: 14, fontFamily: 'Inter_500Medium' },
  retry: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  card: { borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden', paddingBottom: spacing.md },
  cardHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  owner: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 1, minHeight: 44 },
  ownerName: { fontSize: 14, fontFamily: 'Inter_600SemiBold', flexShrink: 1 },
  time: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  burst: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  burstIcon: { textShadowColor: 'rgba(0,0,0,0.35)', textShadowRadius: 12, textShadowOffset: { width: 0, height: 2 } },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, paddingHorizontal: spacing.md, paddingTop: spacing.sm },
  action: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36 },
  count: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  caption: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20, paddingHorizontal: spacing.md, paddingTop: spacing.xs },
  captionName: { fontFamily: 'Inter_600SemiBold' },
  viewComments: { paddingHorizontal: spacing.md, paddingTop: spacing.xs },
  viewCommentsText: { fontSize: 13, fontFamily: 'Inter_400Regular' },
  empty: { alignItems: 'center', gap: spacing.sm, paddingVertical: 60, paddingHorizontal: spacing.xl },
  emptyTitle: { fontSize: 17, fontFamily: 'Inter_600SemiBold' },
  emptySub: { fontSize: 14, fontFamily: 'Inter_400Regular', textAlign: 'center' },
  emptyBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, height: 40, borderRadius: 20, marginTop: spacing.sm },
  emptyBtnLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
});
