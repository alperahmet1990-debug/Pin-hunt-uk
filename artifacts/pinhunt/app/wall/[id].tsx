/**
 * One wall photo (migrations 119–120): the photo, its caption, who posted it
 * and when, plus likes and comments. Double-tap the photo or tap the heart
 * to like. The owner (or an admin) can remove the photo; the owner can also
 * remove comments on it. Anyone else can report the photo or a comment, or
 * report/block the collector from the More menu, as on their profile.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Feather, Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import type { WallPhotoComment, WallPhotoDetail, WallPhotoSocial } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { useMarketplace } from '@/hooks/useMarketplace';
import { useProfile } from '@/context/ProfileContext';
import { useBlockedUsers } from '@/context/BlockedUsersContext';
import { Avatar } from '@/components/Avatar';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { IconButton } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ErrorState } from '@/components/ui/ErrorState';
import { useToast } from '@/components/ui/Toast';
import { UserSafetySheet } from '@/components/UserSafetySheet';
import { ReportContentSheet } from '@/components/ReportContentSheet';
import { toUserError, type UserError } from '@/utils/userError';
import { removeWallPhotoFile, wallPhotoUrl } from '@/utils/communityPhoto';
import { spacing } from '@/constants/theme';
import { formatDate, type HomeMarket } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { useNow } from '@/hooks/useNow';

/** Widest the photo is drawn (tablets, wide web). */
const MAX_PHOTO_WIDTH = 720;
const COMMENT_MAX = 500;
/** Two taps within this many ms on the photo count as a double-tap like. */
const DOUBLE_TAP_MS = 300;

