/**
 * One wall photo (migration 119): the photo, its caption, who posted it and
 * when. The owner (or an admin) can remove it; anyone else can report or
 * block the collector from the More menu, as on their profile.
 */
import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { Image } from 'expo-image';
import type { WallPhotoDetail } from '@workspace/pin-repository';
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
import { toUserError, type UserError } from '@/utils/userError';
import { removeWallPhotoFile, wallPhotoUrl } from '@/utils/communityPhoto';
import { spacing } from '@/constants/theme';
import { formatDate } from '@/utils/format';
import { useFormatMarket } from '@/hooks/useFormatMarket';

/** Widest the photo is drawn (tablets, wide web). */
const MAX_PHOTO_WIDTH = 720;

export default function WallPhotoScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { width } = useWindowDimensions();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { repo, userId } = useMarketplace();
  const { profile: me } = useProfile();
  const { canModerate } = useBlockedUsers();
  const market = useFormatMarket();

  const [photo, setPhoto] = useState<WallPhotoDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<UserError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [aspect, setAspect] = useState(1);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [safetyOpen, setSafetyOpen] = useState(false);

  useEffect(() => {
    if (!repo || !id) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    repo.getWallPhoto(id)
      .then(p => { if (!cancelled) setPhoto(p); })
      .catch(e => { if (!cancelled) setLoadError(toUserError(e, 'collector')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [repo, id, reloadKey]);

  const isOwner = !!photo && photo.userId === userId;
  const canDelete = isOwner || me?.isAdmin === true;

  const remove = async () => {
    if (!repo || !photo) return;
    setDeleting(true);
    try {
      const path = await repo.deleteWallPhoto(photo.id);
      // Only the owner can remove the file (storage policy); an admin
      // removal leaves it until the account is deleted.
      if (path && isOwner) void removeWallPhotoFile(path);
      setConfirmOpen(false);
      toast.show({ message: 'Photo removed' });
      router.back();
    } catch {
      setConfirmOpen(false);
      toast.show({ message: "Couldn't remove the photo. Please try again." });
    } finally {
      setDeleting(false);
    }
  };

  const photoWidth = Math.min(width, MAX_PHOTO_WIDTH);

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <View style={[styles.root, { backgroundColor: colors.homeBackground }]}>
        <ScreenHeader
          title="Photo"
          right={photo && canDelete ? (
            <IconButton
              icon="trash-2"
              accessibilityLabel="Remove photo"
              variant="tinted"
              onPress={() => setConfirmOpen(true)}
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
          <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxxl }}>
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
            <Image
              source={{ uri: wallPhotoUrl(photo.imagePath) }}
              style={{ width: photoWidth, height: photoWidth / aspect, alignSelf: 'center', backgroundColor: colors.homeLine }}
              contentFit="cover"
              onLoad={e => {
                const { width: w, height: h } = e.source;
                // Keep extreme panoramas/tall shots within sensible bounds.
                if (w > 0 && h > 0) setAspect(Math.min(Math.max(w / h, 0.6), 2));
              }}
              accessibilityLabel={photo.caption ? `Photo: ${photo.caption}` : `Photo by @${photo.ownerUsername ?? 'a collector'}`}
              testID="wall-photo-image"
            />
            <View style={styles.meta}>
              {photo.caption ? (
                <Text style={[styles.caption, { color: colors.homeInk }]}>
                  {photo.ownerUsername ? <Text style={styles.captionName}>@{photo.ownerUsername} </Text> : null}
                  {photo.caption}
                </Text>
              ) : null}
              <Text style={[styles.date, { color: colors.homeMuted }]}>{formatDate(photo.createdAt, 'long', { market })}</Text>
            </View>
          </ScrollView>
        )}
      </View>
      <ConfirmDialog
        visible={confirmOpen}
        title="Remove this photo?"
        message={isOwner ? 'It will be taken off your wall.' : 'It will be taken off this collector’s wall.'}
        confirmLabel={deleting ? 'Removing…' : 'Remove'}
        destructive
        onConfirm={() => { if (!deleting) void remove(); }}
        onCancel={() => setConfirmOpen(false)}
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
  meta: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.xs },
  caption: { fontSize: 15, fontFamily: 'Inter_400Regular', lineHeight: 21 },
  captionName: { fontFamily: 'Inter_600SemiBold' },
  date: { fontSize: 12, fontFamily: 'Inter_400Regular' },
});
