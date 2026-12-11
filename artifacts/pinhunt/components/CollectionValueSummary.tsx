/**
 * CollectionValueSummary: what a list of pins is worth, one row per kind of
 * value and currency (valuation UI, 11 Dec 2026). Props-fed and standalone:
 * the caller passes each pin with the copies it holds (qty) and whatever
 * values it has. Not wired into the Collection tab yet (follow-up once the
 * per-copy collection work lands: feed qty from total_owned_qty).
 *
 * Sold, asking, community and personal totals are never added together, and
 * pounds, dollars and euros are never converted. Every total says how many
 * pins it covers ("~£340 · 12 of 30 pins valued"), so it can't read as the
 * value of pins that have none. Estimates are summed unrounded and rounded
 * once; the collector's own figures are shown exactly.
 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import {
  coverageLine,
  EVIDENCE_TYPE,
  KIND_LABEL,
  summariseValues,
  totalAmount,
  type KindTotal,
  type ValuedPin,
} from '@/utils/valuationDisplay';

export interface CollectionValueSummaryProps {
  pins: ValuedPin[];
  /** The collector's home currency comes first within each kind. */
  homeCurrency?: string;
  title?: string;
}

const ROW_TITLE: Record<KindTotal['kind'], string> = {
  sold: 'Sold prices',
  asking: 'Asking estimates',
  community: 'Community prices',
  personal: 'Your values',
};

export function orderTotals(totals: KindTotal[], homeCurrency?: string): KindTotal[] {
  const home = homeCurrency?.toUpperCase();
  const kinds: KindTotal['kind'][] = ['sold', 'asking', 'community', 'personal'];
  return [...totals].sort((a, b) =>
    kinds.indexOf(a.kind) - kinds.indexOf(b.kind)
    || Number(b.currency === home) - Number(a.currency === home)
    || a.currency.localeCompare(b.currency));
}

export function CollectionValueSummary({ pins, homeCurrency = 'GBP', title = 'Value' }: CollectionValueSummaryProps) {
  const colors = useColors();
  const summary = useMemo(() => summariseValues(pins), [pins]);
  const rows = orderTotals(summary.totals, homeCurrency);
  const currencies = new Set(rows.map(r => r.currency));

  return (
    <View testID="collection-value-summary" style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <Text accessibilityRole="header" style={[styles.kicker, { color: colors.homeMuted }]}>{title.toUpperCase()}</Text>
      {rows.length === 0 ? (
        <Text testID="collection-value-empty" style={[styles.quiet, { color: colors.homeMuted }]}>
          {summary.totalPins === 0 ? 'No pins yet.' : `No values yet · ${coverageLine(0, summary.totalPins)}`}
        </Text>
      ) : rows.map((t, i) => {
        const label = currencies.size > 1 ? `${ROW_TITLE[t.kind]} (${t.currency})` : ROW_TITLE[t.kind];
        const coverage = coverageLine(t.pinsValued, summary.totalPins);
        const copies = t.copiesValued !== t.pinsValued ? ` · ${t.copiesValued} copies` : '';
        const amount = totalAmount(t);
        return (
          <View
            key={`${t.kind}-${t.currency}`}
            testID={`value-total-${t.kind}-${t.currency}`}
            accessible
            accessibilityLabel={`${label}: ${amount} · ${coverage}${copies}. ${EVIDENCE_TYPE[t.kind]}`}
            style={[styles.row, i > 0 && rows[i - 1].kind !== t.kind && [styles.divided, { borderTopColor: colors.homeLine }]]}
          >
            <View style={styles.rowText}>
              <Text style={[styles.label, { color: colors.homeInk }]}>{label}</Text>
              <Text style={[styles.basis, { color: colors.homeMuted }]}>{`${coverage}${copies}`}</Text>
              <Text style={[styles.evidence, { color: colors.homeSandInk }]}>{`${KIND_LABEL[t.kind]} · ${EVIDENCE_TYPE[t.kind]}`}</Text>
            </View>
            <Text style={[styles.amount, { color: t.kind === 'sold' ? colors.homeCoralDeep : colors.homeInk }]} numberOfLines={1} adjustsFontSizeToFit>
              {amount}
            </Text>
          </View>
        );
      })}
      {rows.length > 0 ? (
        <Text style={[styles.note, { color: colors.homeMuted }]}>
          Each total covers only the pins it counts. Kinds and currencies are never added together.
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radius.xl, padding: spacing.lg, gap: spacing.md },
  kicker: { fontSize: 10.5, fontFamily: 'Inter_700Bold', letterSpacing: 1 },
  quiet: { fontSize: 13.5, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44 },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  label: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  basis: { fontSize: 12.5, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  evidence: { fontSize: 11.5, fontFamily: 'Inter_600SemiBold', lineHeight: 15 },
  amount: { fontSize: 18, fontFamily: 'Inter_700Bold', maxWidth: '50%' },
  note: { fontSize: 11.5, fontFamily: 'Inter_400Regular', lineHeight: 16 },
});
