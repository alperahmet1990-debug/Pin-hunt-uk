/**
 * TradeValueComparison: each side of a trade totalled by kind of value
 * (sold, asking, community), with how many of its pins are valued, and one
 * neutral line (valuation UI, 11 Dec 2026):
 *   - "Roughly balanced on sold prices" / "Your side is higher on …" only when
 *     both sides are fully valued with the same kind in the same currency;
 *   - otherwise "Not enough values to compare".
 * A guide only. It never suggests adding money: PinHunt doesn't handle
 * payment between collectors. Personal values are private and not shown.
 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useColors } from '@/hooks/useColors';
import { useTradeValues, type PinTradeValues } from '@/hooks/useTradeValues';
import { radius, spacing } from '@/constants/theme';
import {
  compareTrade,
  coverageLine,
  summariseValues,
  totalAmount,
  TRADE_KINDS,
  type TradeVerdict,
  type ValuedPin,
} from '@/utils/valuationDisplay';

export interface TradeSidePin {
  pinhuntId: string;
  qty?: number;
}

const KIND_TITLE = { sold: 'Sold', asking: 'Asking est.', community: 'Community' } as const;

export function tradeSides(
  give: readonly TradeSidePin[],
  get: readonly TradeSidePin[],
  valuesFor: (pinhuntId: string) => PinTradeValues,
  currency: string,
) {
  const valued = (pins: readonly TradeSidePin[]): ValuedPin[] =>
    pins.map(p => ({ pinhuntId: p.pinhuntId, qty: p.qty ?? 1, ...valuesFor(p.pinhuntId) }));
  const giveSummary = summariseValues(valued(give), TRADE_KINDS);
  const getSummary = summariseValues(valued(get), TRADE_KINDS);
  return { give: giveSummary, get: getSummary, verdict: compareTrade(giveSummary, getSummary, currency) };
}

export function TradeValueComparison({ give, get, compact }: { give: readonly TradeSidePin[]; get: readonly TradeSidePin[]; compact?: boolean }) {
  const ids = useMemo(() => [...give, ...get].map(p => p.pinhuntId), [give, get]);
  const { currency, valuesFor } = useTradeValues(ids);
  const sides = useMemo(() => tradeSides(give, get, valuesFor, currency), [give, get, valuesFor, currency]);
  if (give.length === 0 && get.length === 0) return null;
  return <TradeValueComparisonView give={sides.give} get={sides.get} verdict={sides.verdict} currency={currency} compact={compact} />;
}

type SideSummary = ReturnType<typeof summariseValues>;

export function TradeValueComparisonView({ give, get, verdict, currency, compact }: {
  give: SideSummary; get: SideSummary; verdict: TradeVerdict; currency: string; compact?: boolean;
}) {
  const colors = useColors();
  const cur = currency.toUpperCase();
  const cell = (side: SideSummary, kind: (typeof TRADE_KINDS)[number]) => {
    const t = side.totals.find(x => x.kind === kind && x.currency === cur);
    return t
      ? { amount: totalAmount(t), coverage: coverageLine(t.pinsValued, side.totalPins) }
      : { amount: '–', coverage: side.totalPins ? coverageLine(0, side.totalPins) : 'No pins' };
  };
  const kinds = TRADE_KINDS.filter(k => give.totals.some(t => t.kind === k && t.currency === cur) || get.totals.some(t => t.kind === k && t.currency === cur));

  return (
    <View testID="trade-values" style={[styles.card, compact && styles.compact, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
      <View style={styles.headRow}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.homeInk }]}>Values</Text>
        <Text style={[styles.headCell, { color: colors.homeMuted }]}>You give</Text>
        <Text style={[styles.headCell, { color: colors.homeMuted }]}>You get</Text>
      </View>
      {kinds.map(kind => {
        const a = cell(give, kind);
        const b = cell(get, kind);
        return (
          <View
            key={kind}
            testID={`trade-values-${kind}`}
            accessible
            accessibilityLabel={`${KIND_TITLE[kind]}: you give ${a.amount}, ${a.coverage}; you get ${b.amount}, ${b.coverage}`}
            style={[styles.row, { borderTopColor: colors.homeLine }]}
          >
            <Text style={[styles.kind, { color: colors.homeInk }]}>{KIND_TITLE[kind]}</Text>
            {[a, b].map((c, i) => (
              <View key={i} style={styles.cell}>
                <Text style={[styles.amount, { color: colors.homeInk }]} numberOfLines={1}>{c.amount}</Text>
                <Text style={[styles.coverage, { color: colors.homeMuted }]}>{c.coverage}</Text>
              </View>
            ))}
          </View>
        );
      })}
      <Text
        testID="trade-values-verdict"
        accessibilityLiveRegion="polite"
        style={[styles.verdict, { color: verdict.comparable ? colors.homeCoralDeep : colors.homeMuted, borderTopColor: colors.homeLine }]}
      >
        {verdict.line}
      </Text>
      <Text style={[styles.note, { color: colors.homeMuted }]}>A guide only, in {cur}. Kinds of value are never added together.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: radius.md, padding: spacing.md, gap: spacing.xs, marginBottom: spacing.sm },
  compact: { marginBottom: spacing.lg },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 24 },
  title: { flex: 1.1, fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  headCell: { flex: 1, fontSize: 11, fontFamily: 'Inter_500Medium', textTransform: 'uppercase', letterSpacing: 0.4 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.xs, minHeight: 40 },
  kind: { flex: 1.1, fontSize: 13, fontFamily: 'Inter_500Medium', paddingTop: 1 },
  cell: { flex: 1, minWidth: 0 },
  amount: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  coverage: { fontSize: 11.5, fontFamily: 'Inter_400Regular', lineHeight: 15 },
  verdict: { fontSize: 13, fontFamily: 'Inter_600SemiBold', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.sm, marginTop: spacing.xs },
  note: { fontSize: 11, fontFamily: 'Inter_400Regular', lineHeight: 15 },
});
