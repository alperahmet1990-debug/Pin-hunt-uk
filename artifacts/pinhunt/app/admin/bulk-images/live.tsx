/**
 * Admin Bulk Image Matcher — Live photos (App Creator only).
 *
 * One screen for every photo that is (or could be) on a pin page, replacing
 * four: Published today, Review eBay additions, Published photos and Seller
 * photos (#1056). A switch picks the view:
 *
 *   On pin pages   chips: Today (was Published today), eBay, to check (was
 *                  Review eBay additions), Needs fixing and All (were
 *                  Published photos' two lists).
 *   Seller pull    the Seller photos screen, unchanged.
 *
 * Address: /admin/bulk-images/live?view=seller or ?filter=today|ebay|fix|all.
 * The old screens' addresses redirect here with the matching filter.
 * The panels live in components/admin/live/.
 */
import React, { useEffect, useState } from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { SegmentedControl } from '@/components/ui';
import { FilterChip, liveStyles } from '@/components/admin/live/shared';
import { PublishedTodayPanel } from '@/components/admin/live/PublishedTodayPanel';
import { EbayReviewPanel } from '@/components/admin/live/EbayReviewPanel';
import { PublishedPhotosPanel, fetchPublishedTotal } from '@/components/admin/live/PublishedPhotosPanel';
import { useAuth } from '@/context/AuthContext';
import { SellerPullPanel, useSellerApi, type Seller } from '@/components/admin/live/SellerPullPanel';
import {
  LIVE_FILTERS, LIVE_FILTER_HINT, LIVE_FILTER_LABEL, SELLER_PULL_HINT, liveParams, type LiveFilter, type LiveView,
} from '@/utils/bulkMatcherHome';

export default function LivePhotosScreen() {
  const colors = useColors();
  const router = useRouter();
  const params = useLocalSearchParams<{ view?: string; filter?: string }>();
  const initial = liveParams(params);
  const [view, setView] = useState<LiveView>(initial.view);
  const [filter, setFilter] = useState<LiveFilter>(initial.filter);
  const [pullTotal, setPullTotal] = useState<number | null>(null);
  const [allTotal, setAllTotal] = useState<number | null>(null);
  const { session } = useAuth();
  const token = session?.access_token;
  const sellerApi = useSellerApi();

  // A new address (a push or a notification) while the screen is open.
  useEffect(() => {
    const next = liveParams(params);
    setView(next.view);
    setFilter(next.filter);
  }, [params.view, params.filter]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Seller pull (N)": the photos pulled across every seller. Left off if the call fails.
  useEffect(() => {
    if (!token) return;
    let live = true;
    sellerApi<{ sellers: Seller[] }>('/admin/bulk-images/seller-photos/sellers')
      .then((r) => { if (live) setPullTotal(r.sellers.reduce((t, s) => t + s.total, 0)); })
      .catch(() => {});
    return () => { live = false; };
  }, [sellerApi, token]);

  // "All N": the total on the first page of GET /published. Plain "All" on an older server.
  useEffect(() => {
    if (!token) return;
    let live = true;
    fetchPublishedTotal(token).then((n) => { if (live) setAllTotal(n); }).catch(() => {});
    return () => { live = false; };
  }, [token]);

  // Keep the address in step, so a refresh or a shared link lands on the same list.
  const show = (v: LiveView, f: LiveFilter) => {
    setView(v);
    setFilter(f);
    router.setParams?.({ view: v === 'seller' ? 'seller' : undefined, filter: f });
  };

  return (
    <>
      <Stack.Screen options={{ title: 'Live photos' }} />
      <ScrollView style={{ flex: 1, backgroundColor: colors.homeBackground }} contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">
        <SegmentedControl<LiveView>
          value={view}
          onChange={(v) => show(v, filter)}
          options={[
            { value: 'pins', label: 'On pin pages', tone: 'coral' },
            { value: 'seller', label: pullTotal === null ? 'Seller pull' : `Seller pull (${pullTotal.toLocaleString()})`, tone: 'coral' },
          ]}
        />

        {view === 'pins' && (
          <View style={liveStyles.wrap} testID="live-filters">
            {LIVE_FILTERS.map((f) => (
              <FilterChip key={f} testID={`live-filter-${f}`} label={f === 'all' && allTotal !== null ? `${LIVE_FILTER_LABEL[f]} ${allTotal.toLocaleString()}` : LIVE_FILTER_LABEL[f]} on={filter === f} onPress={() => show('pins', f)} />
            ))}
          </View>
        )}
        <Text testID="live-hint" style={[styles.hint, { color: colors.homeMuted }]}>
          {view === 'seller' ? SELLER_PULL_HINT : LIVE_FILTER_HINT[filter]}
        </Text>

        {view === 'seller' ? <SellerPullPanel />
          : filter === 'today' ? <PublishedTodayPanel />
          : filter === 'ebay' ? <EbayReviewPanel />
          : <PublishedPhotosPanel key={filter} filter={filter === 'fix' ? 'flagged' : 'all'} />}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12, paddingBottom: Platform.OS === 'web' ? 32 : 48, maxWidth: 1100, width: '100%', alignSelf: 'center' },
  hint: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
});
