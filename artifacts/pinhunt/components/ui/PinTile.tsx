/**
 * PinTile — the one pin tile for every pin grid (UX-043, #126): square image,
 * one-line title, and optional corner slots:
 *   top-left     ×N copies, or a camera badge when the pin has no catalogue photo
 *   top-right    collection status (Owned ✓, For Trade ⇄, ISO bookmark);
 *                ⇄ N when only N of the copies are For Trade (#1098)
 *   bottom-right selection tick (select mode) or the quick-add "+"
 *   bottom-left  "Missing" tag on a set's pins you don't have (with a dashed outline)
 * `onTitlePress` makes the name its own "View details" link, so a tile
 * whose tap selects can still open the pin (#377).
 * `framed` puts the photo on a white square inside the lilac frame (boards).
 * `soldLabel` adds a small "UK sold ~£12" line under the name (#915).
 * Screen readers hear one label: "Title, Owned, 2 copies, photo needed".
 * Images go through expo-image (memory + disk cache).
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View, type AccessibilityActionEvent, type AccessibilityActionInfo, type ImageSourcePropType } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { PLACEHOLDER_IMAGE } from '@/utils/pinImage';
import { PinImage } from './PinImage';
import { fontScale, radius, spacing } from '@/constants/theme';
import type { CollectionStatus } from '@/types/pin';
import { STATUS_BADGE } from './StatusBadge';

type ActiveStatus = Exclude<CollectionStatus, 'none'>;

const STATUS_ICON: Record<ActiveStatus, keyof typeof Feather.glyphMap> = {
  owned: 'check',
  for_trade: 'repeat',
  wanted: 'bookmark',
};

export interface PinTileProps {
  title: string;
  /**
   * Shorter text for the caption, e.g. the variant name on a set's page
   * (#43). VoiceOver still reads the full `title`.
   */
  displayTitle?: string;
  /** Caption lines: 1 (default) or 2, which also uses 12 pt (#43). */
  titleLines?: 1 | 2;
  imageUrl?: string;
  size: number;
  onPress: () => void;
  onLongPress?: () => void;
  /** Collection status for the top-right marker. */
  status?: CollectionStatus;
  /** Copies owned; ×N top-left when above 1. */
  copies?: number;
  /** For Trade copies when only some are (splitForTrade): shown next to the ⇄. */
  splitCopies?: number;
  /**
   * Tile-within-a-tile (UX-067b, #342): the photo sits on a white inner square
   * inside the lilac frame, like the board cards on My Collection.
   */
  framed?: boolean;
  /** Fade the artwork (e.g. a pin that can't be picked); markers stay full strength. */
  dimmed?: boolean;
  /**
   * A set's pin you don't have yet: dashed outline and a "Missing" tag, so the
   * state never relies on colour or fading alone (UX-048). Artwork stays full colour.
   */
  missing?: boolean;
  /** Camera badge top-left: no catalogue photo yet (photo contributors). */
  photoNeeded?: boolean;
  /** Select mode: true/false makes the tile a checkbox with a tick; undefined outside select mode. */
  selected?: boolean;
  /** In select mode, a tile that can't be selected (e.g. already owned). */
  selectionDisabled?: boolean;
  /** Small "+" bottom-right (outside select mode). */
  onQuickAdd?: () => void;
  quickAddLabel?: string;
  /** VoiceOver custom actions, e.g. the long-press quick actions (UX-016). */
  accessibilityActions?: AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
  /**
   * The name becomes a separate link that opens the pin (#377): for tiles
   * whose tap selects. Works on tiles that can't be selected, too.
   */
  onTitlePress?: () => void;
  /** "UK sold ~£12": a published sold value for the home market (#915). Nothing when absent. */
  soldLabel?: string;
}

const VIEW_DETAILS = { name: 'viewDetails', label: 'View details' };
// With the link's padding, a touch area of at least 44 pt tall.
const TITLE_HIT_SLOP = { top: 6, bottom: 10, left: 0, right: 0 };

/** "Title, Owned, 2 copies, photo needed" — what VoiceOver reads for the tile. */
export function pinTileLabel(p: Pick<PinTileProps, 'title' | 'status' | 'copies' | 'splitCopies' | 'photoNeeded' | 'missing' | 'soldLabel'>): string {
  const split = p.status === 'for_trade' && p.splitCopies;
  const status = p.status && p.status !== 'none' && !split ? STATUS_BADGE[p.status].label : null;
  const copies = split && p.copies ? `${p.splitCopies} of ${p.copies} copies for trade`
    : split ? `${p.splitCopies} for trade`
    : p.copies && p.copies > 1 ? `${p.copies} copies` : null;
  return [p.title, status, p.missing ? 'missing' : null, copies, p.photoNeeded ? 'photo needed' : null, p.soldLabel ?? null]
    .filter(Boolean)
    .join(', ');
}

