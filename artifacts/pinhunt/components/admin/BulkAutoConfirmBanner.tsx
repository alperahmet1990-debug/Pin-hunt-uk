/**
 * Auto-confirm as a green banner on Check (#1055): "N sure matches also agree
 * with the seller's listing · Yes to all N". Counted by the server
 * (POST /batches/:id/auto-confirm without apply; services/bulkImages/autoConfirm.ts)
 * whenever the number of suggested photos changes. Yes is sent at once with
 * apply: true and onlyIds: the photos counted here, so ones matched in the
 * background meanwhile are not confirmed unseen. Those photos leave Check at
 * once; Undo takes them back on the server (POST …/unconfirm, #1067). Against
 * an older server that doesn't list the photos, Yes is held for the bar instead.
 */
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import { Button } from '@/components/ui/Button';
import { unconfirmPhotos, useApi, type UndoState } from '@/components/admin/bulkMatcher';

interface AutoConfirmCounts { eligible: number; eligibleIds?: string[]; confirmed: number; suggested: number; reasons: Record<string, number> }

export function AutoConfirmBanner({ batchId, suggested, reload, undo }: {
  batchId: string; suggested: number; reload: () => void; undo: Pick<UndoState, 'start' | 'hidden'>;
}) {
  const colors = useColors();
  const api = useApi();
  const [eligible, setEligible] = useState(0);
  // The photos the server counted (older servers don't list them: null).
  const [ids, setIds] = useState<string[] | null>(null);
  // Sent and saved: not offered again while a stale count still lists them.
  const [sent, setSent] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!suggested) { setEligible(0); setIds(null); return; }
    let live = true;
    api<AutoConfirmCounts>(`/admin/bulk-images/batches/${encodeURIComponent(batchId)}/auto-confirm`, { method: 'POST', body: {} })
      .then((c) => {
        if (!live) return;
        setEligible(c.eligible);
        setIds(Array.isArray(c.eligibleIds) ? c.eligibleIds : null);
      })
      .catch(() => { if (live) { setEligible(0); setIds(null); } });
    return () => { live = false; };
  }, [api, batchId, suggested]);

  // Photos waiting for Undo, or already sent, are not offered twice.
  const shown = ids ? ids.filter((id) => !undo.hidden.has(id) && !sent.has(id)) : null;
  const n = shown ? shown.length : eligible;
  if (!n && !error) return null;
  const yes = () => {
    setError(null);
    if (!shown) setEligible(0);
    undo.start({
      ids: shown ?? [],
      count: n,
      run: async (send) => {
        try {
          // onlyIds: exactly the photos the admin said yes to; ones matched since wait for the next count.
          await api(`/admin/bulk-images/batches/${encodeURIComponent(batchId)}/auto-confirm`, {
            method: 'POST', ...send,
            body: shown ? { apply: true, onlyIds: shown } : { apply: true },
          });
          if (shown) setSent((s) => new Set([...s, ...shown]));
        } catch (e) {
          setError(e instanceof Error ? e.message : 'Could not say yes to them.');
          if (!shown) setEligible(n);
        }
        reload();
      },
      // Only the photos counted here can be taken back; without them, the Yes is held instead.
      ...(shown ? {
        revert: async () => {
          try {
            return await unconfirmPhotos(api, batchId, shown, () => {});
          } finally {
            // Offered again once the next count lists them.
            setSent((s) => new Set([...s].filter((id) => !shown.includes(id))));
            reload();
          }
        },
      } : {}),
      undo: () => { if (!shown) setEligible(n); },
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
