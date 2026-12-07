/**
 * Full-screen pin search.
 *
 * Opened from the Find tab. Shows recent searches and popular pins while
 * idle; typing runs a debounced database search (title / brand / series /
 * character) and lists clickable pins that navigate to the pin detail page.
 * Also where Collection → + → Add Pin lands; the idle state links to
 * /browse-catalogue for multi-select adding.
 */
import { useTileSoldValues } from '@/hooks/useTileSoldValues';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useColors } from '@/hooks/useColors';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { useCollection } from '@/context/CollectionContext';
import { QuickAddSheet } from '@/components/QuickAddSheet';
import { usePinActions } from '@/components/PinActionsSheet';
import { Button, IconButton } from '@/components/ui/Button';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { getPinImageSource } from '@/utils/pinImage';
import { StatusBadge } from '@/components/ui';
import { Skeleton, SkeletonBlock, SkeletonRow } from '@/components/ui/Skeleton';
import { ErrorState } from '@/components/ui/ErrorState';
import { toUserError, type UserError } from '@/utils/userError';
import { radius, spacing } from '@/constants/theme';
import {
  SEARCH_PAGE_SIZE,
  appendSearchPage,
  hasMoreResults,
  resultCountLabel,
} from '@/utils/searchPaging';
import type { CataloguePin } from '@workspace/pin-repository';
import { PinImage } from '@/components/ui/PinImage';
import { searchResultSubtitle } from '@/utils/searchSubtitle';

const RECENTS_KEY = 'recent_pin_searches';
const MAX_RECENTS = 8;

/**
 * Ranks a pin's relevance to a search query so collector-intent matches
 * (character metadata) outrank incidental text matches (e.g. "Mickey" only
 * appearing inside "Mickey's of Glendale" as a brand/collection name).
 * Lower is more relevant. Generic — works for any character name, not just
 * specific examples.
 */
function matchRank(pin: CataloguePin, query: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 6;

  // Tier 1 — character metadata match (junction-table characters, plus the
  // enriched main/all-characters text columns for pins not yet linked in
  // the junction table).
  const charNames = pin.characters.map(c => c.toLowerCase());
  const charText = `${pin.mainCharacter ?? ''};${pin.allCharacters ?? ''}`.toLowerCase();
  if (charNames.some(c => c === q)) return 0;
  if (charNames.some(c => c.startsWith(q)) || pin.mainCharacter?.toLowerCase().startsWith(q)) return 1;
  if (charNames.some(c => c.includes(q)) || charText.includes(q)) return 2;

  // Tier 2 — pin title match
  const title = pin.title.toLowerCase();
  if (title.startsWith(q)) return 3;
  if (title.includes(q)) return 4;

  // Tier 3 — set/series match
  if (pin.collection.toLowerCase().includes(q)) return 5;

  // Tier 4 — everything else (brand, aliases, subject, etc.)
  return 6;
}