export function PinTile(props: PinTileProps) {
  const {
    title, displayTitle, titleLines = 1, imageUrl, size, onPress, onLongPress, status, copies, splitCopies, framed, dimmed, missing, photoNeeded,
    selected, selectionDisabled, onQuickAdd, quickAddLabel, accessibilityActions, onAccessibilityAction, onTitlePress, soldLabel,
  } = props;
  const colors = useColors();
  const marker: ActiveStatus | null = status && status !== 'none' ? status : null;
  const markerColor = marker === 'for_trade' ? colors.forTrade : marker === 'wanted' ? colors.wanted : colors.owned;
  const selecting = selected !== undefined;
  const source: ImageSourcePropType = imageUrl ? { uri: imageUrl } : PLACEHOLDER_IMAGE;
  const actions = onTitlePress ? [...(accessibilityActions ?? []), VIEW_DETAILS] : accessibilityActions;
  const onAction = onTitlePress
    ? (event: AccessibilityActionEvent) => {
        if (event.nativeEvent.actionName === VIEW_DETAILS.name) onTitlePress();
        else onAccessibilityAction?.(event);
      }
    : onAccessibilityAction;
  const caption = (
    <Text
      numberOfLines={titleLines}
      maxFontSizeMultiplier={fontScale.dense}
      style={[
        styles.name,
        titleLines === 2 && styles.nameTwoLines,
        onTitlePress
          ? [styles.nameLink, { color: colors.homeCoral, textDecorationColor: colors.homeCoral }]
          : { color: dimmed ? colors.homeMuted : colors.homeInk },
      ]}
    >
      {displayTitle || title}
    </Text>
  );

  const sold = soldLabel ? (
    <Text
      testID="pin-tile-sold"
      numberOfLines={1}
      maxFontSizeMultiplier={fontScale.dense}
      style={[styles.sold, { color: colors.homeMuted }]}
    >
      {soldLabel}
    </Text>
  ) : null;

  const tile = (
    <TouchableOpacity
      onPress={onPress}
      onLongPress={onLongPress}
      activeOpacity={selecting && selectionDisabled ? 1 : 0.85}
      style={{ width: size }}
      accessibilityRole={selecting ? 'checkbox' : 'button'}
      accessibilityState={selecting ? (selectionDisabled ? { checked: !!selected, disabled: true } : { checked: !!selected }) : undefined}
      accessibilityLabel={pinTileLabel(props)}
      accessibilityActions={actions}
      onAccessibilityAction={onAction}
    >
      <View style={{ width: size, height: size }}>
        {/* Only the artwork fades; the markers stay full strength. */}
        <View
          style={[
            styles.imageWrap,
            { width: size, height: size, backgroundColor: colors.homeAqua, opacity: dimmed ? 0.5 : 1 },
            framed && [styles.frame, { borderColor: colors.homeLine }],
            missing && [styles.missingOutline, { borderColor: colors.homeMuted }],
          ]}
        >
          {/* The tile is read as one element, so the artwork itself stays silent. */}
          {framed ? (
            <View style={[styles.inner, { backgroundColor: colors.homeSurface }]}>
              <PinImage source={source} accessible={false} style={styles.image} contentFit="contain" transition={120} />
            </View>
          ) : (
            <PinImage source={source} accessible={false} style={styles.image} contentFit="contain" transition={120} />
          )}
        </View>
        {selected && <View pointerEvents="none" style={[styles.selectedRing, { width: size, height: size, borderColor: colors.homeCoral }]} />}
        {marker && (
          <View style={[styles.statusMarker, marker === 'for_trade' && !!splitCopies && styles.splitMarker, { backgroundColor: markerColor }]}>
            <Feather name={STATUS_ICON[marker]} size={9} color={colors.homeSurface} />
            {marker === 'for_trade' && !!splitCopies && (
              <Text maxFontSizeMultiplier={fontScale.badge} style={[styles.copiesLabel, { color: colors.homeSurface }]}>{splitCopies}</Text>
            )}
          </View>
        )}
        {copies != null && copies > 1 ? (
          <View style={[styles.copies, { backgroundColor: colors.homeInk }]}>
            <Text maxFontSizeMultiplier={fontScale.badge} style={[styles.copiesLabel, { color: colors.homeSurface }]}>×{copies}</Text>
          </View>
        ) : photoNeeded ? (
          <View style={[styles.photoBadge, { backgroundColor: colors.homeSurface + 'F2', borderColor: colors.homeCoral }]}>
            <Feather name="camera" size={10} color={colors.homeCoral} />
          </View>
        ) : null}
        {missing && (
          <View pointerEvents="none" style={[styles.missingTag, { backgroundColor: colors.homeSurface + 'F2', borderColor: colors.homeLine }]}>
            <Text maxFontSizeMultiplier={fontScale.badge} style={[styles.missingLabel, { color: colors.homeMuted }]}>Missing</Text>
          </View>
        )}
        {selecting ? (
          !selectionDisabled && (
            <View
              pointerEvents="none"
              style={[styles.selectCircle, selected
                ? { backgroundColor: colors.homeCoral, borderColor: colors.homeCoral }
                : { backgroundColor: colors.homeSurface + 'E6', borderColor: colors.homeLine }]}
            >
              {selected && <Feather name="check" size={12} color={colors.homeSurface} />}
            </View>
          )
        ) : onQuickAdd ? (
          <TouchableOpacity
            onPress={e => { e.stopPropagation?.(); onQuickAdd(); }}
            hitSlop={13}
            accessibilityRole="button"
            accessibilityLabel={quickAddLabel ?? `Quick add ${title}`}
            style={[styles.addBadge, { backgroundColor: colors.homeCoral }]}
          >
            <Feather name="plus" size={11} color={colors.homeSurface} />
          </TouchableOpacity>
        ) : null}
      </View>
      {!onTitlePress && caption}
      {!onTitlePress && sold}
    </TouchableOpacity>
  );
  if (!onTitlePress) return tile;

  return (
    <View style={{ width: size }}>
      {tile}
      <TouchableOpacity
        onPress={onTitlePress}
        hitSlop={TITLE_HIT_SLOP}
        style={styles.titleLink}
        accessibilityRole="button"
        accessibilityLabel={`View details for ${title}`}
      >
        {caption}
      </TouchableOpacity>
      {sold}
    </View>
  );
}

