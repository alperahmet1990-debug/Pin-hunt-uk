/**
 * Community Post Detail — shows the post body, photos, linked pin, and comments.
 * Users can tap photos to view them full-screen, add comments, and message the author.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { Avatar } from '@/components/Avatar';
import { useCommunity } from '@/hooks/useCommunity';
import { useProfile } from '@/context/ProfileContext';
import { useBlockedUsers } from '@/context/BlockedUsersContext';
import { withoutBlockedAuthors } from '@/utils/blockedUsers';
import type { CommunityPost, PostComment } from '@workspace/pin-repository';
import { PinImage } from '@/components/ui/PinImage';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { useToast } from '@/components/ui/Toast';
import { ReportContentSheet } from '@/components/ReportContentSheet';
import { formatDate, type HomeMarket } from '@/utils/format';
import { useNow } from '@/hooks/useNow';
import { useFormatMarket } from '@/hooks/useFormatMarket';


// Matches app/(tabs)/community.tsx exactly — Sea Glass & Coral palette.
const TYPE_LABEL: Record<string, string> = {
  in_search_of: 'ISO',
  for_trade:    'For Trade',
  for_sale:     'For Sale',
  new_pickup:   'Events',
  discussion:   'Discussion',
};

// Post-category colours from the active palette, matching the Community feed chips.
function typeColors(colors: ReturnType<typeof useColors>): Record<string, string> {
  return {
    in_search_of: colors.homeSandInk,
    for_trade:    colors.homeCoral,
    for_sale:     colors.owned,
    new_pickup:   colors.homeCoralDeep,
    discussion:   colors.homeMuted,
  };
}

function timeAgo(iso: string, market: HomeMarket, now: number): string {
  const diff = now - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return formatDate(iso, 'medium', { market });
}

/** True when updatedAt is later than createdAt (small tolerance for timestamp serialization), i.e. edited after publishing. */
function wasEdited(createdAt: string, updatedAt?: string): boolean {
  if (!updatedAt) return false;
  return new Date(updatedAt).getTime() - new Date(createdAt).getTime() > 1_000;
}

function initials(username: string): string {
  return username.split(' ').map(n => n[0]?.toUpperCase() ?? '').join('').slice(0, 2);
}

// ─── Full-screen photo lightbox ───────────────────────────────────────────────

function PhotoLightbox({
  photos,
  startIndex,
  onClose,
}: {
  photos: string[];
  startIndex: number;
  onClose(): void;
}) {
  // Live window size so paging stays aligned after rotation / iPad Split View.
  const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = useWindowDimensions();
  const listRef = useRef<FlatList>(null);
  const [current, setCurrent] = useState(startIndex);

  useEffect(() => {
    if (photos.length > 1) {
      setTimeout(() => {
        listRef.current?.scrollToIndex({ index: startIndex, animated: false });
      }, 50);
    }
  }, [startIndex, photos.length]);

  return (
    <Modal
      visible
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={lb.root}>
        {/* Close button */}
        <TouchableOpacity onPress={onClose} style={lb.closeBtn} hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}>
          <Feather name="x" size={24} color="#fff" />
        </TouchableOpacity>

        {/* Counter */}
        {photos.length > 1 && (
          <View style={lb.counter}>
            <Text style={lb.counterText}>{current + 1} / {photos.length}</Text>
          </View>
        )}

        {/* Paging list */}
        <FlatList
          ref={listRef}
          data={photos}
          keyExtractor={(_, i) => String(i)}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          getItemLayout={(_, index) => ({ length: SCREEN_WIDTH, offset: SCREEN_WIDTH * index, index })}
          onMomentumScrollEnd={e => {
            const page = Math.round(e.nativeEvent.contentOffset.x / SCREEN_WIDTH);
            setCurrent(page);
          }}
          renderItem={({ item }) => (
            <View style={[lb.page, { width: SCREEN_WIDTH, height: SCREEN_HEIGHT }]}>
              <Image
                source={{ uri: item }}
                style={{ width: SCREEN_WIDTH, height: SCREEN_HEIGHT * 0.8 }}
                resizeMode="contain"
              />
            </View>
          )}
        />
      </View>
    </Modal>
  );
}

