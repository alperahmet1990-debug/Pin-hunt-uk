/**
 * The image-rights tick (#394): the collector confirms they took the photo
 * and PinHunt may use it as the pin's catalogue image. Add Pin needs it
 * before upload; Edit Submission needs it for a replacement photo (#701).
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';

export const RIGHTS_TEXT = 'I took this photo and PinHunt may use it as this pin’s catalogue image.';

export function RightsCheck({ checked, onToggle, colors, testID }: {
  checked: boolean;
  onToggle: () => void;
  colors: ReturnType<typeof useColors>;
  testID?: string;
}) {
  return (
    <TouchableOpacity
      testID={testID}
      onPress={onToggle}
      activeOpacity={0.85}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={RIGHTS_TEXT}
      style={[styles.rights, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
    >
      <View style={[
        styles.rightsBox,
        { borderColor: checked ? colors.homeCoral : colors.homeMuted, backgroundColor: checked ? colors.homeCoral : 'transparent' },
      ]}>
        {checked && <Feather name="check" size={14} color={colors.homeSurface} />}
      </View>
      <Text style={[styles.rightsText, { color: colors.homeInk }]}>{RIGHTS_TEXT}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  rights: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, borderWidth: 1, borderRadius: radius.md, padding: spacing.md, minHeight: 44 },
  rightsBox: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  rightsText: { flex: 1, fontSize: 13.5, lineHeight: 19, fontFamily: 'Inter_500Medium' },
});
