/**
 * Browse the Catalogue — multi-select add for collectors.
 *
 * Lists every publicly browsable catalogue pin grouped by set, with search
 * and filters (maker, set, year, edition, hide pins I have). Collectors tap pins
 * to select them — or "Select all" on a set — then add the whole selection
 * to their collection (owned) or ISO (wanted) in one go, or onto an existing
 * or new board (which also marks them owned — boards only hold pins the
 * collector has, see BoardsContext.addPinToBoard).
 *
 * Filters live on one full-height Filters sheet with a live "Show N pins"
 * (#986, components/CatalogueFiltersSheet); the ones on show as removable
 * chips under the search bar.
 *
 * Reached from Search ("Browse the catalogue") and, in add mode, from
 * Collection → + → Add from catalogue (#353). With `board=<id>` (a board's
 * Add Pins → Search the catalogue, #973) the selection goes straight onto
 * that board and the screen returns to it. Writes go through CollectionContext's
 * setStatuses (one batched sync), with the same retry behaviour as single adds.
 *
 * Pins already owned or for trade are shown but can't be selected; ISO
 * pins can be selected so "Add to Collection" moves them to owned.
 * Tapping a pin's picture selects it; tapping its name opens the pin (#377).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  useWindowDimensions,
  Platform,
  RefreshControl,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { catalogueMaker, type CatalogueBrowsePin } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { ADD_PINS_LABEL } from '@/utils/addPinsOnboarding';
import { useToast } from '@/components/ui/Toast';
import { useCatalogueBrowseIndex } from '@/hooks/useCatalogueBrowseIndex';
import { useCollection } from '@/context/CollectionContext';
import { useBoards } from '@/context/BoardsContext';
import { useFeature } from '@/hooks/useFeature';
import { useCoverageFor } from '@/hooks/useCatalogueCoverage';
import { needsPhoto } from '@/utils/photoGaps';
import { CatalogueSearchScreen, CATALOGUE_SEARCH_PLACEHOLDER } from '@/components/CatalogueSearchScreen';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { EmptyState } from '@/components/EmptyState';
import { PinTile } from '@/components/ui/PinTile';
import { Sheet } from '@/components/ui/Sheet';
import { CatalogueFiltersSheet, type CatalogueFilterChoice } from '@/components/CatalogueFiltersSheet';
import { pinGridColumns, pinTileSize, PIN_GRID_GUTTER } from '@/components/ui/PinGrid';
import { radius, spacing } from '@/constants/theme';
import { editionLabel } from '@/utils/editionLabel';
import { subscribeScanPick, type ScanPick } from '@/utils/scanPickHandoff';

const SEARCH_DEBOUNCE_MS = 300;

export default function BrowseCatalogueScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  // `mode=add` is the "Add from catalogue" entry point (UX-055, #353): same screen,
  // framed for building a collection, with a Done button and running count.
  const { mode, board: boardParam } = useLocalSearchParams<{ mode?: string; board?: string }>();
  const addMode = mode === 'add';
  // Three bulk buttons share one row; on narrow phones drop their icons so
  // "For Trade" stays on one line.
  const { width: screenWidth } = useWindowDimensions();
  const narrow = screenWidth < 360;
  // Same columns and tile size as every other pin grid (PinGrid, UX-043).
  const columns = pinGridColumns(screenWidth);
  const tileSize = pinTileSize(screenWidth, columns);
  const [addedCount, setAddedCount] = useState(0);
  // Pins added as owned/For Trade this visit, for the photo prompt on Done (UX-056).
  const [addedOwnedIds, setAddedOwnedIds] = useState<string[]>([]);
  const [photoPrompt, setPhotoPrompt] = useState<string[] | null>(null);
  // Photo contributors (beta: contributor tier) see which pins have no catalogue photo.
  const { enabled: canContribute } = useFeature('catalogue_contributions');
  const [query, setQuery] = useState('');
  const [setFilter, setSetFilter] = useState<string | null>(null);
  const [yearFilter, setYearFilter] = useState<number | null>(null);
  const [editionFilter, setEditionFilter] = useState<string | null>(null);
  const [makerFilter, setMakerFilter] = useState<string | null>(null);
  // Search runs on the server, so wait for a pause in typing.
  const [debouncedQuery, setDebouncedQuery] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [query]);
  const browseFilters = useMemo(
    () => ({ query: debouncedQuery, setName: setFilter, year: yearFilter, edition: editionFilter, ...(makerFilter ? { maker: makerFilter } : {}) }),
    [debouncedQuery, setFilter, yearFilter, editionFilter, makerFilter],
  );
  const {
    rows, total, catalogueTotal, loading, loadingMore, hasMore, error, loadMore, refresh, loadSetNames, loadFacets,
    countPins, matchingIds,
  } = useCatalogueBrowseIndex(browseFilters);
  // Photo status only for the pins loaded so far (not the whole catalogue).
  const loadedIds = useMemo(() => rows.map(r => r.id), [rows]);
  const { rows: coverage } = useCoverageFor(canContribute, loadedIds);
  const photoNeededIds = useMemo(
    () => new Set(canContribute ? coverage.filter(needsPhoto).map(r => r.pinhuntId) : []),
    [canContribute, coverage],
  );
  const { collection, setStatuses } = useCollection();
  const { customBoards, createBoard, addPinsToBoard } = useBoards();
  // Opened from a board's Add Pins (#973): everything selected goes onto it.
  const targetBoard = boardParam ? customBoards.find(b => b.id === boardParam) ?? null : null;
  const screenTitle = targetBoard ? 'Add to board' : addMode ? ADD_PINS_LABEL : 'Catalogue';
  const [hideHave, setHideHave] = useState(false);
  // The full-screen search (#987), opened from the search box.
  const [searchOpen, setSearchOpen] = useState(false);
  const setsForSearch = useRef<ReadonlyArray<readonly [string, number | null]> | null>(null);
  // The Filters sheet; each opening starts a fresh draft (#986).
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filtersSession, setFiltersSession] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [refreshing, setRefreshing] = useState(false);
  const toast = useToast();
  // Undo can run after later renders; use the latest setStatuses.
  const setStatusesRef = useRef(setStatuses);
  setStatusesRef.current = setStatuses;
  const [boardSheetOpen, setBoardSheetOpen] = useState(false);
  // Board adds wait until the pins are Owned in the collection (setStatuses
  // commits on the next render) — same pattern as QuickAddSheet.
  const [pendingBoard, setPendingBoard] = useState<{ boardId: string; boardName: string; pinIds: string[]; added: number; goBack?: boolean } | null>(null);

  useEffect(() => {
    if (!pendingBoard) return;
    const ready = pendingBoard.pinIds.every(id => {
      const s = collection[id]?.status;
      return s === 'owned' || s === 'for_trade';
    });
    if (!ready) return;
    addPinsToBoard(pendingBoard.boardId, pendingBoard.pinIds);
    const { boardId, boardName, added, goBack } = pendingBoard;
    const message = `Added to ${boardName}${added > 0 ? ` · ${added} new to your collection` : ''}`;
    setPendingBoard(null);
    if (goBack) {
      // Back to the board the collector came from: they see the pins land.
      toast.show({ message });
      if (router.canGoBack()) router.back();
      else router.replace({ pathname: '/board/[id]', params: { id: boardId } });
      return;
    }
    toast.show({
      message,
      action: { label: 'View board', onPress: () => router.push({ pathname: '/board/[id]', params: { id: boardId } }) },
    });
  }, [pendingBoard, collection, addPinsToBoard, toast, router]);

  const botPad = Platform.OS === 'web' ? 34 : insets.bottom;

  const statusOf = (id: string) => collection[id]?.status;
  const isLocked = (id: string) => {
    const s = statusOf(id);
    return s === 'owned' || s === 'for_trade';
  };

  // Pins I have (owned or for trade): "Hide pins I have" takes them out.
  const heldIds = useMemo(
    () => Object.entries(collection).filter(([, e]) => e.status === 'owned' || e.status === 'for_trade').map(([id]) => id),
    [collection],
  );
  const applied: CatalogueFilterChoice = { setName: setFilter, year: yearFilter, edition: editionFilter, maker: makerFilter, hideHave };
  /**
   * How many pins I have match these filters: those among the loaded rows
   * (when the filters are the list's own) plus those the device can match
   * from my own pins' details. The list and the Filters sheet's "Show N
   * pins" count them the same way, so the two numbers agree.
   */
  const hiddenCount = (f: CatalogueFilterChoice) => {
    const ids = new Set(matchingIds ? matchingIds(heldIds, { query: debouncedQuery, setName: f.setName, year: f.year, edition: f.edition, ...(f.maker ? { maker: f.maker } : {}) }) : []);
    if (f.setName === setFilter && f.year === yearFilter && f.edition === editionFilter && f.maker === makerFilter) {
      for (const r of rows) if (isLocked(r.id)) ids.add(r.id);
    }
    return ids.size;
  };

  // Search, set, year and edition are applied on the server; "Hide pins I
  // have" is about this collector's own pins, so it's applied here.
  const { sections, matchCount } = useMemo(() => {
    const bySet = new Map<string, CatalogueBrowsePin[]>();
    for (const r of rows) {
      if (hideHave && isLocked(r.id)) continue;
      const list = bySet.get(r.setName) ?? [];
      list.push(r);
      bySet.set(r.setName, list);
    }
    const out = [...bySet.entries()].map(([setName, pins]) => {
      const chunks: CatalogueBrowsePin[][] = [];
      for (let i = 0; i < pins.length; i += columns) chunks.push(pins.slice(i, i + columns));
      return { title: setName, pins, data: chunks };
    });
    const hidden = hideHave ? hiddenCount(applied) : 0;
    return { sections: out, matchCount: Math.max(0, (total ?? rows.length) - hidden) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, total, hideHave, collection, columns, matchingIds, heldIds, debouncedQuery, setFilter, yearFilter, editionFilter, makerFilter]);

  const openSet = (collectionName: string) => router.push({ pathname: '/set/[collection]', params: { collection: collectionName } });
  const openPin = (id: string) => router.push({ pathname: '/pin/[id]', params: { id } });

  const toggle = (id: string) => {
    if (isLocked(id)) return;
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleSet = (pins: CatalogueBrowsePin[]) => {
    const selectable = pins.filter(p => !isLocked(p.id));
    const allSelected = selectable.length > 0 && selectable.every(p => selected.has(p.id));
    setSelected(prev => {
      const next = new Set(prev);
      for (const p of selectable) {
        if (allSelected) next.delete(p.id); else next.add(p.id);
      }
      return next;
    });
  };

  const addSelected = (status: 'owned' | 'for_trade' | 'wanted', { confirm = true } = {}) => {
    // Never downgrade: owned/for-trade pins stay put, ISO pins already in ISO are a no-op.
    const ids = [...selected].filter(id => {
      const current = statusOf(id);
      if (current === 'owned' || current === 'for_trade') return false;
      return !(status === 'wanted' && current === 'wanted');
    });
    // Only pins with no status or ISO can be added, so undo restores them exactly.
    const wasIso = ids.filter(id => statusOf(id) === 'wanted');
    const wasNone = ids.filter(id => statusOf(id) !== 'wanted');
    // One state update and one batched sync, however many pins.
    setStatuses(ids, status);
    setSelected(new Set());
    setAddedCount(n => n + ids.length);
    if (status !== 'wanted') setAddedOwnedIds(prev => [...prev, ...ids]);
    if (confirm) {
      const pins = `${ids.length} ${ids.length === 1 ? 'pin' : 'pins'}`;
      toast.show(ids.length === 0
        ? { message: 'Those pins were already in place' }
        : {
            message: status === 'owned' ? `Added ${pins} to your collection`
              : status === 'for_trade' ? `Added ${pins} for trade`
                : `Added ${pins} to your ISO`,
            action: {
              label: 'Undo',
              onPress: () => {
                if (wasNone.length) setStatusesRef.current(wasNone, 'none');
                if (wasIso.length) setStatusesRef.current(wasIso, 'wanted');
                setAddedCount(n => Math.max(0, n - ids.length));
                setAddedOwnedIds(prev => prev.filter(id => !ids.includes(id)));
              },
            },
          });
    }
    return ids.length;
  };

  const leave = () => (router.canGoBack() ? router.back() : router.replace('/(tabs)'));
  // Done: contributors who just added pins with no catalogue photo are asked
  // to photograph them while they're in hand (UX-056). Everyone else leaves.
  const finish = () => {
    const unphotographed = [...new Set(addedOwnedIds)].filter(id => photoNeededIds.has(id));
    if (unphotographed.length > 0) setPhotoPrompt(unphotographed);
    else leave();
  };

  const addSelectedToBoard = (boardId: string, boardName: string, goBack = false) => {
    const pinIds = [...selected];
    const added = addSelected('owned', { confirm: false });
    setBoardSheetOpen(false);
    setPendingBoard({ boardId, boardName, pinIds, added, goBack });
  };

  const addSelectedToNewBoard = (name: string) => {
    const board = createBoard(name);
    addSelectedToBoard(board.id, board.name);
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };

  const clearFilters = () => {
    setSetFilter(null);
    setYearFilter(null);
    setEditionFilter(null);
    setMakerFilter(null);
    setHideHave(false);
    setQuery('');
  };

  const anyFilter = !!(setFilter || yearFilter || editionFilter || makerFilter || hideHave || query.trim());
  // The filters that are on (not the typed search), each removable in one tap
  // from the no-results view (#977).
  const activeFilters: Array<{ key: string; label: string; remove: () => void }> = [
    ...(makerFilter ? [{ key: 'maker', label: `Remove ${catalogueMaker(makerFilter)?.label ?? makerFilter}`, remove: () => setMakerFilter(null) }] : []),
    ...(setFilter ? [{ key: 'set', label: `Remove set ${setFilter}`, remove: () => setSetFilter(null) }] : []),
    ...(yearFilter ? [{ key: 'year', label: `Remove ${yearFilter}`, remove: () => setYearFilter(null) }] : []),
    ...(editionFilter ? [{ key: 'edition', label: `Remove ${editionLabel(editionFilter)}`, remove: () => setEditionFilter(null) }] : []),
    ...(hideHave ? [{ key: 'have', label: 'Show pins I have', remove: () => setHideHave(false) }] : []),
  ];

  // "Scan a pin" (#988): the scanner (/scan-pick) hands back the pin the
  // collector confirmed. Show it (search by its name, no filter that could
  // hide it) and select it for adding; owned/For Trade pins can't be.
  const onScanPick = useRef<(pick: ScanPick) => void>(() => {});
  onScanPick.current = pick => {
    setQuery(pick.title);
    setSetFilter(null);
    setYearFilter(null);
    setEditionFilter(null);
    setMakerFilter(null);
    setHideHave(false);
    if (isLocked(pick.id)) {
      toast.show({ message: `You already have ${pick.title}` });
      return;
    }
    setSelected(prev => new Set(prev).add(pick.id));
    toast.show({ message: `Selected ${pick.title}` });
  };
  useEffect(() => subscribeScanPick(pick => onScanPick.current(pick)), []);

  // Full-screen spinner only on first open; while filtering, the search bar
  // stays put and the list shows the spinner.
  if (loading && rows.length === 0 && !anyFilter) {
    return (
      <View style={[styles.root, { backgroundColor: colors.homeBackground }]}>
        <Stack.Screen options={{ headerShown: false }} />
        <ScreenHeader title={screenTitle} />
        <View style={styles.center}>
          <ActivityIndicator color={colors.homeCoral} />
          <Text style={[styles.loadingText, { color: colors.homeMuted }]}>Loading the catalogue…</Text>
        </View>
      </View>
    );
  }

  // The filters on show under the search bar, each removable in one tap (#986).
  const appliedChips: Array<{ key: string; label: string; remove: () => void }> = [
    ...(makerFilter ? [{ key: 'maker', label: catalogueMaker(makerFilter)?.label ?? makerFilter, remove: () => setMakerFilter(null) }] : []),
    ...(setFilter ? [{ key: 'set', label: `Set: ${setFilter}`, remove: () => setSetFilter(null) }] : []),
    ...(editionFilter ? [{ key: 'edition', label: editionLabel(editionFilter), remove: () => setEditionFilter(null) }] : []),
    ...(yearFilter ? [{ key: 'year', label: String(yearFilter), remove: () => setYearFilter(null) }] : []),
    ...(hideHave ? [{ key: 'have', label: 'Hide pins I have', remove: () => setHideHave(false) }] : []),
  ];

  // Every set with its size, for the search's set suggestions: the whole
  // catalogue's counts (109), else the names alone. Kept for the visit.
  const loadSetsForSearch = async (): Promise<ReadonlyArray<readonly [string, number | null]>> => {
    if (setsForSearch.current) return setsForSearch.current;
    const facets = await loadFacets({ query: '', setName: null, year: null, edition: null }).catch(() => null);
    const sets: ReadonlyArray<readonly [string, number | null]> = facets
      ? facets.sets.map(s => [s.value, s.count] as const)
      : (await loadSetNames()).filter(n => n && n !== 'Uncategorised').map(n => [n, null] as const);
    setsForSearch.current = sets;
    return sets;
  };
  const closeSearch = (q: string) => {
    setQuery(q);
    setSearchOpen(false);
  };

  const openFilters = () => {
    setFiltersSession(n => n + 1);
    setFiltersOpen(true);
  };
  const applyFilters = (f: CatalogueFilterChoice) => {
    setSetFilter(f.setName);
    setYearFilter(f.year);
    setEditionFilter(f.edition);
    setMakerFilter(f.maker);
    setHideHave(f.hideHave);
    setFiltersOpen(false);
  };

  const header = (
    <View style={styles.header}>
      {addMode && (
        <Text style={[styles.addHint, { color: colors.homeMuted }]}>
          Tap pins to select them. Tap a name to see the pin.
        </Text>
      )}
      {/* Tapping the search box opens the full-screen search (#987). */}
      <View style={[styles.searchBox, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}>
        <TouchableOpacity
          onPress={() => setSearchOpen(true)}
          activeOpacity={0.7}
          style={styles.searchBoxTap}
          accessibilityRole="search"
          accessibilityLabel={query.trim() ? `Search: ${query.trim()}. Tap to change` : CATALOGUE_SEARCH_PLACEHOLDER}
          testID="catalogue-search-open"
        >
          <Feather name="search" size={16} color={colors.homeMuted} />
          <Text
            style={[styles.searchBoxText, { color: query.trim() ? colors.homeInk : colors.homeMuted }]}
            numberOfLines={1}
          >
            {query.trim() || CATALOGUE_SEARCH_PLACEHOLDER}
          </Text>
        </TouchableOpacity>
        {query.length > 0 && (
          <TouchableOpacity
            onPress={() => setQuery('')}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            accessibilityRole="button"
            accessibilityLabel="Clear search"
          >
            <Feather name="x-circle" size={16} color={colors.homeMuted} />
          </TouchableOpacity>
        )}
        {/* The pin in hand: scan it instead of typing (#988). */}
        <TouchableOpacity
          onPress={() => router.push('/scan-pick')}
          hitSlop={{ top: 10, bottom: 10, left: 6, right: 10 }}
          accessibilityRole="button"
          accessibilityLabel="Scan a pin"
          testID="catalogue-scan-pin"
          style={[styles.scanButton, { borderLeftColor: colors.homeLine }]}
        >
          <Feather name="camera" size={18} color={colors.homeCoral} />
        </TouchableOpacity>
      </View>
      {photoNeededIds.size > 0 && (
        <View style={styles.photoKey}>
          <View style={[styles.photoTag, { position: 'relative', left: 0, top: 0, backgroundColor: colors.homeSurface, borderColor: colors.homeCoral }]}>
            <Feather name="camera" size={11} color={colors.homeCoral} />
          </View>
          <Text style={[styles.metaText, { color: colors.homeMuted, flex: 1 }]}>No catalogue photo yet. Snap yours to help other collectors.</Text>
        </View>
      )}
      {/* One Filters button, then the filters that are on as removable chips.
          Chips wrap instead of scrolling so none is hidden off-screen (#756). */}
      <View style={styles.chips} testID="filter-chips">
        <TouchableOpacity
          onPress={openFilters}
          activeOpacity={0.8}
          hitSlop={{ top: 6, bottom: 6 }}
          accessibilityRole="button"
          accessibilityLabel={appliedChips.length > 0 ? `Filters, ${appliedChips.length} on` : 'Filters'}
          style={[styles.chip, {
            backgroundColor: appliedChips.length > 0 ? colors.homeInk : colors.homeSurface,
            borderColor: appliedChips.length > 0 ? colors.homeInk : colors.homeLine,
          }]}
        >
          <Feather name="sliders" size={14} color={appliedChips.length > 0 ? colors.homeSurface : colors.homeInk} />
          <Text style={[styles.chipLabel, { color: appliedChips.length > 0 ? colors.homeSurface : colors.homeInk }]} numberOfLines={1}>
            {appliedChips.length > 0 ? `Filters · ${appliedChips.length}` : 'Filters'}
          </Text>
        </TouchableOpacity>
        {appliedChips.map(f => (
          <TouchableOpacity
            key={f.key}
            onPress={f.remove}
            activeOpacity={0.8}
            hitSlop={{ top: 6, bottom: 6 }}
            accessibilityRole="button"
            accessibilityLabel={`Remove filter ${f.label}`}
            testID={`active-filter-${f.key}`}
            style={[styles.chip, styles.activeChip, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
          >
            <Text style={[styles.chipLabel, { color: colors.homeInk }]} numberOfLines={1}>{f.label}</Text>
            <Feather name="x" size={14} color={colors.homeInk} />
          </TouchableOpacity>
        ))}
      </View>
      <View style={styles.metaRow}>
        <Text style={[styles.metaText, { color: colors.homeMuted }]}>
          {matchCount.toLocaleString()} {matchCount === 1 ? 'pin' : 'pins'}
          {anyFilter && catalogueTotal !== null && catalogueTotal !== undefined ? ` of ${catalogueTotal.toLocaleString()}` : ''}
        </Text>
        {anyFilter && (
          <TouchableOpacity onPress={clearFilters} hitSlop={8} accessibilityRole="button">
            <Text style={[styles.metaLink, { color: colors.homeCoral }]}>Clear filters</Text>
          </TouchableOpacity>
        )}
      </View>
      {error && <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text>}
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.homeBackground }]}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenHeader title={screenTitle} />
      <SectionList
        sections={sections}
        keyExtractor={(chunk, i) => `${chunk[0]?.id ?? 'row'}-${i}`}
        ListHeaderComponent={header}
        stickySectionHeadersEnabled={false}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: botPad + (selected.size > 0 ? (targetBoard ? 100 : 180) : addMode || targetBoard ? 100 : 24) }}
        initialNumToRender={8}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        // Pins load a page at a time as the list nears the end.
        onEndReached={hasMore ? loadMore : undefined}
        onEndReachedThreshold={0.6}
        ListFooterComponent={loadingMore ? (
          <View style={styles.footer} accessibilityLabel="Loading more pins">
            <ActivityIndicator color={colors.homeCoral} />
          </View>
        ) : null}
        ListEmptyComponent={loading ? (
          <View style={styles.center} accessibilityLabel="Loading pins">
            <ActivityIndicator color={colors.homeCoral} />
          </View>
        ) : (
          <View style={styles.empty}>
            {activeFilters.length > 0 ? (
              // Filters are on: the pins probably exist, so say which filters
              // to drop rather than offer to add a pin (#977).
              <>
                <EmptyState icon="sliders" title="No pins with these filters" subtitle="Remove a filter to see more pins.">
                  <View style={styles.removeChips} testID="remove-filters">
                    {activeFilters.map(f => (
                      <TouchableOpacity
                        key={f.key}
                        onPress={f.remove}
                        activeOpacity={0.85}
                        accessibilityRole="button"
                        style={[styles.chip, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
                      >
                        <Feather name="x" size={13} color={colors.homeMuted} />
                        <Text style={[styles.chipLabel, { color: colors.homeInk }]} numberOfLines={1}>{f.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </EmptyState>
              </>
            ) : (
              <>
                <EmptyState
                  icon="search"
                  title={query.trim() ? `No pins match "${query.trim()}"` : 'No pins match'}
                  subtitle={query.trim() ? 'Check the spelling, or try a character, set or year.' : undefined}
                />
                {query.trim() ? (
                  <TouchableOpacity
                    onPress={() => router.push({ pathname: '/add-pin', params: { name: query.trim() } })}
                    activeOpacity={0.85}
                    accessibilityRole="button"
                    style={[styles.addPinLink, { borderColor: colors.homeCoral, backgroundColor: colors.homeCoral + '12' }]}
                  >
                    <Feather name="plus-circle" size={15} color={colors.homeCoral} />
                    <Text style={[styles.addPinLinkLabel, { color: colors.homeCoral }]}>
                      Can&apos;t find it? Add this pin to the catalogue
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </>
            )}
          </View>
        )}
        renderSectionHeader={({ section }) => {
          const selectable = section.pins.filter(p => !isLocked(p.id));
          const allSelected = selectable.length > 0 && selectable.every(p => selected.has(p.id));
          const have = section.pins.length - selectable.length;
          return (
            <View style={styles.sectionHeader}>
              <TouchableOpacity
                style={styles.sectionTitleHit}
                onPress={section.title === 'Uncategorised' ? undefined : () => openSet(section.title)}
                disabled={section.title === 'Uncategorised'}
                activeOpacity={0.7}
                accessibilityRole="button"
                accessibilityLabel={`Open set ${section.title}`}
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.sectionTitle, { color: colors.homeInk }]} numberOfLines={2}>{section.title}</Text>
                  <Text style={[styles.sectionMeta, { color: colors.homeMuted }]}>
                    {section.pins.length} {section.pins.length === 1 ? 'pin' : 'pins'}
                    {have > 0 ? ` · you have ${have}` : ''}
                  </Text>
                </View>
                {section.title !== 'Uncategorised' && <Feather name="chevron-right" size={16} color={colors.homeMuted} />}
              </TouchableOpacity>
              {selectable.length > 0 && (
                <TouchableOpacity
                  onPress={() => toggleSet(section.pins)}
                  hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
                  accessibilityRole="button"
                  accessibilityLabel={`${allSelected ? 'Deselect' : 'Select all'} in ${section.title}`}
                >
                  <Text style={[styles.selectAll, { color: colors.homeCoral }]}>
                    {allSelected ? 'Deselect' : 'Select all'}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          );
        }}
        renderItem={({ item: chunk }) => (
          <View style={styles.gridRow}>
            {chunk.map(pin => {
              const status = statusOf(pin.id);
              // Owned and For Trade pins are shown but can't be selected.
              const locked = status === 'owned' || status === 'for_trade';
              return (
                <PinTile
                  key={pin.id}
                  title={pin.title}
                  imageUrl={pin.imageUrl}
                  size={tileSize}
                  status={status}
                  dimmed={locked}
                  photoNeeded={photoNeededIds.has(pin.id)}
                  selected={selected.has(pin.id)}
                  selectionDisabled={locked}
                  onPress={() => toggle(pin.id)}
                  onLongPress={() => openPin(pin.id)}
                  // Tapping the picture selects; the name opens the pin (#377).
                  onTitlePress={() => openPin(pin.id)}
                />
              );
            })}
          </View>
        )}
      />

      {selected.size > 0 && (
        <View style={[styles.bottomBar, {
          backgroundColor: colors.homeSurface,
          borderTopColor: colors.homeLine,
          paddingBottom: botPad + spacing.md,
        }]}>
          <>
            <View style={styles.bottomMeta}>
              <Text style={[styles.bottomCount, { color: colors.homeInk }]}>
                {selected.size} selected
              </Text>
              <TouchableOpacity onPress={() => setSelected(new Set())} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear selection">
                <Text style={[styles.metaLink, { color: colors.homeMuted }]}>Clear</Text>
              </TouchableOpacity>
            </View>
            {!targetBoard && <View style={styles.bottomActions}>
              <TouchableOpacity
                onPress={() => addSelected('wanted')}
                activeOpacity={0.85}
                accessibilityRole="button"
                style={[styles.secondaryBtn, { borderColor: colors.homeLine, backgroundColor: colors.homeBackground }]}
              >
                {!narrow && <Feather name="bookmark" size={15} color={colors.homeInk} />}
                <Text numberOfLines={1} style={[styles.secondaryLabel, { color: colors.homeInk }]}>ISO</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => addSelected('for_trade')}
                activeOpacity={0.85}
                accessibilityRole="button"
                style={[styles.secondaryBtn, { borderColor: colors.homeLine, backgroundColor: colors.homeBackground }]}
              >
                {!narrow && <Feather name="repeat" size={15} color={colors.homeInk} />}
                <Text numberOfLines={1} style={[styles.secondaryLabel, { color: colors.homeInk }]}>For Trade</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setBoardSheetOpen(true)}
                activeOpacity={0.85}
                accessibilityRole="button"
                style={[styles.secondaryBtn, { borderColor: colors.homeLine, backgroundColor: colors.homeBackground }]}
              >
                {!narrow && <Feather name="folder-plus" size={15} color={colors.homeInk} />}
                <Text numberOfLines={1} style={[styles.secondaryLabel, { color: colors.homeInk }]}>Board</Text>
              </TouchableOpacity>
            </View>}
            <TouchableOpacity
              onPress={() => (targetBoard ? addSelectedToBoard(targetBoard.id, targetBoard.name, true) : addSelected('owned'))}
              activeOpacity={0.85}
              accessibilityRole="button"
              style={[styles.primaryBtn, { backgroundColor: colors.homeCoral }]}
            >
              <Feather name="plus" size={16} color={colors.homeSurface} />
              <Text numberOfLines={1} style={[styles.primaryLabel, styles.primaryLabelShrink, { color: colors.homeSurface }]}>
                {targetBoard ? `Add to ${targetBoard.name}` : 'Add to Collection'}
              </Text>
            </TouchableOpacity>
          </>
        </View>
      )}

      {targetBoard && selected.size === 0 && (
        <View style={[styles.bottomBar, {
          backgroundColor: colors.homeSurface,
          borderTopColor: colors.homeLine,
          paddingBottom: botPad + spacing.md,
        }]}>
          <Text style={[styles.boardHint, { color: colors.homeMuted }]}>
            Tap pins to add them to {targetBoard.name}. They'll be marked owned.
          </Text>
        </View>
      )}

      {addMode && !targetBoard && selected.size === 0 && (
        <View style={[styles.bottomBar, {
          backgroundColor: colors.homeSurface,
          borderTopColor: colors.homeLine,
          paddingBottom: botPad + spacing.md,
        }]}>
          <TouchableOpacity
            onPress={finish}
            activeOpacity={0.85}
            accessibilityRole="button"
            style={[styles.primaryBtn, { backgroundColor: colors.homeCoral }]}
          >
            <Text style={[styles.primaryLabel, { color: colors.homeSurface }]}>
              {addedCount > 0 ? `Done · ${addedCount} added` : 'Done'}
            </Text>
          </TouchableOpacity>
        </View>
      )}

      <Modal visible={photoPrompt !== null} transparent animationType="fade" onRequestClose={() => { setPhotoPrompt(null); leave(); }}>
        <View style={styles.promptBackdrop}>
          <View accessibilityViewIsModal style={[styles.promptCard, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            <Feather name="camera" size={26} color={colors.homeCoralDeep} />
            <Text accessibilityRole="header" style={[styles.promptTitle, { color: colors.homeInk }]}>Help with photos?</Text>
            <Text style={[styles.promptBody, { color: colors.homeMuted }]}>
              {photoPrompt?.length === 1
                ? 'One of the pins you just added doesn\u2019t have a photo yet. Snap it to help other collectors.'
                : `${photoPrompt?.length ?? 0} of the pins you just added don\u2019t have a photo yet. Snap them to help other collectors.`}
            </Text>
            <TouchableOpacity
              onPress={() => {
                const pins = photoPrompt ?? [];
                setPhotoPrompt(null);
                router.replace({ pathname: '/contribute/photos', params: { pins: pins.join(',') } });
              }}
              accessibilityRole="button"
              activeOpacity={0.85}
              style={[styles.primaryBtn, { alignSelf: 'stretch', backgroundColor: colors.homeCoral }]}
            >
              <Text style={[styles.primaryLabel, { color: colors.homeSurface }]}>
                {photoPrompt?.length === 1 ? 'Photograph it' : 'Photograph them'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { setPhotoPrompt(null); leave(); }}
              accessibilityRole="button"
              style={styles.promptLater}
            >
              <Text style={[styles.metaLink, { color: colors.homeCoralDeep }]}>Later</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <BoardSheet
        visible={boardSheetOpen}
        count={selected.size}
        boards={customBoards.map(b => ({ id: b.id, name: b.name, count: b.pinIds.length }))}
        onPickBoard={addSelectedToBoard}
        onCreateBoard={addSelectedToNewBoard}
        onClose={() => setBoardSheetOpen(false)}
      />

      <CatalogueSearchScreen
        visible={searchOpen}
        initialQuery={query}
        onQueryChange={setQuery}
        resultsQuery={debouncedQuery}
        rows={rows}
        total={total}
        loading={loading}
        loadSets={loadSetsForSearch}
        onCancel={closeSearch}
        onSeeAll={closeSearch}
        onPickSet={name => {
          setSetFilter(name);
          closeSearch('');
        }}
        onPickCharacter={closeSearch}
        onOpenPin={id => {
          setSearchOpen(false);
          openPin(id);
        }}
      />
      <CatalogueFiltersSheet
        key={filtersSession}
        visible={filtersOpen}
        applied={applied}
        query={debouncedQuery}
        appliedTotal={total ?? null}
        loadFacets={loadFacets}
        countPins={countPins}
        loadSetNames={loadSetNames}
        hiddenCount={hiddenCount}
        onApply={applyFilters}
        onClose={() => setFiltersOpen(false)}
      />
    </View>
  );
}


function BoardSheet({ visible, count, boards, onPickBoard, onCreateBoard, onClose }: {
  visible: boolean;
  count: number;
  boards: Array<{ id: string; name: string; count: number }>;
  onPickBoard(boardId: string, name: string): void;
  onCreateBoard(name: string): void;
  onClose(): void;
}) {
  const colors = useColors();
  const [newName, setNewName] = useState('');

  const close = () => { setNewName(''); onClose(); };
  const create = () => {
    const name = newName.trim();
    if (!name) return;
    setNewName('');
    onCreateBoard(name);
  };

  return (
    <Sheet visible={visible} onClose={close} title={`Add ${count} ${count === 1 ? 'pin' : 'pins'} to a board`} scroll={false}>
      <View style={styles.sheetBody}>
        <Text style={[styles.sheetHint, { color: colors.homeMuted }]}>
          Boards hold pins you have, so these will be marked Owned too.
        </Text>
        <View style={styles.newBoardRow}>
          <TextInput
            value={newName}
            onChangeText={setNewName}
            placeholder="New board name"
            autoCapitalize="words"
            placeholderTextColor={colors.homeMuted}
            returnKeyType="done"
            onSubmitEditing={create}
            style={[styles.sheetSearch, styles.newBoardInput, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeAqua }]}
          />
          <TouchableOpacity
            onPress={create}
            disabled={!newName.trim()}
            activeOpacity={0.85}
            accessibilityRole="button"
            accessibilityState={{ disabled: !newName.trim() }}
            style={[styles.newBoardBtn, { backgroundColor: newName.trim() ? colors.homeCoral : colors.homeAqua }]}
          >
            <Text style={[styles.newBoardBtnLabel, { color: newName.trim() ? colors.homeSurface : colors.homeMuted }]}>Create</Text>
          </TouchableOpacity>
        </View>
        <FlatList
          data={boards}
          keyExtractor={b => b.id}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <Text style={[styles.sheetHint, { color: colors.homeMuted, paddingVertical: spacing.md }]}>
              No boards yet — name one above to create it.
            </Text>
          }
          renderItem={({ item }) => (
            <TouchableOpacity
              onPress={() => onPickBoard(item.id, item.name)}
              accessibilityRole="button"
              accessibilityLabel={`${item.name}, ${item.count} ${item.count === 1 ? 'pin' : 'pins'}`}
              style={[styles.sheetRow, { borderBottomColor: colors.homeLine }]}
            >
              <Feather name="folder" size={16} color={colors.homeMuted} />
              <Text style={[styles.sheetRowLabel, { color: colors.homeInk }]} numberOfLines={1}>{item.name}</Text>
              <Text style={[styles.sectionMeta, { color: colors.homeMuted }]}>{item.count}</Text>
            </TouchableOpacity>
          )}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  searchBox: {
    flexDirection: 'row', alignItems: 'center', height: 44, borderWidth: 1,
    borderRadius: radius.lg, paddingHorizontal: spacing.md, gap: spacing.sm,
  },
  scanButton: { alignSelf: 'stretch', justifyContent: 'center', paddingLeft: spacing.sm, borderLeftWidth: StyleSheet.hairlineWidth },
  searchBoxTap: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, alignSelf: 'stretch' },
  searchBoxText: { flex: 1, fontSize: 15, fontFamily: 'Inter_400Regular' },
  root: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md },
  loadingText: { fontSize: 13, fontFamily: 'Inter_500Medium' },
  header: { padding: spacing.lg, gap: spacing.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 7, maxWidth: 220 },
  // A removable filter: up to the full row, so a long set name keeps its start (#986).
  activeChip: { gap: 6, maxWidth: '100%' },
  chipLabel: { fontSize: 13, fontFamily: 'Inter_500Medium', flexShrink: 1 },
  metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  metaText: { fontSize: 12, fontFamily: 'Inter_500Medium' },
  metaLink: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  error: { fontSize: 13, fontFamily: 'Inter_400Regular' },
  empty: { paddingHorizontal: spacing.lg, gap: spacing.md },
  footer: { paddingVertical: spacing.lg, alignItems: 'center' },
  addPinLink: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 12 },
  addPinLinkLabel: { flex: 1, fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.sm, gap: spacing.md },
  sectionTitleHit: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 44 },
  sectionTitle: { fontSize: 15, fontFamily: 'Inter_700Bold' },
  sectionMeta: { fontSize: 12, fontFamily: 'Inter_500Medium', marginTop: 2 },
  selectAll: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  gridRow: { flexDirection: 'row', gap: PIN_GRID_GUTTER, paddingHorizontal: spacing.lg, marginBottom: spacing.lg },
  photoTag: { position: 'absolute', left: 6, top: 6, width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  photoKey: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  promptBackdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: 'rgba(0,0,0,0.45)' },
  promptCard: { width: '100%', maxWidth: 360, borderRadius: 24, borderWidth: 1, padding: 22, alignItems: 'center', gap: 8 },
  promptTitle: { fontSize: 19, fontFamily: 'Inter_700Bold', textAlign: 'center' },
  promptBody: { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', textAlign: 'center', marginBottom: 8 },
  promptLater: { alignSelf: 'stretch', minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  bottomBar: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopWidth: 1, paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.md },
  bottomMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  bottomCount: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  bottomActions: { flexDirection: 'row', gap: spacing.sm },
  removeChips: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.sm, marginTop: spacing.xs },
  addHint: { fontSize: 13, lineHeight: 18, fontFamily: 'Inter_500Medium', marginBottom: spacing.sm },
  secondaryBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, borderWidth: 1, borderRadius: radius.pill, paddingVertical: 13, paddingHorizontal: spacing.sm },
  secondaryLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  primaryBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: radius.pill, paddingVertical: 13 },
  primaryLabel: { fontSize: 14, fontFamily: 'Inter_700Bold' },
  primaryLabelShrink: { flexShrink: 1 },
  boardHint: { fontSize: 14, fontFamily: 'Inter_500Medium', textAlign: 'center' },
  sheetBody: { flexShrink: 1, gap: spacing.md },
  sheetSearch: { borderWidth: 1, borderRadius: radius.md, paddingHorizontal: spacing.md, height: 40, fontSize: 15, fontFamily: 'Inter_400Regular' },
  sheetRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingVertical: 13, borderBottomWidth: StyleSheet.hairlineWidth },
  sheetHint: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  newBoardRow: { flexDirection: 'row', gap: spacing.sm },
  newBoardInput: { flex: 1 },
  newBoardBtn: { borderRadius: radius.md, paddingHorizontal: spacing.lg, alignItems: 'center', justifyContent: 'center' },
  newBoardBtnLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  sheetRowLabel: { flex: 1, fontSize: 15, fontFamily: 'Inter_400Regular' },
});
