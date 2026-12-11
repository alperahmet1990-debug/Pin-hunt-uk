/**
 * Community tab — feed of collector posts filterable by category chips,
 * with a Collectors Nearby entry point.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { SegmentedControl, type SegmentedControlOption } from '@/components/ui';
import { WallsFeed } from '@/components/WallsFeed';
import {
  ActivityIndicator,
  Alert,
  AppState,
  useWindowDimensions,
  Image,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { FEATURES } from '@/constants/features';
import { Avatar } from '@/components/Avatar';
import { useCommunity } from '@/hooks/useCommunity';
import { useUnreadMessages } from '@/context/UnreadMessagesContext';
import { useBlockedUsers } from '@/context/BlockedUsersContext';
import { withoutBlockedAuthors } from '@/utils/blockedUsers';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import type { CommunityPost, CommunityPostType } from '@workspace/pin-repository';
import { PinImage } from '@/components/ui/PinImage';
import { PostPinPreview, showsPinPreview } from '@/components/PostPinPreview';
import { tabScreenBottomPad } from '@/utils/tabBarSpace';
import { formatDate, type HomeMarket } from '@/utils/format';
import { useNow } from '@/hooks/useNow';
import { useFormatMarket } from '@/hooks/useFormatMarket';

// ─── Constants ────────────────────────────────────────────────────────────────

// Card has 12px margin on each side + 14px internal padding each side.
// Width is read per render (useWindowDimensions) so the grid follows
// rotation, iPad Split View and Android foldables.
const CARD_H_INSET = 24 + 28;

const POST_TYPES: Array<{ key: CommunityPostType | 'all'; label: string; icon: keyof typeof Feather.glyphMap }> = [
  { key: 'all',          label: 'All',    icon: 'compass' },
  { key: 'for_trade',    label: 'For Trade', icon: 'repeat' },
  { key: 'in_search_of', label: 'ISO',    icon: 'search' },
  { key: 'discussion',   label: 'Discussion',   icon: 'message-circle' },
  { key: 'new_pickup',   label: 'Events', icon: 'calendar' },
];

// One distinct colour per post category, taken from the active palette so the
// chips and cards follow the collector's colour theme (used here and in PostCard).
function typeColors(colors: ReturnType<typeof useColors>): Record<CommunityPostType | 'all', string> {
  return {
    all:          colors.homeInk,
    in_search_of: colors.homeSandInk,
    for_trade:    colors.homeCoral,
    for_sale:     colors.owned,
    new_pickup:   colors.homeCoralDeep,
    discussion:   colors.homeMuted,
  };
}

const TYPE_LABEL: Record<CommunityPostType, string> = {
  in_search_of: 'ISO',
  for_trade:    'For Trade',
  for_sale:     'For Sale',
  new_pickup:   'Events',
  discussion:   'Discussion',
};

function timeAgo(iso: string, market: HomeMarket, now: number): string {
  const diff = now - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  return formatDate(iso, 'short', { market });
}

/** True when updatedAt is later than createdAt (small tolerance for timestamp serialization), i.e. edited after publishing. */
function wasEdited(createdAt: string, updatedAt?: string): boolean {
  if (!updatedAt) return false;
  return new Date(updatedAt).getTime() - new Date(createdAt).getTime() > 1_000;
}

// ─── Photo preview grid (up to 4 cells) ──────────────────────────────────────

