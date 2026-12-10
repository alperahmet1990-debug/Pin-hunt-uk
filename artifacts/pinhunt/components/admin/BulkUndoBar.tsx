/**
 * "N confirmed · Undo": shown for a few seconds after every Yes on the bulk
 * batch screen (#1055), instead of a confirm pop-up. Undo takes the answer
 * back on the server (components/admin/bulkMatcher.ts useUndoableAction, #1067);
 * if it couldn't all be taken back, the reason shows here instead.
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import type { UndoState } from '@/components/admin/bulkMatcher';

export function BulkUndoBar({ undo, label = 'confirmed' }: {
  undo: Pick<UndoState, 'pending' | 'undo'> & Partial<Pick<UndoState, 'notice' | 'clearNotice'>>;
  label?: string;
}) {
  const colors = useColors();
  if (!undo.pending) {
    if (!undo.notice) return null;
    return (
      <View
        accessibilityLiveRegion="polite"
        style={[styles.bar, { backgroundColor: colors.homeSurface, borderWidth: 1, borderColor: colors.homeLine, shadowColor: colors.homeShadow }]}
      >
        <Feather name="alert-circle" size={16} color={colors.homeCoralDeep} />
        <Text style={[styles.text, styles.notice, { color: colors.homeInk }]}>{undo.notice}</Text>
        <TouchableOpacity
          onPress={undo.clearNotice}
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          style={styles.undo}
        >
          <Feather name="x" size={18} color={colors.homeMuted} />
        </TouchableOpacity>
      </View>
    );
  }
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
  notice: { fontFamily: 'Inter_500Medium', paddingVertical: spacing.sm },
  undo: { minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md },
  undoText: { fontSize: 14, fontFamily: 'Inter_700Bold', textDecorationLine: 'underline' },
});