function timeAgo(iso: string, market: HomeMarket, now: number): string {
  const diff = now - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return formatDate(iso, 'medium', { market });
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

type ReportTarget = { kind: 'photo' } | { kind: 'comment'; commentId: string };
type PendingDelete = { kind: 'photo' } | { kind: 'comment'; commentId: string };

export default function WallPhotoScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const now = useNow();
  const market = useFormatMarket();
  const { width } = useWindowDimensions();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { repo, userId } = useMarketplace();
  const { profile: me } = useProfile();
  const { canModerate } = useBlockedUsers();
  const isAdmin = me?.isAdmin === true;

  const [photo, setPhoto] = useState<WallPhotoDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<UserError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [aspect, setAspect] = useState(1);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [safetyOpen, setSafetyOpen] = useState(false);

  // Likes and comments (migration 120). `social` stays null until 120 is
  // applied, which hides the whole bar rather than showing broken controls.
  const [social, setSocial] = useState<WallPhotoSocial | null>(null);
  const [comments, setComments] = useState<WallPhotoComment[]>([]);
  const [commentText, setCommentText] = useState('');
  const [sending, setSending] = useState(false);
  const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
  const [reported, setReported] = useState<Set<string>>(new Set());
  const [heartBurst, setHeartBurst] = useState(false);
  const lastTap = useRef(0);
  const likeBusy = useRef(false);
  const inputRef = useRef<TextInput>(null);

  useEffect(() => {
    if (!repo || !id) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    Promise.all([
      repo.getWallPhoto(id),
      repo.getWallPhotoSocial(id).catch(() => null),
      repo.getWallPhotoComments(id).catch(() => [] as WallPhotoComment[]),
    ])
      .then(([p, s, c]) => {
        if (cancelled) return;
        setPhoto(p);
        setSocial(p ? s : null);
        setComments(p ? c : []);
      })
      .catch(e => { if (!cancelled) setLoadError(toUserError(e, 'collector')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [repo, id, reloadKey]);

  const isOwner = !!photo && photo.userId === userId;
  const canDeletePhoto = isOwner || isAdmin;
  const canInteract = !!social && !!userId;

  const setLiked = useCallback(async (liked: boolean) => {
    if (!repo || !photo || !social || likeBusy.current || social.likedByMe === liked) return;
    likeBusy.current = true;
    const before = social;
    // Optimistic: flip now, then take the server's counts.
    setSocial({ ...before, likedByMe: liked, likeCount: Math.max(0, before.likeCount + (liked ? 1 : -1)) });
    try {
      setSocial(await repo.setWallPhotoLike(photo.id, liked));
    } catch {
      setSocial(before);
      toast.show({ message: liked ? "Couldn't like the photo." : "Couldn't remove your like." });
    } finally {
      likeBusy.current = false;
    }
  }, [repo, photo, social, toast]);

  const onPhotoPress = () => {
    if (!canInteract) return;
    const t = Date.now();
    if (t - lastTap.current < DOUBLE_TAP_MS) {
      lastTap.current = 0;
      setHeartBurst(true);
      setTimeout(() => setHeartBurst(false), 700);
      void setLiked(true);
    } else {
      lastTap.current = t;
    }
  };

  const sendComment = async () => {
    const body = commentText.trim();
    if (!repo || !photo || !body || sending) return;
    setSending(true);
    try {
      const c = await repo.addWallPhotoComment(photo.id, body);
      setComments(prev => [...prev, c]);
      setSocial(prev => (prev ? { ...prev, commentCount: prev.commentCount + 1 } : prev));
      setCommentText('');
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      toast.show({ message: /commented a lot/i.test(message) ? message : "Couldn't post your comment. Please try again." });
    } finally {
      setSending(false);
    }
  };

  const confirmDelete = async () => {
    if (!repo || !photo || !pendingDelete || deleting) return;
    setDeleting(true);
    try {
      if (pendingDelete.kind === 'photo') {
        const path = await repo.deleteWallPhoto(photo.id);
        // Only the owner can remove the file (storage policy); an admin
        // removal leaves it until the account is deleted.
        if (path && isOwner) void removeWallPhotoFile(path);
        setPendingDelete(null);
        toast.show({ message: 'Photo removed' });
        router.back();
      } else {
        const commentId = pendingDelete.commentId;
        await repo.deleteWallPhotoComment(commentId);
        setComments(prev => prev.filter(c => c.id !== commentId));
        setSocial(prev => (prev ? { ...prev, commentCount: Math.max(0, prev.commentCount - 1) } : prev));
        setPendingDelete(null);
      }
    } catch {
      setPendingDelete(null);
      toast.show({ message: pendingDelete.kind === 'photo' ? "Couldn't remove the photo. Please try again." : "Couldn't delete the comment." });
    } finally {
      setDeleting(false);
    }
  };

  const reportKey = (t: ReportTarget) => (t.kind === 'photo' ? 'photo' : t.commentId);
  const submitReport = async (reason: string) => {
    if (!repo || !photo || !reportTarget) return;
    await repo.reportWallContent({
      photoId: photo.id,
      commentId: reportTarget.kind === 'comment' ? reportTarget.commentId : undefined,
      reason,
    });
    setReported(prev => new Set(prev).add(reportKey(reportTarget)));
    setReportTarget(null);
    toast.show({ message: 'Report sent. An admin will review it.' });
  };

  const photoWidth = Math.min(width, MAX_PHOTO_WIDTH);
  const botPad = Platform.OS === 'web' ? spacing.lg : insets.bottom + spacing.sm;

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <KeyboardAvoidingView
        style={[styles.root, { backgroundColor: colors.homeBackground }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScreenHeader
          title="Photo"
          right={photo && canDeletePhoto ? (
            <IconButton
              icon="trash-2"
              accessibilityLabel="Remove photo"
              variant="tinted"
              onPress={() => setPendingDelete({ kind: 'photo' })}
              testID="wall-photo-delete"
            />
          ) : photo && canModerate && !isOwner ? (
            <IconButton
              icon="more-horizontal"
              accessibilityLabel={`More options for @${photo.ownerUsername ?? 'this collector'}`}
              variant="tinted"
              onPress={() => setSafetyOpen(true)}
              testID="wall-photo-more"
            />
          ) : undefined}
        />
        {loading ? null : loadError ? (
          <View style={styles.centred}>
            <ErrorState error={loadError} onRetry={() => setReloadKey(k => k + 1)} />
          </View>
        ) : !photo ? (
          <View style={styles.centred}>
            <Feather name="image" size={40} color={colors.homeMuted} />
            <Text style={[styles.missingTitle, { color: colors.homeInk }]}>Photo not available</Text>
            <Text style={[styles.missingText, { color: colors.homeMuted }]}>
              It may have been removed, or the profile is private.
            </Text>
          </View>
        ) : (
          <>
            <ScrollView
              contentContainerStyle={{ paddingBottom: spacing.xl }}
              keyboardShouldPersistTaps="handled"
            >
              {photo.ownerUsername ? (
                <TouchableOpacity
                  onPress={() => router.push({ pathname: '/collector/[username]', params: { username: photo.ownerUsername! } })}
                  accessibilityRole="link"
                  accessibilityLabel={`View @${photo.ownerUsername}'s profile`}
                  style={styles.owner}
                >
                  <Avatar uri={photo.ownerAvatarUrl} name={photo.ownerUsername} size={36} />
                  <Text style={[styles.ownerName, { color: colors.homeInk }]}>@{photo.ownerUsername}</Text>
                </TouchableOpacity>
              ) : null}

              <Pressable
                onPress={onPhotoPress}
                accessible={false}
                testID="wall-photo-press"
                style={{ alignSelf: 'center' }}
              >
                <Image
                  source={{ uri: wallPhotoUrl(photo.imagePath) }}
                  style={{ width: photoWidth, height: photoWidth / aspect, backgroundColor: colors.homeLine }}
                  contentFit="cover"
                  onLoad={e => {
                    const { width: w, height: h } = e.source;
                    // Keep extreme panoramas/tall shots within sensible bounds.
                    if (w > 0 && h > 0) setAspect(Math.min(Math.max(w / h, 0.6), 2));
                  }}
                  accessibilityLabel={photo.caption ? `Photo: ${photo.caption}` : `Photo by @${photo.ownerUsername ?? 'a collector'}`}
                  testID="wall-photo-image"
                />
                {heartBurst ? (
                  <View pointerEvents="none" style={styles.burst} testID="wall-like-burst">
                    <Ionicons name="heart" size={96} color="#FFFFFF" style={styles.burstIcon} />
                  </View>
                ) : null}
              </Pressable>

              {social ? (
                <View style={styles.actions}>
                  <TouchableOpacity
                    onPress={() => { void setLiked(!social.likedByMe); }}
                    disabled={!userId}
                    accessibilityRole="button"
                    accessibilityLabel={social.likedByMe ? 'Unlike photo' : 'Like photo'}
                    accessibilityState={{ selected: social.likedByMe }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    testID="wall-like-button"
                  >
                    <Ionicons
                      name={social.likedByMe ? 'heart' : 'heart-outline'}
                      size={26}
                      color={social.likedByMe ? colors.destructive : colors.homeInk}
                    />
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => inputRef.current?.focus()}
                    disabled={!userId}
                    accessibilityRole="button"
                    accessibilityLabel="Add a comment"
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Ionicons name="chatbubble-outline" size={24} color={colors.homeInk} />
                  </TouchableOpacity>
                  <View style={{ flex: 1 }} />
                  {!isOwner && userId ? (
                    <TouchableOpacity
                      onPress={() => setReportTarget({ kind: 'photo' })}
                      accessibilityRole="button"
                      accessibilityLabel="Report photo"
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      testID="wall-report-photo"
                    >
                      <Feather name="flag" size={18} color={colors.homeMuted} />
                    </TouchableOpacity>
                  ) : null}
                </View>
              ) : null}

              <View style={styles.meta}>
                {social ? (
                  <Text style={[styles.likes, { color: colors.homeInk }]} testID="wall-like-count">
                    {plural(social.likeCount, 'like')}
                  </Text>
                ) : null}
                {photo.caption ? (
                  <Text style={[styles.caption, { color: colors.homeInk }]}>
                    {photo.ownerUsername ? <Text style={styles.captionName}>@{photo.ownerUsername} </Text> : null}
                    {photo.caption}
                  </Text>
                ) : null}
                <Text style={[styles.date, { color: colors.homeMuted }]}>{formatDate(photo.createdAt, 'long', { market })}</Text>
              </View>

              {social ? (
                <View style={[styles.comments, { borderTopColor: colors.homeLine }]}>
                  <Text style={[styles.commentsHeading, { color: colors.homeMuted }]}>
                    {plural(comments.length, 'COMMENT').toUpperCase()}
                  </Text>
                  {comments.length === 0 ? (
                    <Text style={[styles.noComments, { color: colors.homeMuted }]}>No comments yet. Say something nice!</Text>
                  ) : comments.map(c => {
                    const name = c.authorUsername ?? 'collector';
                    const canDelete = c.authorId === userId || isOwner || isAdmin;
                    const canReport = !!userId && c.authorId !== userId;
                    return (
                      <View key={c.id} style={styles.commentRow} testID="wall-comment">
                        <TouchableOpacity
                          onPress={() => c.authorUsername && router.push({ pathname: '/collector/[username]', params: { username: c.authorUsername } })}
                          accessibilityRole="link"
                          accessibilityLabel={`View @${name}'s profile`}
                        >
                          <Avatar uri={c.authorAvatarUrl} name={name} size={30} />
                        </TouchableOpacity>
                        <View style={styles.commentBody}>
                          <Text style={[styles.commentText, { color: colors.homeInk }]}>
                            <Text style={styles.captionName}>@{name} </Text>
                            {c.body}
                          </Text>
                          <Text style={[styles.commentTime, { color: colors.homeMuted }]}>{timeAgo(c.createdAt, market, now)}</Text>
                        </View>
                        {canReport ? (
                          <TouchableOpacity
                            onPress={() => setReportTarget({ kind: 'comment', commentId: c.id })}
                            accessibilityRole="button"
                            accessibilityLabel={`Report comment by @${name}`}
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          >
                            <Feather name="flag" size={14} color={colors.homeMuted} />
                          </TouchableOpacity>
                        ) : null}
                        {canDelete ? (
                          <TouchableOpacity
                            onPress={() => setPendingDelete({ kind: 'comment', commentId: c.id })}
                            accessibilityRole="button"
                            accessibilityLabel={`Delete comment by @${name}`}
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                          >
                            <Feather name="trash-2" size={14} color={colors.homeMuted} />
                          </TouchableOpacity>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}
            </ScrollView>

            {canInteract ? (
              <View style={[styles.inputBar, { borderTopColor: colors.homeLine, backgroundColor: colors.homeBackground, paddingBottom: botPad }]}>
                <TextInput
                  ref={inputRef}
                  value={commentText}
                  onChangeText={setCommentText}
                  placeholder="Add a comment…"
                  placeholderTextColor={colors.homeMuted + '88'}
                  multiline
                  maxLength={COMMENT_MAX}
                  accessibilityLabel="Add a comment"
                  testID="wall-comment-input"
                  style={[styles.commentInput, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeAqua }]}
                />
                <TouchableOpacity
                  onPress={() => { void sendComment(); }}
                  disabled={!commentText.trim() || sending}
                  accessibilityRole="button"
                  accessibilityLabel="Post comment"
                  testID="wall-comment-send"
                  style={[styles.sendBtn, { backgroundColor: commentText.trim() ? colors.homeCoral : colors.homeAqua }]}
                >
                  {sending
                    ? <ActivityIndicator color={colors.homeSurface} size="small" />
                    : <Feather name="send" size={16} color={commentText.trim() ? colors.homeSurface : colors.homeMuted} />}
                </TouchableOpacity>
              </View>
            ) : null}
          </>
        )}
      </KeyboardAvoidingView>
      <ConfirmDialog
        visible={pendingDelete !== null}
        title={pendingDelete?.kind === 'comment' ? 'Delete comment?' : 'Remove this photo?'}
        message={pendingDelete?.kind === 'comment'
          ? undefined
          : isOwner ? 'It will be taken off your wall.' : 'It will be taken off this collector’s wall.'}
        confirmLabel={deleting ? 'Removing…' : pendingDelete?.kind === 'comment' ? 'Delete' : 'Remove'}
        destructive
        onConfirm={() => { void confirmDelete(); }}
        onCancel={() => setPendingDelete(null)}
      />
      <ReportContentSheet
        visible={reportTarget !== null}
        kind={reportTarget?.kind ?? 'photo'}
        alreadyReported={reportTarget ? reported.has(reportKey(reportTarget)) : false}
        onClose={() => setReportTarget(null)}
        onSubmit={submitReport}
      />
      {photo && !isOwner && canModerate && (
        <UserSafetySheet
          visible={safetyOpen}
          onClose={() => setSafetyOpen(false)}
          target={{ id: photo.userId, username: photo.ownerUsername, avatarUrl: photo.ownerAvatarUrl }}
          onBlocked={() => router.back()}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  centred: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm, padding: spacing.xl },
  missingTitle: { fontSize: 17, fontFamily: 'Inter_600SemiBold' },
  missingText: { fontSize: 14, fontFamily: 'Inter_400Regular', textAlign: 'center' },
  owner: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  ownerName: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  burst: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' },
  burstIcon: { textShadowColor: 'rgba(0,0,0,0.35)', textShadowRadius: 12, textShadowOffset: { width: 0, height: 2 } },
  actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  meta: { paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.xs },
  likes: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  caption: { fontSize: 15, fontFamily: 'Inter_400Regular', lineHeight: 21 },
  captionName: { fontFamily: 'Inter_600SemiBold' },
  date: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  comments: { marginTop: spacing.lg, marginHorizontal: spacing.lg, paddingTop: spacing.md, borderTopWidth: StyleSheet.hairlineWidth, gap: spacing.md },
  commentsHeading: { fontSize: 11, fontFamily: 'Inter_700Bold', letterSpacing: 0.8 },
  noComments: { fontSize: 13, fontFamily: 'Inter_400Regular' },
  commentRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  commentBody: { flex: 1, gap: 2 },
  commentText: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  commentTime: { fontSize: 11, fontFamily: 'Inter_400Regular' },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  commentInput: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: spacing.md,
    paddingTop: 10,
    paddingBottom: 10,
    fontSize: 15,
    fontFamily: 'Inter_400Regular',
  },
  sendBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
});
