/**
 * "Photos you sent" on My Submissions (#920): each photo a collector sent
 * for a catalogue pin, with what happened to it.
 *
 *   Waiting for review
 *   Approved      now the pin's photo; tap through to the pin
 *   Not used      with the admin's reason, when they gave one
 */
import React from 'react';
import { Image, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import type { ContributedImageStatus } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { radius, spacing } from '@/constants/theme';
import { formatDate } from '@/utils/format';
import type { MyPhotoContribution } from '@/hooks/useMyPhotoContributions';

export const PHOTO_STATUS_LABEL: Record<ContributedImageStatus, string> = {
  pending: 'Waiting for review',
  approved: 'Approved',
  rejected: 'Not used',
};

function statusColor(status: ContributedImageStatus, colors: ReturnType<typeof useColors>): string {
  return status === 'approved' ? colors.owned : status === 'rejected' ? colors.homeSandInk : colors.forTrade;
}

export function PhotoContributionCard({ photo, onOpenPin }: { photo: MyPhotoContribution; onOpenPin?: () => void }) {
  const colors = useColors();
  const market = useFormatMarket();
  const sColor = statusColor(photo.status, colors);
  const title = photo.pinTitle ?? photo.pinhuntId ?? 'A catalogue pin';
  return (
    <View
      testID={`photo-contribution-${photo.id}`}
      style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
    >
      <View style={[styles.thumb, { backgroundColor: colors.homeAqua }]}>
        {photo.thumbUrl
          ? <Image source={{ uri: photo.thumbUrl }} style={styles.thumbImg} resizeMode="cover" accessibilityIgnoresInvertColors />
          : <Feather name="camera" size={22} color={colors.homeMuted} />}
      </View>
      <View style={styles.info}>
        <Text style={[styles.kicker, { color: colors.homeMuted }]}>Photo for</Text>
        <Text style={[styles.title, { color: colors.homeInk }]} numberOfLines={2}>{title}</Text>
        <View style={styles.meta}>
          <View style={[styles.badge, { backgroundColor: sColor + '18' }]}>
            <Text style={[styles.badgeLabel, { color: sColor }]}>{PHOTO_STATUS_LABEL[photo.status]}</Text>
          </View>
          <Text style={[styles.date, { color: colors.homeMuted }]}>
            Sent {formatDate(photo.createdAt, 'medium', { market })}
          </Text>
        </View>

        {photo.status === 'approved' && (
          onOpenPin ? (
            <TouchableOpacity
              onPress={onOpenPin}
              accessibilityRole="link"
              hitSlop={{ top: 6, bottom: 6 }}
              style={[styles.row, { backgroundColor: colors.owned + '14' }]}
            >
              <Feather name="check-circle" size={11} color={colors.owned} />
              <Text style={[styles.rowText, { color: colors.owned }]} numberOfLines={2}>Now this pin’s photo. Thanks!</Text>
              <Feather name="chevron-right" size={12} color={colors.owned} />
            </TouchableOpacity>
          ) : (
            <Text style={[styles.note, { color: colors.owned }]}>Now this pin’s photo. Thanks!</Text>
          )
        )}

        {photo.status === 'rejected' && (
          <View testID="photo-contribution-reason" style={[styles.row, { backgroundColor: colors.homeAqua }]}>
            <Feather name="message-circle" size={11} color={colors.homeMuted} />
            <Text style={[styles.rowText, styles.reason, { color: colors.homeInk }]}>
              {photo.reason ?? 'No reason was given.'}
            </Text>
          </View>
        )}

        {photo.status === 'pending' && (
          <Text style={[styles.note, { color: colors.homeMuted }]}>An admin checks every photo before it goes live.</Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'flex-start', padding: spacing.md, marginBottom: spacing.md, gap: spacing.md, borderWidth: 1, borderRadius: radius.lg },
  thumb: { width: 70, height: 70, borderRadius: radius.sm - 2, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 },
  thumbImg: { width: 70, height: 70 },
  info: { flex: 1, minWidth: 0, gap: spacing.xs },
  kicker: { fontSize: 11, fontFamily: 'Inter_500Medium' },
  title: { fontSize: 14, fontFamily: 'Inter_600SemiBold', lineHeight: 19 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  badge: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: radius.sm - 4 },
  badgeLabel: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  date: { fontSize: 11, fontFamily: 'Inter_400Regular' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 5, paddingHorizontal: 7, paddingVertical: 6, marginTop: 2, borderRadius: 6 },
  rowText: { flex: 1, fontSize: 11.5, fontFamily: 'Inter_600SemiBold', lineHeight: 15 },
  reason: { fontFamily: 'Inter_400Regular' },
  note: { fontSize: 11.5, fontFamily: 'Inter_400Regular', lineHeight: 15, marginTop: 2 },
});