// ─── Photo grid (full detail view) ───────────────────────────────────────────

function DetailPhotoGrid({ photos, onPress }: { photos: string[]; onPress(i: number): void }) {
  const { width: SCREEN_WIDTH } = useWindowDimensions();
  const count = photos.length;
  if (count === 0) return null;

  const gap = 2;

  if (count === 1) {
    return (
      <TouchableOpacity onPress={() => onPress(0)} activeOpacity={0.9} style={dg.single}>
        <Image source={{ uri: photos[0] }} style={dg.singleImage} />
      </TouchableOpacity>
    );
  }

  if (count === 2) {
    return (
      <View style={[dg.row, { gap }]}>
        {photos.map((uri, i) => (
          <TouchableOpacity key={i} onPress={() => onPress(i)} activeOpacity={0.9} style={{ flex: 1 }}>
            <Image source={{ uri }} style={{ height: 180, borderRadius: 6, width: '100%' }} resizeMode="cover" />
          </TouchableOpacity>
        ))}
      </View>
    );
  }

  // 3+ — masonry-style: full-width first, then 3-col grid
  return (
    <View style={{ gap }}>
      <TouchableOpacity onPress={() => onPress(0)} activeOpacity={0.9} style={dg.single}>
        <Image source={{ uri: photos[0] }} style={dg.singleImage} />
      </TouchableOpacity>
      <View style={[dg.row, { gap, flexWrap: 'wrap' }]}>
        {photos.slice(1).map((uri, i) => {
          const realIndex = i + 1;
          const isLast = realIndex === Math.min(count - 1, 5);
          const extra = count - 6;
          return (
            <TouchableOpacity
              key={realIndex}
              onPress={() => onPress(realIndex)}
              activeOpacity={0.9}
              style={{ position: 'relative', flex: 1, minWidth: (SCREEN_WIDTH - 32 - gap * 2) / 3 }}
            >
              <Image
                source={{ uri }}
                style={{ height: 100, borderRadius: 6, width: '100%' }}
                resizeMode="cover"
              />
              {isLast && extra > 0 && (
                <View style={dg.overlay}>
                  <Text style={dg.overlayText}>+{extra}</Text>
                </View>
              )}
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

// ─── Comment row ─────────────────────────────────────────────────────────────

function CommentRow({ comment, isMe, isAdmin, canReport, hasReported, onReport, onDelete, colors }: {
  comment: PostComment;
  isMe: boolean;
  isAdmin: boolean;
  canReport: boolean;
  hasReported: boolean;
  onReport: () => void;
  onDelete: () => void;
  colors: ReturnType<typeof useColors>;
}) {
  const now = useNow();
  const market = useFormatMarket();
  const name = comment.authorProfile?.username ?? '…';
  return (
    <View style={[styles.commentRow, { borderBottomColor: colors.homeLine }]}>
      <Avatar uri={comment.authorProfile?.avatarUrl} name={name} size={32} />
      <View style={styles.commentBody}>
        <View style={styles.commentMeta}>
          <Text style={[styles.commentAuthor, { color: colors.homeInk }]}>@{name}</Text>
          <Text style={[styles.commentTime, { color: colors.homeMuted }]}>{timeAgo(comment.createdAt, market, now)}</Text>
          {canReport && (
            <TouchableOpacity onPress={onReport} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} accessibilityRole="button" accessibilityLabel="Report comment" testID="report-comment-button">
              <Feather name="flag" size={13} color={hasReported ? colors.destructive : colors.homeMuted} />
            </TouchableOpacity>
          )}
          {(isMe || isAdmin) && (
            <TouchableOpacity onPress={onDelete} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} accessibilityRole="button" accessibilityLabel="Delete comment" testID="delete-comment-button">
              <Feather name="trash-2" size={13} color={colors.destructive} />
            </TouchableOpacity>
          )}
        </View>
        <Text style={[styles.commentText, { color: colors.homeInk }]}>{comment.body}</Text>
      </View>
    </View>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function PostDetailScreen() {
  const now = useNow();
  const market = useFormatMarket();
  const params = useLocalSearchParams<{ id: string; openPhotoIndex?: string }>();
  const id = params.id;
  const colors  = useColors();
  const insets  = useSafeAreaInsets();
  const router  = useRouter();
  const { repo, userId } = useCommunity();
  const { profile } = useProfile();
  const isAdmin = profile?.isAdmin === true;

  const [post,        setPost]        = useState<CommunityPost | null>(null);
  const [allComments, setComments]    = useState<PostComment[]>([]);
  // Comments by collectors I blocked are hidden (B-P0-05b, #17); admins
  // still see everything so they can moderate.
  const { blockedIds, isBlocked } = useBlockedUsers();
  const comments = React.useMemo(
    () => (isAdmin ? allComments : withoutBlockedAuthors(allComments, blockedIds)),
    [allComments, blockedIds, isAdmin],
  );
  const [loading,     setLoading]     = useState(true);
  const [error,       setError]       = useState<string | null>(null);
  const [commentText, setCommentText] = useState('');
  const [sending,     setSending]     = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [hasReported, setHasReported] = useState(false);
  const [reporting,   setReporting]   = useState(false);
  const [pendingDelete, setPendingDelete] = useState<{ kind: 'post' } | { kind: 'comment'; commentId: string } | null>(null);
  const [reportTarget, setReportTarget] = useState<{ kind: 'post' } | { kind: 'comment'; commentId: string } | null>(null);
  const toast = useToast();
  const [reportedCommentIds, setReportedCommentIds] = useState<Set<string>>(new Set());
  const scrollRef = useRef<ScrollView>(null);

  const load = useCallback(async () => {
    if (!repo || !id) { setLoading(false); return; }
    try {
      const [p, c] = await Promise.all([
        repo.getCommunityPost(id),
        repo.getPostComments(id),
      ]);
      setPost(p);
      setComments(c);

      // Check whether the viewer already reported this post (non-authors only)
      if (userId && p && p.authorId !== userId) {
        repo.hasReportedPost(id, userId)
          .then(setHasReported)
          .catch(() => { /* non-fatal */ });
      }

      // Check which comments the viewer already reported
      if (userId && c.length > 0) {
        repo.getMyReportedCommentIds(c.map(cm => cm.id), userId)
          .then(ids => setReportedCommentIds(new Set(ids)))
          .catch(() => { /* non-fatal */ });
      }

      // Auto-open lightbox if navigated from feed photo tap
      const openIdx = params.openPhotoIndex ? parseInt(params.openPhotoIndex, 10) : null;
      if (openIdx !== null && !isNaN(openIdx) && (p?.photos ?? []).length > 0) {
        setLightboxIndex(openIdx);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load post.');
    } finally {
      setLoading(false);
    }
  }, [repo, id, userId]);

  useEffect(() => { load(); }, [load]);

  // Refresh the post when returning from the edit screen so changes show immediately.
  const isFirstFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      if (isFirstFocus.current) { isFirstFocus.current = false; return; }
      load();
    }, [load]),
  );

  const handleSendComment = async () => {
    if (!repo || !userId || !id || !commentText.trim()) return;
    try {
      setSending(true);
      const c = await repo.createPostComment(id, userId, commentText.trim());
      setComments(prev => [...prev, c]);
      setCommentText('');
      setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
    } catch (e) {
      Alert.alert('Error', e instanceof Error ? e.message : 'Could not post comment.');
    } finally {
      setSending(false);
    }
  };

  const performDeleteComment = async (commentId: string) => {
    if (!repo) return;
    try {
      await repo.deletePostComment(commentId);
      setComments(prev => prev.filter(c => c.id !== commentId));
    } catch (e) {
      Alert.alert('Error', e instanceof Error ? e.message : 'Could not delete comment.');
    }
  };

  const performDeletePost = async () => {
    if (!repo || !post) return;
    try {
      await repo.deleteCommunityPost(post.id);
      router.back();
    } catch (e) {
      Alert.alert('Error', e instanceof Error ? e.message : 'Could not delete post.');
    }
  };

  const handleDeleteComment = (commentId: string) => {
    if (!repo) return;
    setPendingDelete({ kind: 'comment', commentId });
  };

  const handleDeletePost = () => {
    if (!repo || !post) return;
    setPendingDelete({ kind: 'post' });
  };

  const confirmPendingDelete = () => {
    const pending = pendingDelete;
    setPendingDelete(null);
    if (!pending) return;
    if (pending.kind === 'post') void performDeletePost();
    else void performDeleteComment(pending.commentId);
  };

  const submitReport = async (reason: string) => {
    if (!repo || !userId || !post) return;
    setReporting(true);
    try {
      await repo.reportCommunityPost(post.id, userId, reason);
      setHasReported(true);
      setReportTarget(null);
      toast.show({ message: 'Report sent. An admin will review this post.' });
    } finally {
      setReporting(false);
    }
  };

  const handleReport = () => {
    if (!userId) { Alert.alert('Sign in to report posts'); return; }
    setReportTarget({ kind: 'post' });
  };

  const submitCommentReport = async (commentId: string, reason: string) => {
    if (!repo || !userId) return;
    await repo.reportPostComment(commentId, userId, reason);
    setReportedCommentIds(prev => new Set(prev).add(commentId));
    setReportTarget(null);
    toast.show({ message: 'Report sent. An admin will review this comment.' });
  };

  const handleReportComment = (comment: PostComment) => {
    if (!userId) { Alert.alert('Sign in to report comments'); return; }
    setReportTarget({ kind: 'comment', commentId: comment.id });
  };

  const handleMessage = () => {
    if (!userId) { Alert.alert('Sign in to message'); return; }
    if (!post) return;
    if (post.authorId === userId) { Alert.alert('That\'s you!'); return; }
    router.push({
      pathname: '/community/start-conversation' as any,
      params: {
        recipientId: post.authorId,
        recipientName: post.authorProfile?.username ?? '',
        contextPostId: post.id,
        contextPostTitle: post.body.slice(0, 60),
      },
    });
  };

  const botPad = Platform.OS === 'web' ? 24 : insets.bottom + 8;
  const isAuthor = post?.authorId === userId;
  const canDeletePost = isAuthor || isAdmin;
  const removingAsAdmin = isAdmin && !isAuthor;
  const photos = post?.photos ?? [];

  if (loading) {
    return (
      <>
        <Stack.Screen options={{ title: 'Post' }} />
        <View style={[styles.center, { backgroundColor: colors.homeBackground }]}>
          <ActivityIndicator color={colors.homeCoral} />
        </View>
      </>
    );
  }

  if (error || !post) {
    return (
      <>
        <Stack.Screen options={{ title: 'Post' }} />
        <View style={[styles.center, { backgroundColor: colors.homeBackground }]}>
          <Text style={[styles.errorText, { color: colors.destructive }]}>{error ?? 'Post not found.'}</Text>
        </View>
      </>
    );
  }

  if (!isAdmin && isBlocked(post.authorId)) {
    return (
      <>
        <Stack.Screen options={{ title: 'Post' }} />
        <View testID="post-blocked" style={[styles.center, { backgroundColor: colors.homeBackground, gap: 8, padding: 32 }]}>
          <Feather name="slash" size={28} color={colors.homeMuted} />
          <Text style={[styles.errorText, { color: colors.homeInk }]}>
            You blocked {post.authorProfile?.username ? `@${post.authorProfile.username}` : 'this collector'}.
          </Text>
          <Text style={[styles.errorText, { color: colors.homeMuted }]}>
            To see their posts again, unblock them in Profile, Blocked users.
          </Text>
        </View>
      </>
    );
  }

  const typeColor = typeColors(colors)[post.postType] ?? colors.homeMuted;
  const authorName = post.authorProfile?.username ?? '…';

  return (
    <>
      <Stack.Screen
        options={{
          title: TYPE_LABEL[post.postType] ?? 'Post',
          headerRight: (canDeletePost || (!isAuthor && userId))
            ? () => (
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  {!isAuthor && userId ? (
                    <TouchableOpacity onPress={handleReport} disabled={reporting} style={{ padding: 8 }} accessibilityRole="button" accessibilityLabel="Report post" testID="report-post-button">
                      {reporting
                        ? <ActivityIndicator size="small" color={colors.homeMuted} />
                        : <Feather name="flag" size={18} color={hasReported ? colors.destructive : colors.homeMuted} />
                      }
                    </TouchableOpacity>
                  ) : null}
                  {isAuthor ? (
                    <TouchableOpacity
                      onPress={() => router.push({ pathname: '/community/edit-post' as any, params: { id: post.id } })}
                      style={{ padding: 8 }}
                    >
                      <Feather name="edit-2" size={18} color={colors.homeInk} />
                    </TouchableOpacity>
                  ) : null}
                  {canDeletePost ? (
                    <TouchableOpacity onPress={handleDeletePost} style={{ padding: 8 }} accessibilityRole="button" accessibilityLabel={removingAsAdmin ? 'Remove post' : 'Delete post'} testID="delete-post-button">
                      <Feather name="trash-2" size={18} color={colors.destructive} />
                    </TouchableOpacity>
                  ) : null}
                </View>
              )
            : undefined,
        }}
      />

      {/* Photo lightbox */}
      {lightboxIndex !== null && photos.length > 0 && (
        <PhotoLightbox
          photos={photos}
          startIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}

      <KeyboardAvoidingView
        style={{ flex: 1, backgroundColor: colors.homeBackground }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={90}
      >
        <ScrollView
          ref={scrollRef}
          style={styles.scroll}
          contentContainerStyle={{ paddingBottom: botPad }}
          showsVerticalScrollIndicator={false}
        >
          {/* Post card */}
          <View style={[styles.postCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            {/* Type badge */}
            <View style={[styles.typeBadge, { backgroundColor: typeColor + '18', borderColor: typeColor + '44' }]}>
              <Text style={[styles.typeBadgeLabel, { color: typeColor }]}>{TYPE_LABEL[post.postType]}</Text>
            </View>

            {/* Author row */}
            <View style={styles.authorRow}>
              <Avatar uri={post.authorProfile?.avatarUrl} name={authorName} size={40} />
              <View style={{ flex: 1 }}>
                <Text style={[styles.authorName, { color: colors.homeInk }]}>@{authorName}</Text>
                <Text style={[styles.postTime, { color: colors.homeMuted }]}>
                  {timeAgo(post.createdAt, market, now)}
                  {wasEdited(post.createdAt, post.updatedAt) ? ' · Edited' : ''}
                </Text>
              </View>
              {!isAuthor && userId && (
                <TouchableOpacity
                  onPress={handleMessage}
                  style={[styles.messageBtn, { backgroundColor: colors.homeCoral, borderRadius: 8 }]}
                  activeOpacity={0.85}
                >
                  <Feather name="mail" size={14} color={colors.homeSurface} />
                  <Text style={[styles.messageBtnLabel, { color: colors.homeSurface }]}>Message</Text>
                </TouchableOpacity>
              )}
            </View>

            {/* Body */}
            <Text style={[styles.postBody, { color: colors.homeInk }]}>{post.body}</Text>

            {/* Photos */}
            {photos.length > 0 && (
              <DetailPhotoGrid
                photos={photos}
                onPress={i => setLightboxIndex(i)}
              />
            )}

            {/* Optional trade/sale details */}
            {(post.priceText || post.lookingFor || post.locationText) ? (
              <View style={styles.detailRows}>
                {post.priceText ? (
                  <Text style={[styles.detailRow, { color: colors.homeInk }]}>
                    <Text style={{ fontFamily: 'Inter_600SemiBold' }}>Price / value: </Text>{post.priceText}
                  </Text>
                ) : null}
                {post.lookingFor ? (
                  <Text style={[styles.detailRow, { color: colors.homeInk }]}>
                    <Text style={{ fontFamily: 'Inter_600SemiBold' }}>Looking for: </Text>{post.lookingFor}
                  </Text>
                ) : null}
                {post.locationText ? (
                  <Text style={[styles.detailRow, { color: colors.homeInk }]}>
                    <Text style={{ fontFamily: 'Inter_600SemiBold' }}>Location / postage: </Text>{post.locationText}
                  </Text>
                ) : null}
              </View>
            ) : null}

            {/* Linked pin — taps through to the real Pin Detail screen */}
            {post.linkedPin && (
              <TouchableOpacity
                onPress={() => router.push({ pathname: '/pin/[id]', params: { id: post.linkedPin!.id } })}
                activeOpacity={0.8}
                style={[styles.pinChip, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
              >
                {post.linkedPin.imageUrl
                  ? <PinImage source={{ uri: post.linkedPin.imageUrl }} style={styles.pinChipImage} />
                  : <View style={[styles.pinChipImage, { alignItems: 'center', justifyContent: 'center', backgroundColor: colors.homeSurface }]}>
                      <Feather name="tag" size={18} color={colors.homeMuted} />
                    </View>
                }
                <View style={{ flex: 1 }}>
                  <Text style={[styles.pinChipLabel, { color: colors.homeMuted }]}>LINKED PIN</Text>
                  <Text style={[styles.pinChipName, { color: colors.homeInk }]} numberOfLines={1}>
                    {post.linkedPin.title}
                  </Text>
                  <Text style={[styles.pinChipBrand, { color: colors.homeMuted }]}>{post.linkedPin.brand}</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.homeMuted} />
              </TouchableOpacity>
            )}
          </View>

          {/* Comments section */}
          <View style={[styles.commentsSection, { borderTopColor: colors.homeLine }]}>
            <Text style={[styles.commentsHeading, { color: colors.homeMuted }]}>
              {comments.length} COMMENT{comments.length !== 1 ? 'S' : ''}
            </Text>

            {comments.length === 0 ? (
              <View style={styles.noComments}>
                <Text style={[styles.noCommentsText, { color: colors.homeMuted }]}>
                  No comments yet. Be the first!
                </Text>
              </View>
            ) : (
              comments.map(c => (
                <CommentRow
                  key={c.id}
                  comment={c}
                  isMe={c.authorId === userId}
                  isAdmin={isAdmin}
                  canReport={!!userId && c.authorId !== userId}
                  hasReported={reportedCommentIds.has(c.id)}
                  onReport={() => handleReportComment(c)}
                  onDelete={() => handleDeleteComment(c.id)}
                  colors={colors}
                />
              ))
            )}
          </View>
        </ScrollView>

        {/* Comment input */}
        {userId ? (
          <View style={[styles.inputBar, { borderTopColor: colors.homeLine, backgroundColor: colors.homeBackground, paddingBottom: botPad }]}>
            <TextInput
              value={commentText}
              onChangeText={setCommentText}
              placeholder="Add a comment…"
              placeholderTextColor={colors.homeMuted + '88'}
              style={[styles.commentInput, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeAqua, borderRadius: 20 }]}
              multiline
              maxLength={1000}
            />
            <TouchableOpacity
              onPress={handleSendComment}
              disabled={!commentText.trim() || sending}
              activeOpacity={0.85}
              style={[styles.sendBtn, { backgroundColor: commentText.trim() ? colors.homeCoral : colors.homeAqua, borderRadius: 20 }]}
            >
              {sending
                ? <ActivityIndicator color={colors.homeSurface} size="small" />
                : <Feather name="send" size={16} color={commentText.trim() ? colors.homeSurface : colors.homeMuted} />
              }
            </TouchableOpacity>
          </View>
        ) : null}
      </KeyboardAvoidingView>
      <ReportContentSheet
        visible={reportTarget !== null}
        kind={reportTarget?.kind ?? 'post'}
        alreadyReported={
          reportTarget?.kind === 'comment' ? reportedCommentIds.has(reportTarget.commentId) : hasReported
        }
        onClose={() => setReportTarget(null)}
        onSubmit={reason =>
          reportTarget?.kind === 'comment'
            ? submitCommentReport(reportTarget.commentId, reason)
            : submitReport(reason)
        }
      />
      <ConfirmDialog
        visible={pendingDelete !== null}
        title={pendingDelete?.kind === 'comment' ? 'Delete comment?' : removingAsAdmin ? 'Remove post?' : 'Delete post?'}
        message={
          pendingDelete?.kind === 'comment'
            ? undefined
            : removingAsAdmin
              ? 'This will permanently remove the post from the community feed.'
              : 'This cannot be undone.'
        }
        confirmLabel={pendingDelete?.kind === 'post' && removingAsAdmin ? 'Remove' : 'Delete'}
        destructive
        onConfirm={confirmPendingDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </>
  );
}

// ─── Lightbox styles ──────────────────────────────────────────────────────────

const lb = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.95)',
    justifyContent: 'center',
  },
  closeBtn: {
    position: 'absolute',
    top: 56, right: 20,
    zIndex: 10,
    width: 40, height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center', justifyContent: 'center',
  },
  counter: {
    position: 'absolute',
    top: 60,
    alignSelf: 'center',
    zIndex: 10,
  },
  counterText: {
    color: 'rgba(255,255,255,0.7)',
    fontSize: 13,
    fontFamily: 'Inter_500Medium',
  },
  page: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});

// ─── Detail grid styles ───────────────────────────────────────────────────────

const dg = StyleSheet.create({
  single: { height: 260, borderRadius: 8, overflow: 'hidden' },
  singleImage: { width: '100%', height: '100%', resizeMode: 'cover' },
  row: { flexDirection: 'row' },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.52)',
    alignItems: 'center', justifyContent: 'center',
    borderRadius: 6,
  },
  overlayText: { color: '#fff', fontSize: 22, fontFamily: 'Inter_700Bold' },
});

// ─── Screen styles ────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  errorText: { fontSize: 14, fontFamily: 'Inter_400Regular', textAlign: 'center' },
  scroll: { flex: 1 },

  postCard: {
    borderBottomWidth: 1,
    padding: 16,
    gap: 12,
  },
  typeBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8, paddingVertical: 3,
    borderRadius: 6, borderWidth: 1,
  },
  typeBadgeLabel: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  authorRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: {
    width: 40, height: 40, borderRadius: 20,
    alignItems: 'center', justifyContent: 'center',
  },
  avatarText: { color: '#fff', fontSize: 15, fontFamily: 'Inter_700Bold' },
  authorName: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  postTime: { fontSize: 11, fontFamily: 'Inter_400Regular' },
  messageBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 12, paddingVertical: 8,
  },
  messageBtnLabel: { color: '#fff', fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  postBody: { fontSize: 15, fontFamily: 'Inter_400Regular', lineHeight: 22 },
  pinChip: {
    flexDirection: 'row', alignItems: 'center', gap: 12,
    padding: 10, borderRadius: 12, borderWidth: 1,
  },
  pinChipImage: { width: 52, height: 52, borderRadius: 8 },
  pinChipLabel: { fontSize: 10, fontFamily: 'Inter_700Bold', letterSpacing: 0.6, marginBottom: 1 },
  pinChipName: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  pinChipBrand: { fontSize: 12, fontFamily: 'Inter_400Regular' },

  detailRows: { marginTop: 10, gap: 4 },
  detailRow: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },

  commentsSection: { padding: 16, gap: 0, borderTopWidth: StyleSheet.hairlineWidth },
  commentsHeading: { fontSize: 11, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.8, marginBottom: 12 },
  noComments: { paddingVertical: 24, alignItems: 'center' },
  noCommentsText: { fontSize: 13, fontFamily: 'Inter_400Regular' },

  commentRow: {
    flexDirection: 'row', gap: 10,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  commentAvatar: {
    width: 32, height: 32, borderRadius: 16,
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  commentAvatarText: { color: '#fff', fontSize: 12, fontFamily: 'Inter_700Bold' },
  commentBody: { flex: 1, gap: 3 },
  commentMeta: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  commentAuthor: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  commentTime: { fontSize: 11, fontFamily: 'Inter_400Regular', flex: 1 },
  commentText: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 19 },

  inputBar: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 8,
    paddingHorizontal: 12, paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  commentInput: {
    flex: 1, paddingHorizontal: 14, paddingVertical: 10,
    fontSize: 14, fontFamily: 'Inter_400Regular',
    maxHeight: 100, borderWidth: 1,
  },
  sendBtn: {
    width: 44, height: 44,
    alignItems: 'center', justifyContent: 'center',
  },
});