function PhotoGrid({ photos, onPress }: { photos: string[]; onPress(index: number): void }) {
  const { width: windowWidth } = useWindowDimensions();
  const CARD_INNER_WIDTH = windowWidth - CARD_H_INSET;
  const count = photos.length;
  if (count === 0) return null;

  const gap = 2;

  if (count === 1) {
    return (
      <TouchableOpacity onPress={() => onPress(0)} activeOpacity={0.9} accessibilityRole="imagebutton" accessibilityLabel={`Photo 1 of ${count}`} style={styles.photoGrid1}>
        <Image source={{ uri: photos[0] }} style={styles.photoGrid1Image} />
      </TouchableOpacity>
    );
  }

  if (count === 2) {
    const cellW = (CARD_INNER_WIDTH - gap) / 2;
    return (
      <View style={[styles.photoGridRow, { gap }]}>
        {photos.slice(0, 2).map((uri, i) => (
          <TouchableOpacity key={i} onPress={() => onPress(i)} activeOpacity={0.9} accessibilityRole="imagebutton" accessibilityLabel={`Photo ${i + 1} of ${count}`}>
            <Image source={{ uri }} style={{ width: cellW, height: 160, borderRadius: 6 }} />
          </TouchableOpacity>
        ))}
      </View>
    );
  }

  if (count === 3) {
    const rightW = (CARD_INNER_WIDTH - gap) / 2;
    const leftW = CARD_INNER_WIDTH - rightW - gap;
    return (
      <View style={[styles.photoGridRow, { gap }]}>
        <TouchableOpacity onPress={() => onPress(0)} activeOpacity={0.9} accessibilityRole="imagebutton" accessibilityLabel={`Photo 1 of ${count}`}>
          <Image source={{ uri: photos[0] }} style={{ width: leftW, height: 210, borderRadius: 6 }} />
        </TouchableOpacity>
        <View style={{ gap, flexDirection: 'column' }}>
          {photos.slice(1, 3).map((uri, i) => (
            <TouchableOpacity key={i} onPress={() => onPress(i + 1)} activeOpacity={0.9} accessibilityRole="imagebutton" accessibilityLabel={`Photo ${i + 2} of ${count}`}>
              <Image source={{ uri }} style={{ width: rightW, height: (210 - gap) / 2, borderRadius: 6 }} />
            </TouchableOpacity>
          ))}
        </View>
      </View>
    );
  }

  // 4+ photos — 2×2 grid, last cell shows "+N more" overlay
  const cellW = (CARD_INNER_WIDTH - gap) / 2;
  const cellH = 150;
  const extra = count - 4;

  return (
    <View style={{ gap }}>
      <View style={[styles.photoGridRow, { gap }]}>
        {[0, 1].map(i => (
          <TouchableOpacity key={i} onPress={() => onPress(i)} activeOpacity={0.9} accessibilityRole="imagebutton" accessibilityLabel={`Photo ${i + 1} of ${count}`}>
            <Image source={{ uri: photos[i] }} style={{ width: cellW, height: cellH, borderRadius: 6 }} />
          </TouchableOpacity>
        ))}
      </View>
      <View style={[styles.photoGridRow, { gap }]}>
        {[2, 3].map(i => (
          <TouchableOpacity key={i} onPress={() => onPress(i)} activeOpacity={0.9} accessibilityRole="imagebutton" accessibilityLabel={i === 3 && extra > 0 ? `Photo 4 of ${count}, plus ${extra} more` : `Photo ${i + 1} of ${count}`} style={{ position: 'relative' }}>
            <Image source={{ uri: photos[i] }} style={{ width: cellW, height: cellH, borderRadius: 6 }} />
            {i === 3 && extra > 0 && (
              <View style={[styles.moreOverlay, { width: cellW, height: cellH, borderRadius: 6 }]}>
                <Text style={styles.moreOverlayText}>+{extra}</Text>
              </View>
            )}
          </TouchableOpacity>
        ))}
      </View>
    </View>
  );
}

type CommunityView = 'posts' | 'walls';
const VIEWS: SegmentedControlOption<CommunityView>[] = [
  { value: 'posts', label: 'Posts', icon: 'rss', tone: 'coral' },
  { value: 'walls', label: 'Walls', icon: 'image', tone: 'coral' },
];

// ─── Category chip ────────────────────────────────────────────────────────────

function Chip({ label, icon, color, active, onPress }: {
  label: string; icon: keyof typeof Feather.glyphMap; color: string; active: boolean; onPress(): void;
}) {
  const colors = useColors();
  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.75}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={`Show ${label} posts`}
      style={[
        styles.chip,
        {
          backgroundColor: active ? color : colors.homeAqua,
          borderColor: active ? color : colors.homeLine,
        },
      ]}
    >
      <Feather name={icon} size={12} color={active ? colors.homeSurface : color} />
      <Text numberOfLines={1} style={[styles.chipLabel, { color: active ? colors.homeSurface : colors.homeMuted }]}>
        {label}
      </Text>
    </TouchableOpacity>
  );
}

