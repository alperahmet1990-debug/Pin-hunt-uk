/**
 * Browse Catalogue → Filters (#986): every filter on one full-height sheet,
 * the way shopping apps do it (Airbnb, ASOS, Vinted). Edition as chips, Year
 * as a row of chips (newest first), Set as a row that opens a searchable set
 * list, and "Hide pins I have". Each choice shows how many pins it has with
 * the other draft choices, and choices with none are left out (years, sets)
 * or greyed (editions), from the server's facets (catalogue_browse_facets,
 * migration 109). Without them the fixed lists show, without counts.
 *
 * Choices are a draft: "Show N pins" applies them and closes; closing any
 * other way drops them. "Clear all" empties the draft.
 *
 * "Show N pins" is live for the draft. Its count comes, in order, from:
 *  1. the facets already loaded for the draft (no extra request): the
 *     chosen edition's, year's or set's count is the count for all filters
 *     together, because each facet list applies every filter but its own;
 *  2. the list's own total, when the draft's set, year and edition are the
 *     ones already applied (also no request);
 *  3. a count query (the same one as the list's total) for the rest: no
 *     set, year or edition chosen, or facets unavailable.
 * Maker (Loungefly, BoxLunch, …) and a Pin & Pop / PinHunt id search aren't
 * known to the facets (109), so while either is on the choices show without
 * counts and "Show N pins" comes from the count query.
 * "Hide pins I have" is judged on the device (the collection is local), so
 * those pins are taken off that number here, as the list does.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, ScrollView, StyleSheet, Switch, Text, TouchableOpacity, View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { CATALOGUE_MAKERS, idSearch, type CatalogueBrowseFacets } from '@workspace/pin-repository';
import { useColors } from '@/hooks/useColors';
import { useFormatMarket } from '@/hooks/useFormatMarket';
import { Sheet } from '@/components/ui/Sheet';
import { FilterOptionList, FilterSearchInput } from '@/components/ui/FilterSheet';
import { radius, spacing } from '@/constants/theme';
import { EDITION_OPTIONS } from '@/utils/editionLabel';
import { countFromFacets, facetOptions, type FilterItem } from '@/utils/catalogueFacetOptions';
import { filterByLabel } from '@/utils/filterSearch';
import { localeFor } from '@/utils/format';
import type { BrowseFilters } from '@/utils/catalogueBrowsePager';

export interface CatalogueFilterChoice {
  setName: string | null;
  year: number | null;
  /** An edition option key (utils/editionLabel). */
  edition: string | null;
  /** A CATALOGUE_MAKERS key (Loungefly, BoxLunch, …). */
  maker: string | null;
  hideHave: boolean;
}

export const NO_FILTER_CHOICE: CatalogueFilterChoice = { setName: null, year: null, edition: null, maker: null, hideHave: false };

const FIRST_YEAR = 1960;
/** Without facets: every year since 1960, newest first. */
export const FALLBACK_YEARS = Array.from(
  { length: new Date().getFullYear() + 1 - FIRST_YEAR },
  (_, i) => new Date().getFullYear() - i,
);

const sameServerFilters = (a: CatalogueFilterChoice, b: CatalogueFilterChoice) =>
  a.setName === b.setName && a.year === b.year && a.edition === b.edition && a.maker === b.maker;

/** Wait after the last draft change before reloading the facets or the count. */
const FACET_SETTLE_MS = 250;

