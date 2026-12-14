/**
 * Pin page price card, v3 (#913, LW-P02). One card, in this order:
 *
 *   1. Sold prices: eBay UK and US, each labelled by country (6 Nov decision).
 *   2. Asking range: what sellers are asking on eBay now, with the listing
 *      count (#912). Older servers: the v1 eBay UK asking estimate instead.
 *   3. Community price: what collectors who own the pin say it's worth.
 *
 * The collector's home market comes first within each group. Asking figures
 * are only ever called "asking"; never "sold" or "value". With nothing to
 * show the card is one quiet line. "Add your price" is a small link under
 * the card, only for collectors who have the pin.
 *
 * Valuation UI (11 Dec 2026): four kinds stay apart, each row saying what
 * its evidence is and how sure it is (utils/valuationDisplay.ts):
 *   - sold: rounded "~£25", sale count, sold confidence band;
 *   - asking: with a newer server, the offer-adjusted estimate ("~£20",
 *     "Listed on eBay UK · 5 listings · −15% offer-adjusted"), or for a single
 *     listing "1 listing at £12.50 (asking)" and no figure; older servers keep
 *     the asking range;
 *   - community: rounded members' median with its evidence step;
 *   - personal: the collector's own purchase price or value (prop), exact.
 * Markets and currencies are never converted or combined.
 */
import React from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { CommunityPrice, PriceCurrency } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import { ukEstimateOf, usePinMarketValue } from '@/components/MarketValueSection';
import { CheckPriceButton } from '@/components/ui/ValueDisplay';
import { useCommunityPrice } from '@/hooks/useCommunityPrice';
import { useSoldPrices, type SoldPrices, type SoldValuation } from '@/hooks/useSoldPrices';
import { useAskingPrices, type AskingEstimate, type AskingMarket, type AskingRange } from '@/hooks/useAskingPrices';
import { usePriceCurrency } from '@/hooks/usePriceCurrency';
import { formatMoney } from '@/utils/format';
import {
  askingConfidenceText,
  communityConfidenceText,
  EVIDENCE_TYPE,
  formatEstimate,
  formatExact,
  indicativeLine,
  offerNote,
  PERSONAL_CONFIDENCE,
  soldConfidenceText,
} from '@/utils/valuationDisplay';

type Market = 'UK' | 'US';

const money = (n: number, currency: string) => formatMoney(n, currency, { whole: true });

