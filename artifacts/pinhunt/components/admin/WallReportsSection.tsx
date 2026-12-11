/**
 * Community Moderation: reported wall photos and wall comments (migration
 * 124). Each item shows what was reported, by how many people and why; an
 * admin can open the photo, remove the content, or dismiss the reports.
 * Self-contained (loads its own data) so the moderation screen only needs to
 * pass a refresh key. Renders nothing when there are no open reports.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import type { IUserPinRepository, ReportedWallContent } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { Avatar } from '@/components/Avatar';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { WallPhotoImage } from '@/components/WallPhotoImage';
import { removeWallPhotoFile } from '@/utils/communityPhoto';

const keyOf = (r: ReportedWallContent) => r.commentId ?? `photo:${r.photoId}`;

type Pending = { action: 'remove' | 'dismiss'; item: ReportedWallContent };

export function WallReportsSection({ repo, refreshKey }: { repo: IUserPinRepository | null; refreshKey: number }) {
  const colors = useColors();
  const router = useRouter();
  const [items, setItems] = useState<ReportedWallContent[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!repo) return;
    let cancelled = false;
    repo.getReportedWallContent()
      .then(rows => { if (!cancelled) setItems(rows); })
      // A failure here must not hide the rest of the moderation queues.
      .catch(() => {});
    return () => { cancelled = true; };
  }, [repo, refreshKey]);

  const act = useCallback(async () => {
    if (!repo || !pending) return;
    const { action, item } = pending;
    setPending(null);
    setBusyKey(keyOf(item));
    setError(null);
    try {
      if (action === 'dismiss') {
        await repo.dismissWallReports({ photoId: item.photoId, commentId: item.commentId });
        setItems(prev => prev.filter(r => keyOf(r) !== keyOf(item)));
      } else if (item.commentId) {
        await repo.deleteWallPhotoComment(item.commentId);
        setItems(prev => prev.filter(r => keyOf(r) !== keyOf(item)));
      } else {
        // Removing a photo also removes its comments and their reports.
        const path = await repo.deleteWallPhoto(item.photoId);
        // Admins may delete the file too (123), so a removed photo is gone for good.
        if (path) void removeWallPhotoFile(path);
        setItems(prev => prev.filter(r => r.photoId !== item.photoId));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not complete that action.');
    } finally {
      setBusyKey(null);
    }
  }, [repo, pending]);

  if (items.length === 0) return null;

  return (
    <View style={{ gap: 8 }} testID="admin-wall-reports">
      <Text style={[styles.heading, { color: colors.homeMuted }]}>
        REPORTED WALL PHOTOS & COMMENTS ({items.length})
      </Text>
      {error ? <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text> : null}
      {items.map(item => {
        const busy = busyKey === keyOf(item);
        const name = item.authorUsername ?? 'collector';
        const what = item.commentId ? 'Comment' : 'Photo';
        return (
          <TouchableOpacity
            key={keyOf(item)}
            activeOpacity={0.85}
            onPress={() => router.push({ pathname: '/wall/[id]', params: { id: item.photoId } })}
            accessibilityRole="button"
            accessibilityLabel={`Open reported ${what.toLowerCase()} by @${name}`}
            style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
          >
            <View style={[styles.banner, { backgroundColor: colors.destructive + '12', borderColor: colors.destructive + '30' }]}>
              <Feather name="flag" size={12} color={colors.destructive} />
              <Text style={[styles.bannerText, { color: colors.destructive }]} numberOfLines={1}>
                Wall {what.toLowerCase()} reported {item.reportCount > 1 ? `${item.reportCount}× ` : ''}
                {item.reasons.length > 0 ? `· ${item.reasons.join(', ')}` : ''}
              </Text>
            </View>
            <View style={styles.row}>
              <WallPhotoImage
                path={item.imagePath}
                style={[styles.thumb, { backgroundColor: colors.homeLine }]}
                contentFit="cover"
                accessible={false}
              />
              <View style={{ flex: 1, gap: 4 }}>
                <View style={styles.row}>
                  <Avatar uri={item.authorAvatarUrl} name={name} size={22} />
                  <Text style={[styles.author, { color: colors.homeInk }]} numberOfLines={1}>@{name}</Text>
                </View>
                {item.commentBody ? (
                  <Text style={[styles.snippet, { color: colors.homeInk }]} numberOfLines={3}>{item.commentBody}</Text>
                ) : null}
              </View>
            </View>
            <View style={styles.row}>
              <View style={{ flex: 1 }} />
              {busy ? <ActivityIndicator size="small" color={colors.homeMuted} /> : (
                <>
                  <TouchableOpacity
                    onPress={() => setPending({ action: 'dismiss', item })}
                    accessibilityRole="button"
                    accessibilityLabel={`Dismiss reports on ${what.toLowerCase()} by @${name}`}
                    style={[styles.btn, { backgroundColor: colors.homeMuted + '12', borderColor: colors.homeLine }]}
                  >
                    <Feather name="check" size={13} color={colors.homeMuted} />
                    <Text style={[styles.btnLabel, { color: colors.homeMuted }]}>Dismiss</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setPending({ action: 'remove', item })}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${what.toLowerCase()} by @${name}`}
                    style={[styles.btn, { backgroundColor: colors.destructive + '12', borderColor: colors.destructive + '30' }]}
                  >
                    <Feather name="trash-2" size={13} color={colors.destructive} />
                    <Text style={[styles.btnLabel, { color: colors.destructive }]}>Remove</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </TouchableOpacity>
        );
      })}
      <ConfirmDialog
        visible={pending !== null}
        title={pending?.action === 'dismiss'
          ? 'Dismiss these reports?'
          : pending?.item.commentId ? 'Remove this comment?' : 'Remove this photo?'}
        message={pending?.action === 'remove' && !pending.item.commentId
          ? 'It is taken off the collector’s wall, with its likes and comments.'
          : undefined}
        confirmLabel={pending?.action === 'dismiss' ? 'Dismiss' : 'Remove'}
        destructive={pending?.action === 'remove'}
        onConfirm={() => { void act(); }}
        onCancel={() => setPending(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  heading: { fontSize: 11, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.8 },
  error: { fontSize: 12, fontFamily: 'Inter_500Medium' },
  card: { borderWidth: 1, borderRadius: 14, padding: 14, gap: 10 },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 6, borderWidth: 1, borderRadius: 8 },
  bannerText: { flex: 1, fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  thumb: { width: 64, height: 64, borderRadius: 8 },
  author: { flex: 1, fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  snippet: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },
  btn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 6, borderWidth: 1, borderRadius: 8, minWidth: 84, justifyContent: 'center' },
  btnLabel: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
});