const styles = StyleSheet.create({
  imageWrap: { borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', padding: spacing.sm, overflow: 'hidden' },
  image: { width: '100%', height: '100%' },
  frame: { borderRadius: radius.lg, borderWidth: 1, padding: 5 },
  inner: { width: '100%', height: '100%', borderRadius: radius.sm, padding: spacing.xs, overflow: 'hidden' },
  selectedRing: { position: 'absolute', top: 0, left: 0, borderWidth: 2.5, borderRadius: radius.md },
  statusMarker: { position: 'absolute', top: 5, right: 5, width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  splitMarker: { width: 'auto', height: 'auto', minHeight: 16, flexDirection: 'row', gap: 3, paddingHorizontal: 5, paddingVertical: 1 },
  copies: { position: 'absolute', top: 5, left: 5, borderRadius: radius.pill, paddingHorizontal: 5, paddingVertical: 1 },
  copiesLabel: { fontSize: 9.5, fontFamily: 'Inter_700Bold' },
  photoBadge: { position: 'absolute', top: 5, left: 5, width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  selectCircle: { position: 'absolute', bottom: 5, right: 5, width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  addBadge: { position: 'absolute', bottom: 5, right: 5, width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  missingOutline: { borderWidth: 1.5, borderStyle: 'dashed' },
  missingTag: { position: 'absolute', bottom: 5, left: 5, borderRadius: radius.pill, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 5, paddingVertical: 1 },
  missingLabel: { fontSize: 9.5, fontFamily: 'Inter_700Bold' },
  name: { fontSize: 11, fontFamily: 'Inter_600SemiBold', marginTop: 6, textAlign: 'center' },
  // Two lines reserved, so tiles in a row line up whatever the caption length.
  nameTwoLines: { fontSize: 12, lineHeight: 15, minHeight: 30 },
  nameLink: { textDecorationLine: 'underline' },
  titleLink: { paddingBottom: 6 },
  sold: { fontSize: 10.5, fontFamily: 'Inter_500Medium', marginTop: 2, textAlign: 'center' },
});
