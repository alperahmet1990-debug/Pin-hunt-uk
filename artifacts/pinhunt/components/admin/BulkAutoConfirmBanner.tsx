/**
 * Auto-confirm as a green banner on Check (#1055): "N sure matches also agree
 * with the seller's listing · Yes to all N". Counted by the server
 * (POST /batches/:id/auto-confirm without apply; services/bulkImages/autoConfirm.ts)
 * whenever the number of suggested photos changes. Yes is held for the Undo
 * bar like every other Yes, then sent with apply: true.
 */
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import { Button } from '@/components/ui/Button';
import { useApi, type UndoState } from '@/components/admin/bulkMatcher';

interface AutoConfirmCounts { eligible: number; confirmed: number; suggested: number; reasons: Record<string, number> }

export function AutoConfirmBanner({ batchId, suggested, reload, undo }: {
  batchId: string; suggested: number; reload: () => void; undo: Pick<UndoState, 'start'>;
}) {
  const colors = useColors();
  const api = useApi();
  const [eligible, setEligible] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!suggested) { setEligible(0); return; }
    let live = true;
    api<AutoConfirmCounts>(`/admin/bulk-images/batches/${encodeURIComponent(batchId)}/auto-confirm`, { method: 'POST', body: {} })
      .then((c) => { if (live) setEligible(c.eligible); })
      .catch(() => { if (live) setEligible(0); });
    return () => { live = false; };
  }, [api, batchId, suggested]);

  if (!eligible && !error) return null;
  const n = eligible;
  const yes = () => {
    setError(null);
    setEligible(0);
    undo.start({
      ids: [],
      count: n,
      run: async () => {
        try {
          await api(`/admin/bulk-images/batches/${encodeURIComponent(batchId)}/auto-confirm`, { method: 'POST', body: { apply: true } });
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Could not say yes to them.');
          setEligible(n);
        }
        reload();
      },
      undo: () => setEligible(n),
    });
  };

  return (
    <View style={[styles.banner, { backgroundColor: colors.owned + '1A', borderColor: colors.owned }]}>
      <View style={styles.row}>
        <Feather name="check-circle" size={18} color={colors.owned} />
        <Text style={[styles.text, { color: colors.homeInk }]}>
          {n
            ? `${n} sure match${n === 1 ? '' : 'es'} also agree${n === 1 ? 's' : ''} with the seller's listing`
            : 'Sure matches that agree with the listing'}
        </Text>
      </View>
      {n ? <Button label={`Yes to all ${n}`} icon="check" size="compact" onPress={yes} /> : null}
      {error ? <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { borderWidth: 1, borderRadius: radius.md, padding: spacing.md, gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  text: { flex: 1, fontSize: 14, fontFamily: 'Inter_600SemiBold', lineHeight: 19 },
  error: { fontSize: 12, fontFamily: 'Inter_400Regular' },
});
