/**
 * One photo on the bulk batch screen's Check list (#1055): the seller's photo
 * and the catalogue pin as equal squares, the pin's title and set · year · LE,
 * and two plain reasons (picture, listing) instead of a percentage.
 *
 * Tapping anywhere on the card ticks it. Press and hold either photo to see
 * both large. Under it, the next two suggestions: tapping one makes it the
 * match and ticks the card (sent when the reviewer says Yes). "Find pin"
 * opens the set and search.
 */
import React from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import { Chip, type ChipTone } from '@/components/ui/Chip';
import { Button } from '@/components/ui/Button';
import {
  listingReason, pickPicture, pictureReason, setLine,
  type Candidate, type ItemDetail, type ListItem, type ReasonTone,
} from '@/components/admin/bulkMatcher';
import type { ZoomPair } from '@/components/admin/BulkZoomOverlay';

const TONE: Record<ReasonTone, ChipTone> = { good: 'owned', close: 'coralDeep', muted: 'neutral', warn: 'wanted' };

/** The two suggestions offered under a card: the matcher's candidates other than the one shown. */
export function nextSuggestions(detail: ItemDetail | undefined, current: Candidate | undefined): Candidate[] {
  return (detail?.item.candidates ?? []).filter((c) => c.pinhuntId !== current?.pinhuntId).slice(0, 2);
}

export interface CheckCardProps {
  item: ListItem;
  detail?: ItemDetail;
  /** The pin this photo will be confirmed as (the top suggestion unless the reviewer chose another). */
  choice?: Candidate;
  ticked: boolean;
  /** Keyboard focus (web/iPad): Space ticks it, 1/2 use a suggestion, F finds a pin. */
  focused?: boolean;
  error?: string;
  onToggle: () => void;
  onUse: (c: Candidate) => void;
  onFind: () => void;
  onZoom: (pair: ZoomPair | null) => void;
  onFocus?: () => void;
}

