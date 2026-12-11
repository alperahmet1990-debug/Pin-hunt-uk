/**
 * ProfileWallGrid — a collector's wall (migration 123) as an Instagram-style
 * grid of square photos: plain pictures of their pinboards, newest first.
 * No recognition or pin matching. Used on the Profile tab (own wall, with an
 * "Add photo" tile) and on /collector/[username] (someone else's).
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { WallPhoto } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { PinImage } from '@/components/ui/PinImage';
import { SkeletonGrid } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { pinGridColumns } from '@/components/ui/PinGrid';
import { radius, spacing } from '@/constants/theme';
import { wallPhotoUrl } from '@/utils/communityPhoto';

/** Instagram-tight gaps between photos. */
export const WALL_GUTTER = 3;

export function wallTileSize(width: number, columns: number, sidePadding: number = spacing.lg): number {
  return Math.floor((width - sidePadding * 2 - WALL_GUTTER * (columns - 1)) / columns);
}

export function ProfileWallGrid({
  title = 'WALL',
  photos,
  loading,
  error,
  hasMore,
  loadingMore,
  onOpen,
  onAdd,
  onLoadMore,
  onRetry,
  emptyText,
  headerAction,
}: {
  title?: string;
  photos: WallPhoto[];
  loading: boolean;
  error?: boolean;
  hasMore?: boolean;
  loadingMore?: boolean;
  onOpen: (photo: WallPhoto) => void;
  /** Own wall: shows an "Add photo" tile first. */
  onAdd?: () => void;
  onLoadMore?: () => void;
  onRetry?: () => void;
  /** Shown when there are no photos; the section hides when omitted. */
  emptyText?: string;
  /** Drawn at the right of the title row (e.g. the owner's "Activity" link). */
  headerAction?: React.ReactNode;
}) {
  const colors = useColors();
  const { width } = useWindowDimensions();
  // Always 3 across on phones, like Instagram; more on tablets and wide web.
  const columns = pinGridColumns(width);
  const size = wallTileSize(width, columns);

  if (!loading && !error && photos.length === 0 && !onAdd && !emptyText) return null;

  return (
    <View style={styles.section} testID="profile-wall">
      <View style={styles.titleRow}>
        <Text accessibilityRole="header" style={[styles.label, { color: colors.homeMuted }]}>
          {title}{loading || photos.length === 0 ? '' : ` (${photos.length}${hasMore ? '+' : ''})`}
        </Text>
        {headerAction}
      </View>
      {loading ? (
        <SkeletonGrid sidePadding={0} tileSize={size} columns={columns} gap={WALL_GUTTER} rows={1} label="Loading wall photos" />
      ) : error ? (
        <View style={[styles.notice, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
          <Text style={[styles.noticeText, { color: colors.homeMuted }]}>Couldn't load photos.</Text>
          {onRetry ? <Button label="Try again" variant="secondary" size="compact" fullWidth={false} onPress={onRetry} /> : null}
        </View>
      ) : (
        <>
          <View style={[styles.grid, { gap: WALL_GUTTER }]}>
            {onAdd ? (
              <Pressable
                onPress={onAdd}
                accessibilityRole="button"
                accessibilityLabel="Add a photo to your wall"
                testID="wall-add-tile"
                style={({ pressed }) => [
                  styles.addTile,
                  {
                    width: size,
                    height: size,
                    borderColor: colors.homeCoral + '66',
                    backgroundColor: pressed ? colors.homeCoral + '1F' : colors.homeCoral + '10',
                  },
                ]}
              >
                <Feather name="plus" size={26} color={colors.homeCoral} />
                <Text style={[styles.addText, { color: colors.homeCoral }]}>Add photo</Text>
              </Pressable>
            ) : null}
            {photos.map(photo => (
              <Pressable
                key={photo.id}
                onPress={() => onOpen(photo)}
                accessibilityRole="imagebutton"
                accessibilityLabel={photo.caption ? `Wall photo: ${photo.caption}` : 'Wall photo'}
                testID="wall-photo-tile"
                style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
              >
                <PinImage
                  source={{ uri: wallPhotoUrl(photo.imagePath) }}
                  recyclingKey={photo.id}
                  style={{ width: size, height: size, backgroundColor: colors.homeLine }}
                  contentFit="cover"
                  accessible={false}
                />
              </Pressable>
            ))}
          </View>
          {photos.length === 0 && emptyText ? (
            <Text style={[styles.empty, { color: colors.homeMuted }]}>{emptyText}</Text>
          ) : null}
          {hasMore && onLoadMore ? (
            loadingMore ? (
              <ActivityIndicator color={colors.homeCoral} style={styles.more} />
            ) : (
              <Button label="Show more" variant="secondary" size="compact" fullWidth={false} onPress={onLoadMore} style={styles.more} />
            )
          ) : null}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { marginHorizontal: spacing.lg, marginTop: spacing.xl, gap: spacing.sm },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  label: { fontSize: 11, fontFamily: 'Inter_700Bold', letterSpacing: 0.8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  addTile: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderRadius: radius.sm,
  },
  addText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  empty: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
    padding: spacing.md,
    borderWidth: 1,
    borderRadius: radius.md,
  },
  noticeText: { fontSize: 13, fontFamily: 'Inter_400Regular', flexShrink: 1 },
  more: { alignSelf: 'center', marginTop: spacing.sm },
});
