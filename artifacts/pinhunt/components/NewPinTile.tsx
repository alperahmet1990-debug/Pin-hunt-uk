/**
 * One pin in "New in the catalogue" (#917): its photo, or a dashed "Add
 * photo" placeholder when it has none, then title and set.
 *
 * Tapping a pin without a photo opens the photo contribution flow for photo
 * contributors; everything else opens the pin page.
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import type { CatalogueBrowsePin } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { fontScale } from '@/constants/theme';
import { PinImage } from '@/components/ui/PinImage';

export function useOpenNewPin(canContribute: boolean) {
  const router = useRouter();
  return (pin: CatalogueBrowsePin) => {
    if (!pin.imageUrl && canContribute) {
      router.push({ pathname: '/contribute-image/[pinId]', params: { pinId: pin.id, from: 'catalogue' } });
    } else {
      router.push({ pathname: '/pin/[id]', params: { id: pin.id } });
    }
  };
}

/** showSet: false drops the set line, for a row that is all one set (FeaturedSetStrip). */
export function NewPinTile({ pin, size, onPress, showSet = true }: { pin: CatalogueBrowsePin; size: number; onPress: () => void; showSet?: boolean }) {
  const colors = useColors();
  const hasPhoto = Boolean(pin.imageUrl);
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={`${pin.title}, ${pin.setName}.${hasPhoto ? '' : ' No photo yet. Add photo'}`}
      onPress={onPress}
      activeOpacity={0.85}
      style={[styles.tile, { width: size }]}
    >
      {hasPhoto ? (
        <View style={[styles.art, { width: size, height: size, backgroundColor: colors.homeSurface, borderColor: colors.homeLine, borderStyle: 'solid', borderWidth: 1 }]}>
          <PinImage source={{ uri: pin.imageUrl! }} recyclingKey={pin.id} contentFit="contain" style={styles.photo} />
        </View>
      ) : (
        <View style={[styles.art, { width: size, height: size, backgroundColor: colors.homeSurface, borderColor: colors.homeCoral }]}>
          <Feather name="camera" size={22} color={colors.homeCoral} />
          <View style={[styles.badge, { backgroundColor: colors.homeCoral }]}>
            <Feather name="plus" size={9} color={colors.homeSurface} />
            <Text maxFontSizeMultiplier={fontScale.badge} style={[styles.badgeLabel, { color: colors.homeSurface }]}>Add photo</Text>
          </View>
        </View>
      )}
      <Text numberOfLines={2} maxFontSizeMultiplier={fontScale.dense} style={[styles.pinTitle, { color: colors.homeInk }]}>{pin.title}</Text>
      {showSet && <Text numberOfLines={1} maxFontSizeMultiplier={fontScale.dense} style={[styles.pinSet, { color: colors.homeMuted }]}>{pin.setName}</Text>}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  tile: { gap: 5 },
  art: { borderRadius: 16, borderWidth: 1.5, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  photo: { width: '86%', height: '86%' },
  badge: { position: 'absolute', left: 8, right: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3, borderRadius: 999, paddingVertical: 3 },
  badgeLabel: { fontSize: 10, fontFamily: 'Inter_600SemiBold' },
  pinTitle: { fontSize: 12, fontFamily: 'Inter_600SemiBold', lineHeight: 15 },
  pinSet: { fontSize: 11, fontFamily: 'Inter_500Medium' },
});