export function BulkCheckCard({ item, detail, choice, ticked, focused, error, onToggle, onUse, onFind, onZoom, onFocus }: CheckCardProps) {
  const colors = useColors();
  const refs = detail?.pinAndPop ?? {};
  const isTop = !!choice && choice.pinhuntId === detail?.item.candidates[0]?.pinhuntId;
  const catalogue = choice ? pickPicture(choice, refs) : null;
  const picture = choice && detail ? pictureReason(detail.item, isTop) : null;
  const listing = detail ? listingReason(choice, detail.listing) : null;
  const others = nextSuggestions(detail, choice);
  const canTick = !!choice;
  const title = choice?.title ?? item.original_filename ?? 'This photo';
  const pair: ZoomPair = { seller: item.originalUrl, catalogue, title };

  const photo = (uri: string | null, caption: string, dark: boolean, k: string) => (
    <View style={styles.photoCol} key={k}>
      <Pressable
        onPress={() => { onFocus?.(); if (canTick) onToggle(); }}
        onLongPress={() => onZoom(pair)}
        onPressOut={() => onZoom(null)}
        delayLongPress={300}
        accessible={false}
        testID={`${k}-photo-${item.id}`}
        style={[styles.photo, { backgroundColor: dark ? colors.homeTeal : colors.homeSurface, borderColor: colors.homeLine }]}
      >
        {uri ? <Image source={{ uri }} style={styles.img} resizeMode="contain" /> : (
          <View style={styles.empty}>
            {k === 'catalogue' && !detail ? <ActivityIndicator color={colors.homeCoral} />
              : <Feather name="image" size={20} color={colors.homeMuted} />}
            {k === 'catalogue' && detail && !choice ? <Text style={[styles.small, { color: colors.homeMuted }]}>No match yet</Text> : null}
          </View>
        )}
      </Pressable>
      <Text style={[styles.small, { color: colors.homeMuted }]}>{caption}</Text>
    </View>
  );

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: colors.homeSurface,
          borderColor: ticked ? colors.homeCoral : colors.homeLine,
          borderWidth: ticked ? 2 : 1,
          // Keyboard focus: a ring outside the card's own border.
          outlineColor: colors.homeCoralDeep, outlineWidth: focused ? 2 : 0, outlineStyle: 'solid', outlineOffset: 2,
        } as object,
      ]}
    >
      <Pressable
        onPress={() => { onFocus?.(); if (canTick) onToggle(); }}
        disabled={!canTick}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: ticked, disabled: !canTick }}
        accessibilityLabel={choice
          ? `${title}. ${[picture?.label, listing?.label].filter(Boolean).join('. ')}. ${ticked ? 'Ticked' : 'Not ticked'}`
          : `${title}. No match yet`}
        accessibilityHint={canTick ? 'Ticks the photo for Yes. Press and hold a photo to zoom.' : undefined}
        accessibilityActions={[{ name: 'longpress', label: 'Zoom both photos' }]}
        onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'longpress') onZoom(pair); }}
        testID={`check-card-${item.id}`}
        style={styles.body}
      >
        <View style={styles.photos}>
          {photo(item.originalUrl, "Seller's photo", true, 'seller')}
          {photo(catalogue, 'Catalogue', false, 'catalogue')}
          {canTick ? (
            <View pointerEvents="none" style={[styles.tick, {
              backgroundColor: ticked ? colors.homeCoral : colors.homeSurface,
              borderColor: ticked ? colors.homeCoral : colors.homeMuted,
            }]}>
              {ticked ? <Feather name="check" size={20} color={colors.homeSurface} /> : null}
            </View>
          ) : null}
        </View>

        <View style={{ gap: 2 }}>
          <Text style={[styles.title, { color: colors.homeInk }]} numberOfLines={2}>{title}</Text>
          {choice && setLine(choice) ? (
            <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={2}>{setLine(choice)}</Text>
          ) : null}
          {!detail ? <Text style={[styles.meta, { color: colors.homeMuted }]}>Loading…</Text> : null}
        </View>

        {picture || listing || item.status === 'flagged' ? (
          <View style={styles.chips}>
            {picture ? <Chip label={picture.label} tone={TONE[picture.tone]} icon="image" size="sm" /> : null}
            {listing ? <Chip label={listing.label} tone={TONE[listing.tone]} icon="tag" size="sm" /> : null}
            {item.status === 'flagged' ? <Chip label="Flagged" tone="wanted" icon="flag" size="sm" /> : null}
          </View>
        ) : null}
        {detail?.multiPin ? (
          <Text style={[styles.meta, { color: colors.destructive }]}>
            This photo shows several pins, so it can't be one pin's photo. Find pin → Skip photo.
          </Text>
        ) : null}
      </Pressable>

      <View style={styles.orRow}>
        {others.length ? <Text style={[styles.meta, { color: colors.homeMuted }]}>Or:</Text> : null}
        {others.map((c) => {
          const uri = pickPicture(c, refs);
          return (
            <Pressable
              key={c.pinhuntId}
              onPress={() => { onFocus?.(); onUse(c); }}
              accessibilityRole="button"
              accessibilityLabel={`Use ${c.title}`}
              hitSlop={2}
              style={[styles.alt, { borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
            >
              {uri ? <Image source={{ uri }} style={styles.img} resizeMode="contain" /> : (
                <Text style={[styles.altText, { color: colors.homeMuted }]} numberOfLines={3}>{c.title}</Text>
              )}
            </Pressable>
          );
        })}
        <View style={{ flex: 1 }} />
        <Button label="Find pin" icon="search" variant={choice ? 'secondary' : 'primary'} size="compact" fullWidth={false}
          onPress={() => { onFocus?.(); onFind(); }} accessibilityLabel={`Find pin for ${item.original_filename ?? 'this photo'}`} />
      </View>
      {error ? <Text style={[styles.meta, { color: colors.destructive }]}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: radius.lg, padding: spacing.md, gap: spacing.sm, width: '100%' },
  body: { gap: spacing.sm },
  photos: { flexDirection: 'row', gap: 10 },
  photoCol: { flex: 1, gap: 3 },
  photo: { width: '100%', aspectRatio: 1, borderRadius: radius.md, borderWidth: 1, overflow: 'hidden' },
  img: { width: '100%', height: '100%' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4 },
  // 32 pt box; the whole card is its 44 pt target.
  tick: { position: 'absolute', top: 6, right: 6, width: 32, height: 32, borderRadius: 9, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 15, fontFamily: 'Inter_600SemiBold', lineHeight: 20 },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  small: { fontSize: 11, fontFamily: 'Inter_500Medium' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  orRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexWrap: 'wrap' },
  alt: { width: 48, height: 48, borderRadius: radius.sm, borderWidth: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  altText: { fontSize: 8, textAlign: 'center' },
});