export default function SearchScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pinActions = usePinActions();
  const { pins, repository } = usePinCatalogue();
  const { getEntry } = useCollection();

  // `q` pre-fills the box, e.g. from a scan's "Search the catalogue" recovery.
  const { q } = useLocalSearchParams<{ q?: string }>();
  const [query, setQuery] = useState(() => (typeof q === 'string' ? q : ''));
  useEffect(() => {
    if (typeof q === 'string' && q) setQuery(q);
  }, [q]);
  const [quickAddPin, setQuickAddPin] = useState<CataloguePin | null>(null);
  const [results, setResults] = useState<CataloguePin[]>([]);
  // One batched request for the results' home-market sold values (#915).
  const resultIds = useMemo(() => results.map(p => p.id), [results]);
  const soldLabelFor = useTileSoldValues(resultIds);
  const [searching, setSearching] = useState(false);
  // A failed search says why and offers Retry, instead of "No pins found" (UX-046).
  const [searchError, setSearchError] = useState<UserError | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  const [total, setTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const offsetRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const moreRef = useRef(false);
  const [recents, setRecents] = useState<string[]>([]);
  const seq = useRef(0);

  const pinsRef = useRef(pins);
  pinsRef.current = pins;

  // ── Recents ────────────────────────────────────────────────────────────────
  useEffect(() => {
    AsyncStorage.getItem(RECENTS_KEY)
      .then(raw => {
        if (!raw) return;
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setRecents(parsed.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENTS));
        }
      })
      .catch(() => { /* ignore */ });
  }, []);

  const saveRecent = useCallback((term: string) => {
    const t = term.trim();
    if (t.length < 2) return;
    setRecents(prev => {
      const next = [t, ...prev.filter(r => r.toLowerCase() !== t.toLowerCase())].slice(0, MAX_RECENTS);
      AsyncStorage.setItem(RECENTS_KEY, JSON.stringify(next)).catch(() => { /* ignore */ });
      return next;
    });
  }, []);

  const removeRecent = useCallback((term: string) => {
    setRecents(prev => {
      const next = prev.filter(r => r !== term);
      AsyncStorage.setItem(RECENTS_KEY, JSON.stringify(next)).catch(() => { /* ignore */ });
      return next;
    });
  }, []);

  const clearRecents = useCallback(() => {
    setRecents([]);
    AsyncStorage.removeItem(RECENTS_KEY).catch(() => { /* ignore */ });
  }, []);

  // ── Debounced database search ───────────────────────────────────────────────
  useEffect(() => {
    const q = query.trim();
    const mySeq = ++seq.current;
    setResults([]);
    setTotal(0);
    setSearchError(null);
    setLoadingMore(false);
    setLoadMoreFailed(false);
    offsetRef.current = 0;
    loadingMoreRef.current = false;
    moreRef.current = false;

    if (!q) { setSearching(false); return; }

    // Mock-mode fallback: filter cached list locally.
    if (!repository) {
      const lower = q.toLowerCase();
      const all = pinsRef.current
          .filter(
            p =>
              p.title.toLowerCase().includes(lower) ||
              p.characters.some(c => c.toLowerCase().includes(lower)) ||
              p.collection.toLowerCase().includes(lower) ||
              p.brand.toLowerCase().includes(lower),
          )
          .sort((a, b) => matchRank(a, q) - matchRank(b, q));
      setResults(all);
      setTotal(all.length);
      return;
    }

    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const page = await repository.searchPinsPage(q, { limit: SEARCH_PAGE_SIZE, offset: 0 });
        if (mySeq !== seq.current) return;
        // Rank within the page so character matches (collector intent) come
        // before incidental text matches; later pages append in server order.
        const ranked = page.pins.slice().sort((a, b) => matchRank(a, q) - matchRank(b, q));
        offsetRef.current = page.pins.length;
        moreRef.current = hasMoreResults(offsetRef.current, page.total, page.pins.length);
        setResults(ranked);
        setTotal(page.total);
      } catch (e) {
        if (mySeq === seq.current) {
          setResults([]);
          setSearchError(toUserError(e, 'search'));
        }
      } finally {
        if (mySeq === seq.current) setSearching(false);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [query, repository, retryKey]);

  const loadMore = useCallback(async () => {
    const q = query.trim();
    if (!repository || !q || !moreRef.current || loadingMoreRef.current) return;
    const mySeq = seq.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreFailed(false);
    try {
      const page = await repository.searchPinsPage(q, {
        limit: SEARCH_PAGE_SIZE,
        offset: offsetRef.current,
      });
      if (mySeq !== seq.current) return;
      offsetRef.current += page.pins.length;
      moreRef.current = hasMoreResults(offsetRef.current, page.total, page.pins.length);
      setResults(prev => appendSearchPage(prev, page.pins));
      setTotal(page.total);
    } catch {
      if (mySeq === seq.current) setLoadMoreFailed(true);
    } finally {
      if (mySeq === seq.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [query, repository]);

  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
    if (contentSize.height - (layoutMeasurement.height + contentOffset.y) < 400) {
      void loadMore();
    }
  }, [loadMore]);

  const openPin = useCallback((pin: CataloguePin) => {
    saveRecent(query);
    Keyboard.dismiss();
    router.push({ pathname: '/pin/[id]', params: { id: pin.id } });
  }, [query, router, saveRecent]);

  // ── Popular pins (prefers ones with images) ─────────────────────────────────
  // One small page from the catalogue: there's no preloaded list to pick from
  // any more (#25). Mock mode uses the mock catalogue.
  const [popularPage, setPopularPage] = useState<CataloguePin[] | null>(null);
  useEffect(() => {
    if (!repository) return;
    let cancelled = false;
    repository.searchPinsPage('', { limit: 24, offset: 0 })
      .then(page => { if (!cancelled) setPopularPage(page.pins); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [repository]);
  const popular = useMemo(() => {
    const pool = repository ? (popularPage ?? []) : pins;
    const withImages = pool.filter(p => p.imageUrl);
    const source = withImages.length >= 6 ? withImages : pool;
    return source.slice(0, 6);
  }, [repository, popularPage, pins]);

  const topPad = Platform.OS === 'web' ? Math.max(insets.top, 20) : insets.top;
  const showIdle = !query.trim();

  return (
    <View style={[styles.screen, { backgroundColor: colors.homeBackground, paddingTop: topPad }]}>
      {/* ── Header: back + search input ── */}
      <ScreenHeader
        safeArea={false}
        onBack={() => (router.canGoBack() ? router.back() : router.replace('/(tabs)/scan'))}
      >
        <View style={[styles.inputWrap, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine, borderRadius: radius.pill }]}>
          <Feather name="search" size={16} color={colors.homeMuted} />
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search pins, characters, & more…"
            placeholderTextColor={colors.homeMuted}
            style={[styles.input, { color: colors.homeInk }]}
            autoFocus
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            onSubmitEditing={() => saveRecent(query)}
          />
          {query.length > 0 && (
            <IconButton
              icon="x-circle"
              iconSize={16}
              color={colors.homeMuted}
              accessibilityLabel="Clear search"
              onPress={() => setQuery('')}
              style={styles.inputClear}
            />
          )}
        </View>
      </ScreenHeader>

      <ScrollView
        style={styles.body}
        keyboardShouldPersistTaps="handled"
        onScroll={onScroll}
        scrollEventThrottle={100}
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
      >
        {showIdle ? (
          <>
            {/* ── Browse the catalogue (multi-select add) ── */}
            <View style={styles.section}>
              <TouchableOpacity
                onPress={() => { Keyboard.dismiss(); router.push('/browse-catalogue'); }}
                activeOpacity={0.85}
                accessibilityRole="button"
                style={[styles.browseCta, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, borderRadius: radius.lg }]}
              >
                <View style={[styles.browseIcon, { backgroundColor: colors.homeCoral + '1A' }]}>
                  <Feather name="grid" size={18} color={colors.homeCoral} />
                </View>
                <View style={styles.resultInfo}>
                  <Text style={[styles.resultTitle, { color: colors.homeInk }]}>Browse the catalogue</Text>
                  <Text style={[styles.resultMeta, { color: colors.homeMuted }]}>Filter, select several pins, and add them in one go</Text>
                </View>
                <Feather name="chevron-right" size={18} color={colors.homeMuted} />
              </TouchableOpacity>
            </View>

            {/* ── Beta catalogue note ── */}
            <View style={styles.betaNote}>
              <Feather name="info" size={12} color={colors.homeMuted} />
              <Text style={[styles.betaNoteText, { color: colors.homeMuted }]}>
                PinHunt's catalogue is currently a curated beta collection. More pins will be
                added as catalogue integrations and community validation become available.
              </Text>
            </View>

            {/* ── Recent searches ── */}
            {recents.length > 0 && (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>Recent Searches</Text>
                  <Button variant="text" label="Clear all" accessibilityLabel="Clear recent searches" onPress={clearRecents} style={styles.clearAll} />
                </View>
                {recents.map(term => (
                  <View key={term} style={styles.recentRow}>
                    <TouchableOpacity style={styles.recentTap} onPress={() => setQuery(term)} activeOpacity={0.7} accessibilityRole="button" accessibilityLabel={`Search again for ${term}`}>
                      <Feather name="clock" size={15} color={colors.homeMuted} />
                      <Text style={[styles.recentText, { color: colors.homeInk }]} numberOfLines={1}>{term}</Text>
                    </TouchableOpacity>
                    <IconButton
                      icon="x"
                      iconSize={14}
                      color={colors.homeMuted}
                      accessibilityLabel={`Remove ${term} from recent searches`}
                      onPress={() => removeRecent(term)}
                      style={styles.recentRemove}
                    />
                  </View>
                ))}
              </View>
            )}

            {/* ── Popular pins ── */}
            {popular.length > 0 && (
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>Popular Pins</Text>
                <View style={styles.popularGrid}>
                  {popular.map(pin => (
                    <TouchableOpacity
                      key={pin.id}
                      style={[styles.popularCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine, borderRadius: radius.lg }]}
                      onPress={() => openPin(pin)}
                      activeOpacity={0.8}
                      accessibilityRole="button"
                      accessibilityLabel={pin.title}
                    >
                      <PinImage source={getPinImageSource(pin)} style={styles.popularImage} contentFit="contain" />
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            )}
          </>
        ) : (
          <View style={styles.section}>
            {searching && results.length === 0 ? (
              // Shaped like the result count + rows that replace it (UX-045).
              <Skeleton label="Searching pins">
                <SkeletonBlock width={96} height={11} style={styles.resultCountSkeleton} />
                {Array.from({ length: 6 }, (_, i) => (
                  <SkeletonRow key={i} style={[styles.resultRow, { borderBottomColor: colors.homeLine }]} />
                ))}
              </Skeleton>
            ) : searchError ? (
              <ErrorState error={searchError} onRetry={() => setRetryKey(k => k + 1)} />
            ) : results.length === 0 ? (
              <>
                <View style={styles.stateRow}>
                  <Feather name="search" size={15} color={colors.homeMuted} />
                  <Text style={[styles.stateText, { color: colors.homeMuted }]}>No pins found</Text>
                </View>
                <Button
                  variant="secondary"
                  icon="plus-circle"
                  label="Can't find it? Add this pin to the catalogue"
                  onPress={() => router.push({ pathname: '/add-pin', params: { name: query.trim() } })}
                  style={styles.addPinLink}
                />
              </>
            ) : (
              <>
              <Text style={[styles.resultCount, { color: colors.homeMuted }]} accessibilityRole="header">
                {resultCountLabel(total)}
              </Text>
              {results.map(pin => {
                const status = getEntry(pin.id)?.status;
                const inCollection = !!status && status !== 'none';
                return (
                  <TouchableOpacity
                    key={pin.id}
                    onPress={() => openPin(pin)}
                    onLongPress={() => pinActions.open(pin)}
                    {...pinActions.a11y(pin)}
                    activeOpacity={0.8}
                    style={[styles.resultRow, { borderBottomColor: colors.homeLine }]}
                  >
                    <PinImage source={getPinImageSource(pin)} style={[styles.resultImage, { backgroundColor: colors.homeAqua }]} />
                    <View style={styles.resultInfo}>
                      <Text style={[styles.resultTitle, { color: colors.homeInk }]} numberOfLines={1}>{pin.title}</Text>
                      <Text style={[styles.resultMeta, { color: colors.homeMuted }]} numberOfLines={1}>
                        {searchResultSubtitle(pin)}
                      </Text>
                      {soldLabelFor(pin.id) ? (
                        <Text testID="search-result-sold" style={[styles.resultMeta, { color: colors.homeMuted }]} numberOfLines={1}>
                          {soldLabelFor(pin.id)}
                        </Text>
                      ) : null}
                      {inCollection && (
                        <View style={styles.resultStatus}>
                          <StatusBadge status={status} />
                        </View>
                      )}
                    </View>
                    <TouchableOpacity
                      onPress={e => { e.stopPropagation?.(); saveRecent(query); setQuickAddPin(pin); }}
                      activeOpacity={0.8}
                      accessibilityRole="button"
                      accessibilityLabel={inCollection ? `Change status of ${pin.title}` : `Quick add ${pin.title}`}
                      style={styles.quickAddTarget}
                    >
                      <View style={[styles.quickAddBtn, { backgroundColor: colors.homeCoral }]}>
                        <Feather name={inCollection ? 'edit-2' : 'plus'} size={inCollection ? 13 : 15} color={colors.homeSurface} />
                      </View>
                    </TouchableOpacity>
                  </TouchableOpacity>
                );
              })}
              {loadingMore ? (
                <View style={styles.stateRow}>
                  <ActivityIndicator size="small" color={colors.homeMuted} />
                  <Text style={[styles.stateText, { color: colors.homeMuted }]}>Loading more…</Text>
                </View>
              ) : loadMoreFailed ? (
                <TouchableOpacity onPress={() => void loadMore()} style={styles.stateRow} accessibilityRole="button">
                  <Feather name="refresh-cw" size={14} color={colors.homeMuted} />
                  <Text style={[styles.stateText, { color: colors.homeMuted }]}>Couldn&apos;t load more. Tap to retry</Text>
                </TouchableOpacity>
              ) : results.length >= total ? (
                <Text style={[styles.endOfList, { color: colors.homeMuted }]}>End of results</Text>
              ) : null}
              </>
            )}
          </View>
        )}
      </ScrollView>

      <QuickAddSheet pin={quickAddPin} onClose={() => setQuickAddPin(null)} />
      {pinActions.sheet}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  inputWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    paddingHorizontal: spacing.md,
    height: 40,
    gap: spacing.sm,
    overflow: 'visible',
  },
  // minWidth 0: on web the <input> otherwise keeps a ~20-character minimum
  // width and pushes the page wider than a 320 pt screen.
  input: { flex: 1, minWidth: 0, fontSize: 15, paddingVertical: 0, fontFamily: 'Inter_400Regular' },
  body: { flex: 1 },
  section: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg },
  betaNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm - 2,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  betaNoteText: { flex: 1, fontSize: 11, fontFamily: 'Inter_500Medium', lineHeight: 16 },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  sectionTitle: { fontSize: 16, fontFamily: 'Inter_700Bold', marginBottom: spacing.xs },
  clearAll: { marginRight: -spacing.sm },
  // 44 pt target that overhangs the 40 pt field instead of growing it.
  inputClear: { marginVertical: -2, marginRight: -spacing.md },
  recentRow: { flexDirection: 'row', alignItems: 'center' },
  recentTap: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm + 2, minHeight: 44 },
  recentText: { fontSize: 15, flex: 1, fontFamily: 'Inter_400Regular' },
  recentRemove: { marginRight: -spacing.sm },

  popularGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm + 2, marginTop: spacing.sm },
  popularCard: {
    width: '30.5%',
    aspectRatio: 1,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.sm + 2,
  },
  popularImage: { width: '100%', height: '100%' },
  resultCount: { fontSize: 13, fontFamily: 'Inter_500Medium', marginBottom: spacing.xs },
  resultCountSkeleton: { marginTop: 3, marginBottom: spacing.xs + 2 },
  endOfList: { fontSize: 13, textAlign: 'center', paddingVertical: spacing.lg, fontFamily: 'Inter_400Regular' },
  stateRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.lg },
  stateText: { fontSize: 14, fontFamily: 'Inter_400Regular' },
  addPinLink: { marginTop: 12 },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm + 2,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.md,
  },
  browseCta: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, borderWidth: 1, padding: spacing.md },
  browseIcon: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  // 64 pt so similar variants can be told apart (B-P2-01).
  resultImage: { width: 64, height: 64, borderRadius: radius.sm },
  resultInfo: { flex: 1 },
  resultStatus: { marginTop: 4 },
  // The 28 pt disc sits in a 44 pt target.
  quickAddTarget: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -8 },
  quickAddBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resultTitle: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  resultMeta: { fontSize: 13, marginTop: 2, fontFamily: 'Inter_400Regular' },
});
