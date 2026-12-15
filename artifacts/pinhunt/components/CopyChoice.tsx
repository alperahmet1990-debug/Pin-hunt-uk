/**
 * "Which copy?" for Copies − on a pin with both kept and For Trade copies
 * (#1098): inline, two taps, no modal. Shared by the manage sheet
 * (QuickAddSheet) and the long-press sheet (PinActionsSheet).
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useColors } from '@/hooks/useColors';

export type CopyKind = 'kept' | 'for_trade';

const CHOICES: ReadonlyArray<readonly [CopyKind, string]> = [['kept', 'A kept copy'], ['for_trade', 'A For Trade copy']];

export function CopyChoice({ onChoose }: { onChoose: (kind: CopyKind) => void }) {
  const colors = useColors();
  return (
    <View style={[styles.row, { borderColor: colors.homeLine }]} accessibilityRole="radiogroup" accessibilityLabel="Which copy to remove">
      <Text style={[styles.hint, { color: colors.homeMuted }]}>Which copy?</Text>
      {CHOICES.map(([kind, label]) => (
        <TouchableOpacity
          key={kind}
          onPress={() => onChoose(kind)}
          accessibilityRole="button"
          accessibilityLabel={`Remove ${label.toLowerCase()}`}
          style={[styles.btn, { backgroundColor: colors.homeAqua }]}
        >
          <Text style={[styles.label, { color: colors.homeInk }]}>{label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: 1, flexWrap: 'wrap' },
  hint: { fontSize: 11, fontFamily: 'Inter_400Regular', marginTop: 2 },
  btn: { paddingHorizontal: 12, paddingVertical: 8, minHeight: 44, justifyContent: 'center', borderRadius: 16 },
  label: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
});
