/**
 * "N confirmed · Undo": shown for a few seconds after every Yes on the bulk
 * batch screen (#1055), instead of a confirm pop-up. The answer is only sent
 * once the bar goes (components/admin/bulkMatcher.ts useUndoableAction).
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import type { UndoState } from '@/components/admin/bulkMatcher';

export function BulkUndoBar({ undo, label = 'confirmed' }: { undo: Pick<UndoState, 'pending' | 'undo'>; label?: string }) {
  const colors = useColors();
  if (!undo.pending) return null;
  const n = undo.pending.count;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.bar, { backgroundColor: colors.homeTeal, shadowColor: colors.homeShadow }]}
    >
      <Feather name="check-circle" size={16} color={colors.homeHeroText} />
      <Text style={[styles.text, { color: colors.homeHeroText }]} numberOfLines={1}>
        {n} {label}
      </Text>
      <TouchableOpacity
        onPress={undo.undo}
        accessibilityRole="button"
        accessibilityLabel={`Undo: put the ${n} photo${n === 1 ? '' : 's'} back`}
        style={styles.undo}
      >
        <Text style={[styles.undoText, { color: colors.homeHeroText }]}>Undo</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row', alignItems: 'center', gap: spacing.sm,
    borderRadius: radius.md, paddingLeft: spacing.md, paddingRight: spacing.xs, minHeight: 48,
    shadowOpacity: 0.25, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 4,
  },
  text: { flex: 1, fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  undo: { minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md },
  undoText: { fontSize: 14, fontFamily: 'Inter_700Bold', textDecorationLine: 'underline' },
});
