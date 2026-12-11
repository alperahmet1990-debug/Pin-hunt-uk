/**
 * ReportContentSheet (UXR-25, #691): the reason picker for reporting a
 * community post or comment, or a wall photo or its comment (migration 124). Built on the shared Sheet so it works on web and
 * native (Alert button callbacks don't run on Expo web; see memory
 * expo-web-action-confirmations). Content the viewer already reported shows
 * an inline note instead of the reasons, so a second report can't be sent.
 */
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Sheet } from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';

export const REPORT_CONTENT_REASONS = ['Spam', 'Inappropriate', 'Scam or fraud', 'Other'] as const;
export type ReportContentReason = (typeof REPORT_CONTENT_REASONS)[number];

export interface ReportContentSheetProps {
  visible: boolean;
  kind: 'post' | 'comment' | 'photo';
  /** True when the viewer has already reported this content. */
  alreadyReported: boolean;
  onClose: () => void;
  /** Sends the report. Reject to keep the sheet open and show the error. */
  onSubmit: (reason: ReportContentReason) => Promise<void>;
}

export function ReportContentSheet({ visible, kind, alreadyReported, onClose, onSubmit }: ReportContentSheetProps) {
  const colors = useColors();
  const [reason, setReason] = useState<ReportContentReason | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) { setReason(null); setBusy(false); setError(null); }
  }, [visible]);

  const send = async () => {
    if (!reason || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(reason);
    } catch (e) {
      setError(e instanceof Error ? e.message : `Could not report ${kind}.`);
    } finally {
      setBusy(false);
    }
  };

  const footer = alreadyReported ? (
    <Button label="Close" variant="secondary" onPress={onClose} />
  ) : (
    <Button label="Send report" onPress={send} disabled={!reason} loading={busy} />
  );

  return (
    <Sheet visible={visible} onClose={onClose} title={`Report ${kind}`} footer={footer}>
      {alreadyReported ? (
        <Text
          testID="report-already-reported"
          style={[styles.lead, { color: colors.homeMuted }]}
        >
          You've already reported this {kind}. An admin will review it.
        </Text>
      ) : (
        <View style={styles.form}>
          <Text style={[styles.lead, { color: colors.homeMuted }]}>Why are you reporting this {kind}?</Text>
          <View accessibilityRole="radiogroup" style={styles.reasons}>
            {REPORT_CONTENT_REASONS.map(r => {
              const selected = reason === r;
              return (
                <TouchableOpacity
                  key={r}
                  onPress={() => setReason(r)}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  accessibilityLabel={r}
                  activeOpacity={0.8}
                  style={[
                    styles.reason,
                    {
                      borderColor: selected ? colors.homeCoral : colors.homeLine,
                      backgroundColor: selected ? colors.homeAqua : colors.homeSurface,
                    },
                  ]}
                >
                  <Feather
                    name={selected ? 'check-circle' : 'circle'}
                    size={18}
                    color={selected ? colors.homeCoralDeep : colors.homeMuted}
                  />
                  <Text style={[styles.reasonLabel, { color: colors.homeInk }]}>{r}</Text>
                </TouchableOpacity>
              );
            })}
          </View>
          {error ? (
            <Text accessibilityRole="alert" style={[styles.error, { color: colors.destructive }]}>{error}</Text>
          ) : null}
        </View>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md, paddingBottom: spacing.sm },
  lead: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },
  reasons: { gap: spacing.sm },
  reason: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  reasonLabel: { flex: 1, fontSize: 14, fontFamily: 'Inter_500Medium' },
  error: { fontSize: 13, fontFamily: 'Inter_500Medium' },
});