// ─── Post card ────────────────────────────────────────────────────────────────

function PostCard({ post, onPress, onPhotoPress, colors }: {
  post: CommunityPost;
  onPress(): void;
  onPhotoPress(index: number): void;
  colors: ReturnType<typeof useColors>;
}) {
  const now = useNow();
  const market = useFormatMarket();
  const color = typeColors(colors)[post.postType];
  const authorName = post.authorProfile?.username ?? '…';
  const photos = post.photos ?? [];

  return (
    <TouchableOpacity
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={`${TYPE_LABEL[post.postType]} post by @${authorName}, ${timeAgo(post.createdAt, market, now)}. ${post.body}. ${post.commentCount ?? 0} comment${post.commentCount !== 1 ? 's' : ''}`}
      style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, borderRadius: 18 }]}
    >
      {/* Header row */}
      <View style={styles.cardHeader}>
        <View style={[styles.typeBadge, { backgroundColor: color + '18', borderColor: color + '44' }]}>
          <Text style={[styles.typeBadgeLabel, { color }]}>{TYPE_LABEL[post.postType]}</Text>
        </View>
        <View style={styles.cardMeta}>
          <Avatar uri={post.authorProfile?.avatarUrl} name={authorName} size={22} />
          <Text style={[styles.cardAuthor, { color: colors.homeInk }]}>@{authorName}</Text>
          <Text style={[styles.cardTime, { color: colors.homeMuted }]}>
            {timeAgo(post.createdAt, market, now)}
            {wasEdited(post.createdAt, post.updatedAt) ? ' · Edited' : ''}
          </Text>
        </View>
      </View>

      {/* Body */}
      <Text style={[styles.cardBody, { color: colors.homeInk }]} numberOfLines={photos.length > 0 ? 2 : 4}>
        {post.body}
      </Text>

      {/* Photo grid */}
      {photos.length > 0 && (
        <PhotoGrid photos={photos} onPress={onPhotoPress} />
      )}

      {/* Linked pin: a 72 pt photo on For Trade / ISO posts (B-P2-17), a chip otherwise. */}
      {post.linkedPin && (post.postType === 'for_trade' || post.postType === 'in_search_of') && (
        <PostPinPreview pin={post.linkedPin} postType={post.postType} />
      )}
      {post.linkedPin && !showsPinPreview(post.postType) && (
        <View style={[styles.pinChip, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}>
          {post.linkedPin.imageUrl
            ? <PinImage source={{ uri: post.linkedPin.imageUrl }} style={styles.pinChipImage} />
            : <Feather name="tag" size={12} color={colors.homeMuted} />
          }
          <Text style={[styles.pinChipLabel, { color: colors.homeMuted }]} numberOfLines={1}>
            {post.linkedPin.title}
          </Text>
        </View>
      )}

      {/* Footer */}
      <View style={styles.cardFooter}>
        <Feather name="message-circle" size={13} color={colors.homeMuted} />
        <Text style={[styles.cardCommentCount, { color: colors.homeMuted }]}>
          {post.commentCount ?? 0} comment{post.commentCount !== 1 ? 's' : ''}
        </Text>
        <Feather name="chevron-right" size={14} color={colors.homeMuted} style={{ marginLeft: 'auto' }} />
      </View>
    </TouchableOpacity>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function CommunityScreen() {
  const colors  = useColors();
  const insets  = useSafeAreaInsets();
  const router  = useRouter();
  const params  = useLocalSearchParams<{ filter?: string; view?: string }>();
  const { repo, userId } = useCommunity();
  const { totalUnread } = useUnreadMessages();
  // Four header buttons beside the title: on phones narrower than 430 pt "Post"
  // becomes a round + button; below 360 pt the title and buttons also shrink.
  const { width: screenWidth } = useWindowDimensions();
  const compactHeader = screenWidth < 430;
  const narrowHeader = screenWidth < 360;
  const iconBtnSize = narrowHeader ? { width: 36, height: 36, borderRadius: 18 } : null;
  const iconHitSlop = narrowHeader ? 4 : 3;

  const [filter, setFilter]     = useState<CommunityPostType | 'all'>('all');
  // Posts (the feed below) or Walls (collectors' wall photos, migration 125).
  // `/(tabs)/community?view=walls` opens straight on Walls.
  const [view, setView] = useState<CommunityView>('posts');
  useEffect(() => {
    if (params.view === 'walls' || params.view === 'posts') setView(params.view);
  }, [params.view]);

  // Lets Home's "Events" → See all deep-link straight into the
  // Events chip instead of a bespoke events screen (`/(tabs)/community?filter=new_pickup`).
  useEffect(() => {
    if (params.filter && POST_TYPES.some(type => type.key === params.filter)) {
      setFilter(params.filter as CommunityPostType);
    }
  }, [params.filter]);

  const [posts, setPosts]       = useState<CommunityPost[]>([]);
  // Posts by collectors I blocked are hidden (B-P0-05b, #17).
  const { blockedIds } = useBlockedUsers();
  const blockedIdsRef           = useRef(blockedIds);
  blockedIdsRef.current         = blockedIds;
  const visiblePosts = React.useMemo(() => withoutBlockedAuthors(posts, blockedIds), [posts, blockedIds]);
  const [loading, setLoading]   = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError]       = useState<string | null>(null);
  const [newPostCount, setNewPostCount] = useState(0);
  const scrollRef               = useRef<ScrollView>(null);
  const scrollOffsetRef         = useRef(0);
  // Unique per-mount suffix for this screen's realtime channel topics.
  // supabase-js reuses an existing channel object when `.channel()` is
  // called again with a topic that's still present (even mid-unsubscribe),
  // and calling `.on()` on that reused channel throws once it has joined.
  // A fixed topic name can collide with a not-yet-torn-down channel from a
  // previous mount of this screen (tab remount, Fast Refresh, etc.); a
  // unique-per-mount topic makes that collision impossible.
  const instanceIdRef           = useRef(`${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);

  const topPad = Platform.OS === 'web' ? Math.max(insets.top, 67) : insets.top;
  // Clears the floating web tab bar (#260).
  const botPad = tabScreenBottomPad(insets.bottom + 80);

  const load = useCallback(async (isRefresh = false) => {
    if (!repo) { setLoading(false); return; }
    try {
      if (isRefresh) setRefreshing(true); else setLoading(true);
      setError(null);
      const data = await repo.getCommunityFeed({
        postType: filter === 'all' ? undefined : filter,
        limit: 40,
      });
      setPosts(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load feed.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [repo, filter]);

  useEffect(() => { load(); }, [load]);

  // Keep a stable reference to `load` so the realtime subscriptions and the
  // AppState listener below don't tear down and resubscribe every time the
  // callback identity changes.
  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);

  // Same for `filter`: the insert-subscription handler below only reads it
  // to decide whether to prepend a new post, so it must not force that
  // effect to tear down and resubscribe on every filter chip change (see
  // note at that effect for why that resubscribe is unsafe).
  const filterRef = useRef(filter);
  useEffect(() => { filterRef.current = filter; }, [filter]);

  // Realtime sockets are suspended while the app is backgrounded, so events
  // sent during that window are lost. Run one catch-up fetch whenever the app
  // returns to the foreground (no polling).
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') { loadRef.current(); }
    });
    return () => { sub.remove(); };
  }, []);

  // ── Realtime: prepend new posts as they arrive ─────────────────────────────
  // Deliberately depends only on `repo`, not `filter` — `supabase.channel()`
  // reuses an existing channel object for the same topic name while it's
  // still mid-unsubscribe, and calling `.on()` on that (still joined/joining)
  // reused channel throws "cannot add `postgres_changes` callbacks ... after
  // `subscribe()`". Tearing this down and recreating it on every filter
  // change hit that race in practice; reading the filter from a ref avoids
  // needing to resubscribe at all.
  useEffect(() => {
    if (!repo || !isSupabaseConfigured) return;

    const channel = supabase
      .channel(`community_posts_inserts_${instanceIdRef.current}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'community_posts' },
        async (payload) => {
          const newRow = payload.new as { id: string; post_type: string };
          // Only prepend if it matches the active filter (or filter is 'all')
          if (filterRef.current !== 'all' && newRow.post_type !== filterRef.current) return;
          // No "new posts" nudge for a blocked author's post.
          if (blockedIdsRef.current.has((payload.new as { author_id?: string }).author_id ?? '')) return;
          try {
            const fullPost = await repo.getCommunityPost(newRow.id);
            if (!fullPost) return;
            setPosts(prev => {
              // Guard against duplicates (e.g. if the user created the post themselves)
              if (prev.some(p => p.id === fullPost.id)) return prev;
              // If the user is scrolled down, show a nudge instead of shifting silently
              if (scrollOffsetRef.current > 8) {
                setNewPostCount(c => c + 1);
              }
              return [fullPost, ...prev];
            });
          } catch {
            // Silently ignore fetch errors for realtime updates;
            // pull-to-refresh is still available as a fallback.
          }
        },
      )
      .subscribe(status => {
        // On (re)connect, run one catch-up fetch so posts created while the
        // channel was down are picked up.
        if (status === 'SUBSCRIBED') { loadRef.current(); }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [repo]);

  // ── Realtime: bump comment counts on cards as comments arrive ──────────────
  useEffect(() => {
    if (!isSupabaseConfigured) return;

    const channel = supabase
      .channel(`post_comments_inserts_${instanceIdRef.current}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'post_comments' },
        (payload) => {
          const newRow = payload.new as { post_id: string };
          // Only update the affected card, if it's currently in the feed.
          setPosts(prev => {
            if (!prev.some(p => p.id === newRow.post_id)) return prev;
            return prev.map(p =>
              p.id === newRow.post_id
                ? { ...p, commentCount: (p.commentCount ?? 0) + 1 }
                : p,
            );
          });
        },
      )
      .subscribe(status => {
        // On (re)connect, refresh the feed so comment counts that changed
        // while the channel was down are corrected.
        if (status === 'SUBSCRIBED') { loadRef.current(); }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const handleFilterChange = (key: CommunityPostType | 'all') => {
    setFilter(key);
    setNewPostCount(0);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
  };

  const handleNewPostsPress = () => {
    setNewPostCount(0);
    scrollRef.current?.scrollTo({ y: 0, animated: true });
  };

  const handlePhotoPress = (post: CommunityPost, _index: number) => {
    // Tapping a photo on the feed opens the post detail (no lightbox) —
    // the lightbox is available from the detail screen itself.
    router.push({
      pathname: '/community/post/[id]' as any,
      params: { id: post.id },
    });
  };

  return (
    <View style={[styles.root, { backgroundColor: colors.homeBackground }]}>
      {/* Fixed header */}
      <View style={[styles.header, { paddingTop: topPad + 8, backgroundColor: colors.homeBackground, borderBottomColor: colors.homeLine }]}>
        <View style={styles.titleRow}>
          <Text style={[styles.title, narrowHeader && styles.titleNarrow, { color: colors.homeInk }]}>Community</Text>
          <View style={[styles.headerActions, narrowHeader && styles.headerActionsNarrow]}>
            {FEATURES.collectorsNearby && (
              <TouchableOpacity
                onPress={() => router.push('/nearby')}
                style={[styles.headerIconBtn, iconBtnSize, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
                activeOpacity={0.75}
                hitSlop={iconHitSlop}
                accessibilityRole="button"
                accessibilityLabel="Collectors nearby"
              >
                <Feather name="map-pin" size={17} color={colors.homeInk} />
              </TouchableOpacity>
            )}
            <TouchableOpacity
              onPress={() => router.push('/find-trades')}
              style={[styles.headerIconBtn, iconBtnSize, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
              activeOpacity={0.75}
              hitSlop={iconHitSlop}
              accessibilityRole="button"
              accessibilityLabel="Find trades"
            >
              <Feather name="compass" size={18} color={colors.homeInk} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => router.push('/community/conversations' as any)}
              style={[styles.headerIconBtn, iconBtnSize, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
              activeOpacity={0.75}
              hitSlop={iconHitSlop}
              accessibilityRole="button"
              accessibilityLabel={totalUnread > 0 ? `Messages, ${totalUnread} unread` : 'Messages'}
            >
              <Feather name="mail" size={18} color={colors.homeInk} />
              {totalUnread > 0 && (
                <View style={[styles.mailBadge, { backgroundColor: colors.homeCoralDeep }]}>
                  <Text style={[styles.mailBadgeText, { color: colors.homeSurface }]}>{totalUnread > 9 ? '9+' : totalUnread}</Text>
                </View>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => {
                if (!userId) { Alert.alert('Sign in to post'); return; }
                router.push((view === 'walls' ? '/wall/new' : '/community/create-post') as any);
              }}
              style={[styles.headerPostBtn, compactHeader && styles.headerPostBtnCompact, iconBtnSize, { backgroundColor: colors.homeCoral }]}
              hitSlop={compactHeader ? iconHitSlop : undefined}
              activeOpacity={0.85}
              accessibilityRole="button"
              accessibilityLabel={view === 'walls' ? 'Add to your wall' : 'New post'}
            >
              <Feather name="plus" size={17} color={colors.homeSurface} />
              {!compactHeader && <Text style={[styles.headerPostLabel, { color: colors.homeSurface }]}>Post</Text>}
            </TouchableOpacity>
          </View>
        </View>

        <SegmentedControl options={VIEWS} value={view} onChange={setView} />

        {/* Category chips — wraps instead of scrolling so nothing is ever hidden off-screen */}
        {view === 'posts' && <View style={styles.chips}>
          {POST_TYPES.map(pt => (
            <Chip
              key={pt.key}
              label={pt.label}
              icon={pt.icon}
              color={typeColors(colors)[pt.key]}
              active={filter === pt.key}
              onPress={() => handleFilterChange(pt.key)}
            />
          ))}
        </View>}
      </View>

      {view === 'walls' ? <WallsFeed bottomPad={botPad} /> : <View style={{ flex: 1 }}>
      {/* New-posts nudge */}
      {newPostCount > 0 && (
        <View style={styles.newPostsWrap} pointerEvents="box-none">
          <TouchableOpacity
            onPress={handleNewPostsPress}
            activeOpacity={0.85}
            accessibilityRole="button"
            style={[styles.newPostsBanner, { backgroundColor: colors.homeCoral }]}
          >
            <Feather name="arrow-up" size={13} color={colors.homeSurface} />
            <Text style={[styles.newPostsLabel, { color: colors.homeSurface }]}>
              {newPostCount} new post{newPostCount !== 1 ? 's' : ''}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Feed */}
      <ScrollView
        ref={scrollRef}
        style={styles.feed}
        contentContainerStyle={{ padding: 12, paddingBottom: botPad, gap: 10 }}
        showsVerticalScrollIndicator={false}
        onScroll={(e) => {
          scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
          // Dismiss the nudge if the user scrolls back to the top themselves
          if (e.nativeEvent.contentOffset.y <= 8) setNewPostCount(0);
        }}
        scrollEventThrottle={64}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => load(true)}
            tintColor={colors.homeCoral}
          />
        }
      >
        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.homeCoral} />
          </View>
        ) : error ? (
          <View style={styles.center}>
            <Text style={[styles.errorText, { color: colors.destructive }]}>{error}</Text>
            <TouchableOpacity onPress={() => load()} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 }}>
              <Text style={{ color: colors.homeCoral, fontFamily: 'Inter_500Medium' }}>Try Again</Text>
            </TouchableOpacity>
          </View>
        ) : visiblePosts.length === 0 ? (
          <View style={styles.empty}>
            <Feather name="rss" size={40} color={colors.homeMuted} />
            <Text style={[styles.emptyTitle, { color: colors.homeInk }]}>No posts yet</Text>
            <Text style={[styles.emptySub, { color: colors.homeMuted }]}>
              {filter === 'all'
                ? 'Be the first to post in the community!'
                : `No ${TYPE_LABEL[filter as CommunityPostType]} posts yet.`}
            </Text>
            <TouchableOpacity
              onPress={() => {
                if (!userId) { Alert.alert('Sign in to post'); return; }
                router.push('/community/create-post' as any);
              }}
              style={[styles.emptyBtn, { backgroundColor: colors.homeCoral, borderRadius: 18 }]}
              activeOpacity={0.85}
              accessibilityRole="button"
            >
              <Feather name="plus" size={14} color={colors.homeSurface} />
              <Text style={[styles.emptyBtnLabel, { color: colors.homeSurface }]}>Create Post</Text>
            </TouchableOpacity>
          </View>
        ) : (
          visiblePosts.map(post => (
            <PostCard
              key={post.id}
              post={post}
              colors={colors}
              onPress={() => router.push({ pathname: '/community/post/[id]' as any, params: { id: post.id } })}
              onPhotoPress={(index) => handlePhotoPress(post, index)}
            />
          ))
        )}
      </ScrollView>
      </View>}
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  mailBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  mailBadgeText: { color: '#fff', fontSize: 10, fontFamily: 'Inter_700Bold' },
  headerPostBtn: {
    height: 38,
    borderRadius: 19,
    paddingHorizontal: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  headerPostBtnCompact: { width: 38, paddingHorizontal: 0 },
  headerPostLabel: { color: '#fff', fontSize: 13, fontFamily: 'Inter_700Bold' },
  root: { flex: 1 },

  header: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: { fontSize: 32, fontFamily: 'Inter_700Bold', letterSpacing: -0.5 },
  titleNarrow: { fontSize: 24 },
  headerActions: { flexDirection: 'row', gap: 6 },
  headerActionsNarrow: { gap: 4 },
  headerIconBtn: {
    width: 38, height: 38, borderRadius: 19,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 1,
  },

  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingVertical: 4 },
  chip: {
    // Sized to the label and stretched to fill the row; wraps when it doesn't fit.
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 6,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
  },
  chipLabel: { fontSize: 11.5, fontFamily: 'Inter_600SemiBold' },

  feed: { flex: 1 },

  newPostsWrap: {
    position: 'absolute',
    top: 0, left: 0, right: 0,
    alignItems: 'center',
    zIndex: 10,
  },
  newPostsBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    marginTop: 8,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 4,
  },
  newPostsLabel: { color: '#fff', fontSize: 13, fontFamily: 'Inter_600SemiBold' },

  card: {
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  typeBadge: {
    paddingHorizontal: 8, paddingVertical: 3,
    borderRadius: 6, borderWidth: 1,
  },
  typeBadgeLabel: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  cardMeta: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, justifyContent: 'flex-end' },
  cardAuthor: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  cardTime: { fontSize: 11, fontFamily: 'Inter_400Regular' },
  cardBody: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },

  // Photo grid helpers
  photoGridRow: { flexDirection: 'row' },
  photoGrid1: { width: '100%', height: 220, borderRadius: 8, overflow: 'hidden' },
  photoGrid1Image: { width: '100%', height: '100%', resizeMode: 'cover' },
  moreOverlay: {
    position: 'absolute', top: 0, left: 0,
    backgroundColor: 'rgba(0,0,0,0.52)',
    alignItems: 'center', justifyContent: 'center',
  },
  moreOverlayText: { color: '#fff', fontSize: 22, fontFamily: 'Inter_700Bold' },

  pinChip: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    alignSelf: 'flex-start', paddingHorizontal: 8, paddingVertical: 5,
    borderRadius: 8, borderWidth: 1,
  },
  pinChipImage: { width: 20, height: 20, borderRadius: 4 },
  pinChipLabel: { fontSize: 12, fontFamily: 'Inter_400Regular', maxWidth: 200 },

  cardFooter: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  cardCommentCount: { fontSize: 12, fontFamily: 'Inter_400Regular' },

  center: { paddingTop: 60, alignItems: 'center', gap: 12 },
  errorText: { fontSize: 14, fontFamily: 'Inter_400Regular', textAlign: 'center' },
  empty: { alignItems: 'center', paddingTop: 60, gap: 12 },
  emptyTitle: { fontSize: 18, fontFamily: 'Inter_600SemiBold' },
  emptySub: { fontSize: 14, fontFamily: 'Inter_400Regular', textAlign: 'center', lineHeight: 20, maxWidth: 260 },
  emptyBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 18, paddingVertical: 10, marginTop: 4,
  },
  emptyBtnLabel: { color: '#fff', fontSize: 14, fontFamily: 'Inter_600SemiBold' },
});