export function CatalogueFiltersSheet({
  visible, applied, query, appliedTotal, loadFacets, countPins, loadSetNames, hiddenCount, onApply, onClose,
}: {
  visible: boolean;
  /** The filters on the list now: the draft starts from these. */
  applied: CatalogueFilterChoice;
  /** The search typed on the list (kept as it is; not a filter here). */
  query: string;
  /** The list's total for `applied` (before hiding pins I have), if known. */
  appliedTotal: number | null;
  loadFacets?: (f: BrowseFilters) => Promise<CatalogueBrowseFacets | null>;
  countPins?: (f: BrowseFilters) => Promise<number>;
  /** Every set name, for the set list when there are no facets. */
  loadSetNames?: () => Promise<string[]>;
  /** How many pins I have match these filters (taken off when hiding them). */
  hiddenCount(f: CatalogueFilterChoice): number;
  onApply(choice: CatalogueFilterChoice): void;
  onClose(): void;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const locale = localeFor(useFormatMarket());
  const [draft, setDraft] = useState<CatalogueFilterChoice>(applied);
  const [page, setPage] = useState<'filters' | 'set'>('filters');
  const [setQuery, setSetQuery] = useState('');

  const serverFilters: BrowseFilters = useMemo(
    () => ({ query, setName: draft.setName, year: draft.year, edition: draft.edition, ...(draft.maker ? { maker: draft.maker } : {}) }),
    [query, draft.setName, draft.year, draft.edition, draft.maker],
  );
  const key = JSON.stringify(serverFilters);
  // The facets can't apply a maker or an id search: go without them (fixed
  // lists, count query) rather than show counts that ignore it.
  const facetsUsable = !draft.maker && !idSearch(query);

  // Facets for the draft. The last ones loaded stay on screen while the next
  // load, so the choices don't flash away on every tap.
  // `facets: null`: the server can't answer (109 missing): fixed lists.
  const [facetState, setFacetState] = useState<{ key: string; facets: CatalogueBrowseFacets | null } | null>(
    loadFacets ? null : { key: '', facets: null },
  );
  useEffect(() => {
    if (!visible || !facetsUsable || !loadFacets || facetState?.key === key || facetState?.facets === null) return;
    let cancelled = false;
    // Quick taps on the draft settle before asking the server (the first load
    // goes at once). The count query below settles the same way.
    const timer = setTimeout(() => {
      loadFacets(serverFilters)
        .then(facets => { if (!cancelled) setFacetState({ key, facets }); })
        .catch(() => { if (!cancelled) setFacetState({ key, facets: null }); });
    }, facetState ? FACET_SETTLE_MS : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [visible, facetsUsable, loadFacets, key, serverFilters, facetState]);
  const facets = facetsUsable ? facetState?.facets : null;
  const facetsCurrent = !facetsUsable || (facetState !== null && (facetState.key === key || facets === null));

  // Without facets, every set name loads when the set list first opens.
  const [setNames, setSetNames] = useState<string[] | null>(null);
  useEffect(() => {
    if (page !== 'set' || facets !== null || setNames) return;
    let cancelled = false;
    Promise.resolve(loadSetNames ? loadSetNames() : [])
      .then(names => { if (!cancelled) setSetNames([...names].sort((a, b) => a.localeCompare(b))); })
      .catch(() => { if (!cancelled) setSetNames([]); });
    return () => { cancelled = true; };
  }, [page, facets, setNames, loadSetNames]);

  // The count before hiding pins I have.
  const fromFacets = facetsCurrent && facets ? countFromFacets(facets, serverFilters) : null;
  const fromList = sameServerFilters(draft, applied) && appliedTotal !== null ? appliedTotal : null;
  const needsQuery = facetsCurrent && fromFacets === null && fromList === null && !!countPins;
  const [countState, setCountState] = useState<{ key: string; n: number | null } | null>(null);
  useEffect(() => {
    if (!visible || !needsQuery || countState?.key === key) return;
    let cancelled = false;
    // Settles like the facets: without facets (109 missing) every tap would count.
    const timer = setTimeout(() => {
      countPins!(serverFilters)
        .then(n => { if (!cancelled) setCountState({ key, n }); })
        .catch(() => { if (!cancelled) setCountState({ key, n: null }); });
    }, countState ? FACET_SETTLE_MS : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [visible, needsQuery, countPins, key, serverFilters, countState]);
  const baseCount = fromFacets ?? fromList ?? (countState?.key === key ? countState.n : undefined);
  const counting = baseCount === undefined && (needsQuery || !facetsCurrent);
  const count = baseCount === undefined || baseCount === null
    ? null
    : Math.max(0, baseCount - (draft.hideHave ? hiddenCount(draft) : 0));
  // Keep the last number while the next one loads, so the button doesn't jump.
  const [lastCount, setLastCount] = useState<number | null>(null);
  useEffect(() => { if (count !== null) setLastCount(count); }, [count]);
  const shownCount = count ?? (counting ? lastCount : null);

  const options = useMemo(() => {
    if (!facets) {
      return {
        set: (setNames ?? []).map(v => ({ value: v, label: v })) as FilterItem[],
        year: FALLBACK_YEARS.map(v => ({ value: String(v), label: String(v) })) as FilterItem[],
        edition: EDITION_OPTIONS.map(o => ({ value: o.key, label: o.label })) as FilterItem[],
      };
    }
    const picked = { setName: draft.setName, year: draft.year, edition: draft.edition };
    const fromServer = facetOptions(facets, picked);
    // Every edition stays on screen (there are five); ones with no pins are greyed.
    const counts = new Map(fromServer.edition.map(o => [o.value, o.count ?? 0]));
    const edition = EDITION_OPTIONS.map(o => ({ value: o.key, label: o.label, count: counts.get(o.key) ?? 0 }));
    return { ...fromServer, edition };
  }, [facets, setNames, draft.setName, draft.year, draft.edition]);

  const setCount = draft.setName && facets ? options.set.find(o => o.value === draft.setName)?.count : undefined;
  const anyDraft = !!(draft.setName || draft.year || draft.edition || draft.maker || draft.hideHave);
  const pins = (n: number) => `${n.toLocaleString(locale)} ${n === 1 ? 'pin' : 'pins'}`;

  const filtersLoading = facetsUsable && facetState === null;

  const chip = (item: FilterItem, active: boolean, onPress: () => void) => {
    const disabled = !active && item.count === 0;
    return (
      <TouchableOpacity
        key={item.value}
        onPress={onPress}
        disabled={disabled}
        activeOpacity={0.8}
        hitSlop={{ top: 6, bottom: 6 }}
        accessibilityRole="button"
        accessibilityState={{ selected: active, disabled }}
        accessibilityLabel={item.count !== undefined ? `${item.label}, ${pins(item.count)}` : item.label}
        style={[styles.chip, {
          backgroundColor: active ? colors.homeInk : colors.homeSurface,
          borderColor: active ? colors.homeInk : colors.homeLine,
          opacity: disabled ? 0.45 : 1,
        }]}
      >
        <Text numberOfLines={1} style={[styles.chipLabel, { color: active ? colors.homeSurface : colors.homeInk }]}>{item.label}</Text>
        {item.count !== undefined && (
          <Text style={[styles.chipCount, { color: active ? colors.homeSurface : colors.homeMuted }]}>
            {item.count.toLocaleString(locale)}
          </Text>
        )}
      </TouchableOpacity>
    );
  };

  const header = page === 'filters' ? (
    <View style={styles.headerRow}>
      <Text accessibilityRole="header" numberOfLines={1} style={[styles.title, { color: colors.homeInk }]}>Filters</Text>
      <TouchableOpacity
        onPress={() => setDraft(NO_FILTER_CHOICE)}
        disabled={!anyDraft}
        accessibilityRole="button"
        accessibilityState={{ disabled: !anyDraft }}
        style={styles.clearAll}
      >
        <Text style={[styles.clearAllLabel, { color: anyDraft ? colors.homeCoralDeep : colors.homeMuted }]}>Clear all</Text>
      </TouchableOpacity>
    </View>
  ) : (
    <View style={styles.headerRow}>
      <TouchableOpacity
        onPress={() => { setSetQuery(''); setPage('filters'); }}
        accessibilityRole="button"
        accessibilityLabel="Back to filters"
        style={styles.back}
      >
        <Feather name="chevron-left" size={22} color={colors.homeInk} />
      </TouchableOpacity>
      <View style={styles.searchWrap}>
        <FilterSearchInput title="Set" value={setQuery} onChangeText={setSetQuery} />
      </View>
    </View>
  );

  const footer = page === 'filters' ? (
    <TouchableOpacity
      onPress={() => onApply(draft)}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel={shownCount !== null ? `Show ${pins(shownCount)}` : 'Show pins'}
      testID="filters-apply"
      style={[styles.applyBtn, { backgroundColor: colors.homeCoral }]}
    >
      {counting && <ActivityIndicator size="small" color={colors.homeSurface} accessibilityLabel="Counting pins" />}
      <Text numberOfLines={1} style={[styles.applyLabel, { color: colors.homeSurface }]}>
        {shownCount !== null ? `Show ${pins(shownCount)}` : 'Show pins'}
      </Text>
    </TouchableOpacity>
  ) : undefined;

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={page === 'filters' ? 'Filters' : 'Set'}
      fullHeight
      scroll={page === 'filters'}
      headerField={header}
      footer={footer}
    >
      {page === 'set' ? (
        <View style={styles.setList}>
          <FilterOptionList
            title="Set"
            items={filterByLabel(options.set, setQuery)}
            query={setQuery}
            value={draft.setName}
            loading={filtersLoading || (facets === null && setNames === null)}
            onSelect={v => { setDraft(d => ({ ...d, setName: v })); setSetQuery(''); setPage('filters'); }}
            padBottom={Math.max(insets.bottom, spacing.lg)}
          />
        </View>
      ) : filtersLoading ? (
        <ActivityIndicator accessibilityLabel="Loading filters" color={colors.homeCoral} style={styles.loading} />
      ) : (
        <View style={styles.body}>
          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>Maker</Text>
            <View style={styles.chipWrap} testID="filters-makers">
              {CATALOGUE_MAKERS.map(m => chip({ value: m.key, label: m.label }, draft.maker === m.key,
                () => setDraft(d => ({ ...d, maker: d.maker === m.key ? null : m.key }))))}
            </View>
          </View>

          <View style={[styles.section, styles.sectionLine, { borderTopColor: colors.homeLine }]}>
            <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>Edition</Text>
            <View style={styles.chipWrap} testID="filters-editions">
              {options.edition.map(o => chip(o, draft.edition === o.value,
                () => setDraft(d => ({ ...d, edition: d.edition === o.value ? null : o.value }))))}
            </View>
          </View>

          <View style={[styles.section, styles.sectionLine, { borderTopColor: colors.homeLine }]}>
            <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>Year</Text>
            {options.year.length === 0 ? (
              <Text style={[styles.hint, { color: colors.homeMuted }]}>No years with these filters.</Text>
            ) : (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.yearRow}
                style={styles.yearScroll}
                testID="filters-years"
              >
                {options.year.map(o => chip(o, String(draft.year) === o.value,
                  () => setDraft(d => ({ ...d, year: d.year === Number(o.value) ? null : Number(o.value) }))))}
              </ScrollView>
            )}
          </View>

          <View style={[styles.section, styles.sectionLine, { borderTopColor: colors.homeLine }]}>
            <TouchableOpacity
              onPress={() => setPage('set')}
              activeOpacity={0.7}
              accessibilityRole="button"
              accessibilityLabel={`Set, ${draft.setName ?? 'any set'}`}
              accessibilityHint="Opens a list of sets to search"
              style={styles.row}
            >
              <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>Set</Text>
              <View style={styles.rowValue}>
                <Text numberOfLines={1} style={[styles.rowValueLabel, { color: draft.setName ? colors.homeInk : colors.homeMuted }]}>
                  {draft.setName ?? 'Any set'}
                </Text>
                {setCount !== undefined && (
                  <Text style={[styles.chipCount, { color: colors.homeMuted }]}>{setCount.toLocaleString(locale)}</Text>
                )}
              </View>
              <Feather name="chevron-right" size={18} color={colors.homeMuted} />
            </TouchableOpacity>
          </View>

          <View style={[styles.section, styles.sectionLine, { borderTopColor: colors.homeLine }]}>
            <View style={styles.row}>
              {/* The words toggle it too (a bigger target); screen readers use the switch. */}
              <TouchableOpacity
                onPress={() => setDraft(d => ({ ...d, hideHave: !d.hideHave }))}
                activeOpacity={0.7}
                accessible={false}
                style={styles.rowText}
              >
                <Text style={[styles.sectionTitle, { color: colors.homeInk }]}>Hide pins I have</Text>
                <Text style={[styles.hint, { color: colors.homeMuted }]}>Pins you own or have for trade</Text>
              </TouchableOpacity>
              <Switch
                value={draft.hideHave}
                onValueChange={v => setDraft(d => ({ ...d, hideHave: v }))}
                accessibilityLabel="Hide pins I have"
                // Muted off track and a white thumb, so "off" stays visible on the
                // dark sheet as well as the light one (homeLine/homeSurface vanish in dark).
                trackColor={{ true: colors.homeCoral, false: colors.homeMuted }}
                thumbColor="#FFFFFF"
                // react-native-web colours the "on" thumb separately (default teal-green).
                {...({ activeThumbColor: '#FFFFFF' } as object)}
              />
            </View>
          </View>
        </View>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  title: { flex: 1, fontSize: 17, fontFamily: 'Inter_700Bold' },
  clearAll: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.xs },
  clearAllLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  back: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center', marginLeft: -spacing.sm },
  searchWrap: { flex: 1 },
  setList: { flex: 1 },
  loading: { paddingVertical: spacing.xl },
  body: { paddingBottom: spacing.lg },
  section: { paddingVertical: spacing.lg, gap: spacing.md },
  sectionLine: { borderTopWidth: StyleSheet.hairlineWidth },
  sectionTitle: { fontSize: 15, fontFamily: 'Inter_700Bold' },
  hint: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  // Full-bleed, so the row scrolls past the sheet's side padding.
  yearScroll: { marginHorizontal: -spacing.lg },
  yearRow: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.lg },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 14, minHeight: 38, maxWidth: '100%' },
  chipLabel: { fontSize: 14, fontFamily: 'Inter_500Medium', flexShrink: 1 },
  chipCount: { fontSize: 13, fontFamily: 'Inter_400Regular', fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, minHeight: 44 },
  rowText: { flex: 1, gap: 2 },
  rowValue: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6 },
  rowValueLabel: { flexShrink: 1, fontSize: 14, fontFamily: 'Inter_500Medium', textAlign: 'right' },
  applyBtn: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.sm, borderRadius: radius.pill, paddingHorizontal: spacing.lg },
  applyLabel: { flexShrink: 1, fontSize: 15, fontFamily: 'Inter_700Bold' },
});