/** "£8–£14", or one price when they round the same. */
export function priceRange(low: number, high: number, currency: string): string {
  const a = money(low, currency);
  const b = money(high, currency);
  return a === b ? a : `${a}–${b}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "Asking on eBay UK: £8–£14 · 9 listings". Never "value" or "sold". */
export function askingLine(r: Pick<AskingRange, 'market' | 'currency' | 'low' | 'high' | 'count'>): string {
  return `Asking on eBay ${r.market}: ${priceRange(r.low, r.high, r.currency)} · ${plural(r.count, 'listing', 'listings')}`;
}

/** Home market first (FR, euros, last: no French home market yet). */
export function marketOrder(home: Market): AskingMarket[] {
  return home === 'US' ? ['US', 'UK', 'FR'] : ['UK', 'US', 'FR'];
}

/** The collector's own figure for this pin, from their collection entry. Never rounded. */
export interface PersonalValue {
  amount: number;
  currency: string;
  /** 'purchase': what they paid. 'own': the value they gave it. */
  source: 'purchase' | 'own';
}

/** "Listed on eBay UK · Listed on Vinted UK", or the default eBay label for older answers. */
function askingSourceText(sources: { label: string }[] | undefined, market: string): string {
  const labels = [...new Set((sources ?? []).map(s => s.label))];
  return labels.length ? labels.join(' · ') : `Listed on eBay ${market}`;
}

/** The asking row for a newer server's estimate: what it shows, evidence first. */
export function askingEstimateRow(e: AskingEstimate): { label: string; basis: string; amount: string | null; confidence: string; a11y: string } {
  const label = askingSourceText(e.sources, e.market);
  const confidence = askingConfidenceText(e.basis);
  if (e.basis === 'single_listing' || e.estimate === null) {
    const line = indicativeLine(e.nSupporting, e.indicative ?? 0, e.currency);
    return { label, basis: line, amount: null, confidence, a11y: `${label}: ${line}. ${confidence}` };
  }
  const amount = formatEstimate(e.estimate, e.currency) ?? '';
  const basis = [plural(e.nSupporting, 'listing', 'listings'), offerNote(e.offerDiscount)].filter(Boolean).join(' · ');
  return { label, basis, amount, confidence, a11y: `${label}: asking estimate ${amount} · ${basis}. ${confidence}` };
}

interface PriceCardProps {
  pinId: string;
  /** PinHunt's own catalogue estimate (GBP), if the trusted catalogue has one. */
  catalogueEstimateGBP?: number | null;
  /** The pin is in the collector's collection or For Trade, so they may price it (#511). */
  canPrice?: boolean;
  /** Opens "Your price". The "Add your price" link shows only with this and canPrice. */
  onAddPrice?: () => void;
  /** "Your price · Edit" (CV-03). */
  yourPrice?: React.ReactNode;
  /** Shared sold-price state from the pin page (#706). */
  sold?: SoldPrices;
  /** The collector's own purchase price or value, when they own the pin. Shown exactly. */
  personal?: PersonalValue | null;
  /** "Edit" on the personal row (opens "Your price"). */
  onEditPersonal?: () => void;
}

export function PriceCard({ pinId, catalogueEstimateGBP, canPrice, onAddPrice, yourPrice, sold: givenSold, personal, onEditPersonal }: PriceCardProps) {
  const colors = useColors();
  const [, , homeCurrency] = usePriceCurrency();
  const home: Market = homeCurrency === 'USD' ? 'US' : 'UK';
  const order = marketOrder(home);

  const ownSold = useSoldPrices(givenSold ? null : pinId);
  const sold = givenSold ?? ownSold;
  const asking = useAskingPrices(pinId);
  const market = usePinMarketValue(pinId);
  const gbp = useCommunityPrice(pinId, 'GBP');
  const usd = useCommunityPrice(pinId, 'USD');

  const loading = sold.status === 'loading' || asking.status === 'loading' || gbp.status === 'loading' || usd.status === 'loading';

  // 1. Sold, home market first.
  const soldRows: SoldValuation[] = sold.status === 'ready'
    ? order.map(m => sold.valuations.find(v => v.market === m)).filter((v): v is SoldValuation => !!v)
    : [];
  const soldPending = sold.status === 'ready' && sold.request.state === 'pending';

  // 2. Asking. The v1 UK estimate fills in only while the #912 route is off
  // (missing, signed out or failing). Once it answers, its 4-listing minimum
  // stands: no UK range means no UK asking row.
  const ranges: AskingRange[] = asking.status === 'ready' ? asking.ranges : [];
  const v1 = asking.status === 'off' ? ukEstimateOf(market) : null;
  const allAsking: AskingRange[] = v1
    ? [...ranges, { market: 'UK', currency: v1.currency, low: v1.estimatedLow, high: v1.estimatedHigh, median: v1.estimatedMid ?? (v1.estimatedLow + v1.estimatedHigh) / 2, count: v1.comparableCount, latestSeenDate: null }]
    : ranges;
  // Asking estimates from the asking route, then any asking-based v2 values the
  // valuations answer carried (never shown as sold); the asking route wins per market.
  const routeEstimates: AskingEstimate[] = asking.status === 'ready' ? asking.estimates ?? [] : [];
  const v2Asking: AskingEstimate[] = sold.status === 'ready' ? sold.askingValuations ?? [] : [];
  const estimates: AskingEstimate[] = [...routeEstimates, ...v2Asking.filter(e => !routeEstimates.some(r => r.market === e.market))];
  // Per market: a newer server's estimate wins; else the asking range (older servers).
  type AskingRowData = { market: AskingMarket; estimate: AskingEstimate | null; range: AskingRange | undefined };
  const askingRows: AskingRowData[] = [];
  for (const m of order) {
    const estimate = estimates.find(e => e.market === m) ?? null;
    const range = allAsking.find(r => r.market === m);
    if (estimate || range) askingRows.push({ market: m, estimate, range });
  }

  // 3. Community, home currency first.
  const currencies: PriceCurrency[] = home === 'US' ? ['USD', 'GBP'] : ['GBP', 'USD'];
  const byCurrency = { GBP: gbp.status === 'ready' ? gbp.price : null, USD: usd.status === 'ready' ? usd.price : null };
  const communityRows = currencies.map(c => byCurrency[c]).filter((p): p is CommunityPrice => !!p);
  // Both currencies answered and neither has a figure: say when one appears
  // (126: 3 collectors other than the viewer). Not while loading or when the
  // feature is off.
  const communityBelowThreshold = gbp.status === 'ready' && usd.status === 'ready' && communityRows.length === 0;

  const hasSold = soldRows.length > 0 || soldPending;
  const hasPersonal = !!personal && Number.isFinite(personal.amount) && personal.amount > 0;
  const nothing = !soldRows.length && !askingRows.length && !communityRows.length && !soldPending && !hasPersonal;
  const showAdd = Boolean(canPrice && onAddPrice);

  return (
    <View testID="price-card-wrap" style={styles.wrap}>
      <View testID="price-card" style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
        <Text style={[styles.kicker, { color: colors.homeMuted }]}>PRICES</Text>

        {loading && nothing ? (
          <View style={styles.loading}><ActivityIndicator color={colors.homeCoralDeep} /></View>
        ) : nothing ? (
          // One quiet line: the catalogue estimate when there is one, else "no prices".
          <Text testID="price-card-empty" style={[styles.quiet, { color: colors.homeMuted }]}>
            {catalogueEstimateGBP != null
              ? `PinHunt catalogue estimate: ${money(catalogueEstimateGBP, 'GBP')}`
              : 'No prices for this pin yet.'}
          </Text>
        ) : (
          <>
            {(soldRows.length > 0 || soldPending) && (
              <View testID="price-sold" style={styles.group}>
                <Kind text={EVIDENCE_TYPE.sold} />
                {soldRows.map(v => (
                  <Row
                    key={v.market}
                    testID={`price-sold-${v.market}`}
                    label={v.sourceLabels?.[0] ?? `Sold on eBay ${v.market}`}
                    basis={[plural(v.soldCount, 'recent sale', 'recent sales'), v.low != null && v.high != null ? priceRange(v.low, v.high, v.currency) : null].filter(Boolean).join(' · ')}
                    amount={formatEstimate(v.fair, v.currency) ?? money(v.fair, v.currency)}
                    confidence={soldConfidenceText(v.confidence)}
                    strong
                  />
                ))}
                {soldPending && !soldRows.length && (
                  <View testID="price-sold-pending" accessibilityLiveRegion="polite" style={styles.pending}>
                    <ActivityIndicator size="small" color={colors.homeCoralDeep} />
                    <Text style={[styles.basis, { color: colors.homeMuted }]}>Checking recent eBay sales…</Text>
                  </View>
                )}
                {soldRows.length > 0 && (
                  <Text style={[styles.note, { color: colors.homeMuted }]}>Completed eBay sales. Some may be accepted offers.</Text>
                )}
              </View>
            )}

            {askingRows.length > 0 && (
              <View testID="price-asking" style={[styles.group, hasSold && [styles.divided, { borderTopColor: colors.homeLine }]]}>
                <Kind text={EVIDENCE_TYPE.asking} />
                {askingRows.map(({ market: m, estimate, range }) => {
                  if (estimate) {
                    const row = askingEstimateRow(estimate);
                    return (
                      <Row
                        key={m}
                        testID={`price-asking-${m}`}
                        label={row.label}
                        basis={range ? `${row.basis} · asking ${priceRange(range.low, range.high, range.currency)}` : row.basis}
                        amount={row.amount}
                        confidence={row.confidence}
                        a11y={row.a11y}
                      />
                    );
                  }
                  const r = range!;
                  return (
                    <Row
                      key={m}
                      testID={`price-asking-${m}`}
                      label={r.sources?.length ? askingSourceText(r.sources, r.market) : `Asking on eBay ${r.market}`}
                      basis={plural(r.count, 'listing', 'listings')}
                      amount={priceRange(r.low, r.high, r.currency)}
                      confidence={askingConfidenceText('none')}
                      a11y={askingLine(r)}
                    />
                  );
                })}
              </View>
            )}

            {communityRows.length > 0 && (
              <View testID="price-community" style={[styles.group, (hasSold || askingRows.length > 0) && [styles.divided, { borderTopColor: colors.homeLine }]]}>
                <Kind text={EVIDENCE_TYPE.community} />
                {communityRows.map(p => (
                  <Row
                    key={p.currency}
                    testID={`price-community-${p.currency}`}
                    label={communityRows.length > 1 ? `Community price (${p.currency})` : 'Community price'}
                    basis={p.step === 'confident'
                      ? `${p.collectorCount} collectors`
                      : `priced by ${plural(p.collectorCount, 'collector', 'collectors')}`}
                    amount={formatEstimate(p.median, p.currency) ?? money(p.median, p.currency)}
                    confidence={communityConfidenceText(p.step)}
                  />
                ))}
              </View>
            )}

            {hasPersonal && personal && (
              <View testID="price-personal" style={[styles.group, (hasSold || askingRows.length > 0 || communityRows.length > 0) && [styles.divided, { borderTopColor: colors.homeLine }]]}>
                <Kind text={EVIDENCE_TYPE.personal} />
                <Row
                  testID={`price-personal-${personal.currency}`}
                  label={personal.source === 'purchase' ? 'You paid' : 'Your value'}
                  basis={personal.source === 'purchase' ? 'From your collection' : 'Set by you'}
                  amount={formatExact(personal.amount, personal.currency)}
                  confidence={PERSONAL_CONFIDENCE}
                />
                {onEditPersonal ? (
                  <TouchableOpacity testID="edit-personal" onPress={onEditPersonal} accessibilityRole="button" accessibilityLabel="Edit your price" hitSlop={8} style={styles.editPersonal}>
                    <Text style={[styles.addLabel, { color: colors.homeCoralDeep }]}>Edit</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            )}
          </>
        )}

        {catalogueEstimateGBP != null && !nothing && (
          <Text style={[styles.note, { color: colors.homeMuted }]}>
            PinHunt catalogue estimate: {money(catalogueEstimateGBP, 'GBP')}
          </Text>
        )}
        {communityBelowThreshold && (
          <Text testID="community-threshold-note" style={[styles.note, { color: colors.homeMuted }]}>
            A community price shows once 3 other collectors have priced this pin.
          </Text>
        )}
        {yourPrice}
        <CheckPriceButton pinId={pinId} market={market} sold={sold} currency={homeCurrency} />
      </View>

      {showAdd && (
        <TouchableOpacity testID="add-your-price" onPress={onAddPrice} accessibilityRole="button" hitSlop={10} style={styles.addLink}>
          <Text style={[styles.addLabel, { color: colors.homeCoralDeep }]}>Add your price</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

/** The evidence type above a group: "Marketplace sales", "Current listings", … */
function Kind({ text }: { text: string }) {
  const colors = useColors();
  return <Text style={[styles.kind, { color: colors.homeMuted }]}>{text}</Text>;
}

function Row({ testID, label, basis, amount, strong = false, a11y, confidence }: {
  testID: string; label: string; basis: string; amount: string | null; strong?: boolean; a11y?: string; confidence?: string | null;
}) {
  const colors = useColors();
  const spoken = a11y ?? [`${label}: ${amount ?? ''} · ${basis}`, confidence].filter(Boolean).join('. ');
  return (
    <View testID={testID} accessible accessibilityLabel={spoken} style={styles.row}>
      <View style={styles.rowText}>
        <Text style={[styles.label, { color: colors.homeInk }]}>{label}</Text>
        {basis ? <Text style={[styles.basis, { color: colors.homeMuted }]}>{basis}</Text> : null}
        {confidence ? (
          <Text testID={`confidence-${testID}`} style={[styles.confidence, { color: colors.homeSandInk }]}>{confidence}</Text>
        ) : null}
      </View>
      {amount ? (
        <Text
          style={[strong ? styles.amountStrong : styles.amount, { color: strong ? colors.homeCoralDeep : colors.homeInk }]}
          numberOfLines={1}
          adjustsFontSizeToFit
        >
          {amount}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: spacing.xs },
  card: { borderWidth: 1, borderRadius: radius.xl, padding: spacing.lg, gap: spacing.md },
  kicker: { fontSize: 10.5, fontFamily: 'Inter_700Bold', letterSpacing: 1 },
  loading: { minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  quiet: { fontSize: 13.5, fontFamily: 'Inter_400Regular', lineHeight: 19 },
  group: { gap: spacing.sm },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: spacing.md },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 40 },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  label: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  basis: { fontSize: 12.5, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  amountStrong: { fontSize: 24, fontFamily: 'Inter_700Bold', letterSpacing: -0.4, maxWidth: '50%' },
  amount: { fontSize: 16, fontFamily: 'Inter_600SemiBold', maxWidth: '55%' },
  kind: { fontSize: 11, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.3 },
  confidence: { fontSize: 11.5, fontFamily: 'Inter_600SemiBold', lineHeight: 15 },
  pending: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 32 },
  note: { fontSize: 11.5, fontFamily: 'Inter_400Regular', lineHeight: 16 },
  editPersonal: { alignSelf: 'flex-start', minHeight: 44, minWidth: 44, justifyContent: 'center' },
  addLink: { alignSelf: 'center', paddingVertical: 6, paddingHorizontal: spacing.sm, minHeight: 32, justifyContent: 'center' },
  addLabel: { fontSize: 13.5, fontFamily: 'Inter_600SemiBold' },
});
