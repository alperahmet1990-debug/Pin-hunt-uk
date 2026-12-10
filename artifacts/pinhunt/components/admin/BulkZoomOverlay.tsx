/**
 * Press and hold a photo on a Check card (#1055): the seller's photo and the
 * catalogue pin together, as large as the screen allows. Side by side on a
 * wide screen; one above the other on a phone held upright, where side by
 * side would hardly be bigger than the card. Closes on release or a tap.
 *
 * Drawn as an overlay inside the screen rather than a Modal, so opening it
 * doesn't take the touch away from the finger still holding the photo
 * (its release is what closes it).
 */
import React from 'react';
import { Image, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';

export interface ZoomPair { seller: string | null; catalogue: string | null; title: string }

export function BulkZoomOverlay({ pair, onClose }: { pair: ZoomPair | null; onClose: () => void }) {
  const colors = useColors();
  const { width, height } = useWindowDimensions();
  if (!pair) return null;
  const wide = width >= height * 0.9;
  const pad = spacing.lg;
  const side = wide
    ? Math.floor(Math.min((width - pad * 3) / 2, height - 140))
    : Math.floor(Math.min(width - pad * 2, (height - 160) / 2));
  const tile = (uri: string | null, label: string, dark: boolean) => (
    <View style={{ gap: 6, width: side }}>
      <View style={[styles.tile, { width: side, height: side, backgroundColor: dark ? colors.homeTeal : colors.homeSurface }]}>
        {uri ? <Image source={{ uri }} style={styles.img} resizeMode="contain" /> : (
          <View style={styles.empty}><Feather name="image" size={28} color={colors.homeMuted} /></View>
        )}
      </View>
      <Text style={[styles.caption, { color: colors.homeHeroText }]}>{label}</Text>
    </View>
  );
  return (
    <Pressable
      onPress={onClose}
      accessibilityRole="button"
      accessibilityLabel={`Both photos of ${pair.title}, large. Tap to close.`}
      accessibilityViewIsModal
      testID="zoom-overlay"
      style={[StyleSheet.absoluteFill, styles.backdrop]}
    >
      <View style={[styles.pair, { flexDirection: wide ? 'row' : 'column' }]}>
        {tile(pair.seller, "Seller's photo", true)}
        {tile(pair.catalogue, 'Catalogue', false)}
      </View>
      <Text style={[styles.title, { color: colors.homeHeroText }]} numberOfLines={2}>{pair.title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  backdrop: { backgroundColor: 'rgba(10,12,24,0.88)', alignItems: 'center', justifyContent: 'center', gap: spacing.md, zIndex: 20, elevation: 20 },
  pair: { gap: spacing.lg, alignItems: 'center' },
  tile: { borderRadius: radius.md, overflow: 'hidden' },
  img: { width: '100%', height: '100%' },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  caption: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  title: { fontSize: 15, fontFamily: 'Inter_600SemiBold', textAlign: 'center', paddingHorizontal: spacing.lg },
});
