/**
 * Find pin (#1055): replaces the batch screen's old change-match flow.
 *
 * Opens on the suggested pin's whole set ("Same set"), two to a row with
 * year and LE on each, and the pin that fits the seller's listing outlined.
 * "Search results" starts from the listing's title (or the suggested pin's),
 * and takes anything the old search did: words, a PHUK id, a pasted Pin & Pop
 * link. Look-alikes by picture load on request (one picture search ≈ $0.0001).
 * Tapping a pin uses it and closes the sheet; the caller decides when it's sent.
 *
 * Below: create a new pin (not in the catalogue), Fix crop, Skip photo, Flag.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';
import { Sheet } from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import {
  fitsListing, openLink, pickPicture, useApi,
  type Candidate, type ItemDetail, type ListItem, type PickList, type Picks, type PinAndPopRef, type SearchResults,
} from '@/components/admin/bulkMatcher';
import { isSafeListingUrl } from '@/utils/safeListingUrl';

export interface FindPinTarget { item: ListItem; detail?: ItemDetail; current?: Candidate }

/** The sets to offer, the suggested pin's first: then the other suggestions' and the listing's. */
export function findPinSets(target: FindPinTarget): string[] {
  const out: string[] = [];
  const add = (s?: string | null) => {
    const name = (s ?? '').trim();
    if (name && !out.some((x) => x.toLowerCase() === name.toLowerCase())) out.push(name);
  };
  add(target.current?.collection);
  for (const c of target.detail?.item.candidates ?? []) add(c.collection);
  for (const c of target.detail?.listing?.candidates ?? []) add(c.collection);
  return out.slice(0, 6);
}

/** Where the search starts: the seller listing's title, else the suggested pin's. */
export function findPinQuery(target: FindPinTarget): string {
  return (target.detail?.listing?.title ?? target.current?.title ?? '').trim();
}

type Tab = 'set' | 'search';

export function BulkFindPinSheet({ target, onClose, onPick, onCreate, onCrop, onSkip, onFlag }: {
  target: FindPinTarget | null;
  onClose: () => void;
  /** The chosen pin, its picture resolved (catalogue photo or the admin-only Pin & Pop reference). */
  onPick: (c: Candidate) => void;
  onCreate: () => void;
  onCrop: () => void;
  onSkip: () => void;
  onFlag: () => void;
}) {
  const colors = useColors();
  const api = useApi();
  const [tab, setTab] = useState<Tab>('set');
  const [sets, setSets] = useState<string[]>([]);
  const [set, setSet] = useState<string | null>(null);
  const [browse, setBrowse] = useState<PickList | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResults | null>(null);
  const [lookalikes, setLookalikes] = useState<Picks | null>(null);
  const [loading, setLoading] = useState<'set' | 'search' | 'picks' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const itemId = target?.item.id ?? null;

  const loadSet = useCallback(async (name: string, offset = 0) => {
    setLoading('set');
    setError(null);
    try {
      const page = await api<PickList>(`/admin/bulk-images/search?set=${encodeURIComponent(name)}&q=&offset=${offset}`);
      setBrowse((prev) => (offset > 0 && prev
        ? { ...page, results: [...prev.results, ...page.results], pinAndPop: { ...prev.pinAndPop, ...page.pinAndPop } }
        : page));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the set.');
    } finally {
      setLoading(null);
    }
  }, [api]);

  const search = useCallback(async (q: string) => {
    if (q.trim().length < 2) { setResults(null); return; }
    setLoading('search');
    setError(null);
    try {
      setResults(await api<SearchResults>(`/admin/bulk-images/search?q=${encodeURIComponent(q.trim())}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Search failed.');
    } finally {
      setLoading(null);
    }
  }, [api]);

  // Each time it opens for a photo: the suggested pin's set, and the listing's title searched.
  useEffect(() => {
    if (!target) return;
    const names = findPinSets(target);
    const q = findPinQuery(target);
    setSets(names);
    setSet(names[0] ?? null);
    setBrowse(null);
    setResults(null);
    setLookalikes(null);
    setError(null);
    setQuery(q);
    setTab(names.length ? 'set' : 'search');
    if (names[0]) void loadSet(names[0]);
    void search(q);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);

  const loadLookalikes = async () => {
    if (!itemId) return;
    setLoading('picks');
    setError(null);
    try {
      setLookalikes(await api<Picks>(`/admin/bulk-images/items/${encodeURIComponent(itemId)}/picks`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load look-alikes.');
    } finally {
      setLoading(null);
    }
  };

  const listing = target?.detail?.listing ?? null;
  const pick = (c: Candidate, refs: Record<string, PinAndPopRef>) => onPick({ ...c, imageUrl: pickPicture(c, refs) });

  const grid = (pins: Candidate[], refs: Record<string, PinAndPopRef>) => (
    <View style={styles.grid}>
      {pins.map((c) => {
        const uri = pickPicture(c, refs);
        const fits = fitsListing(c, listing);
        const now = c.pinhuntId === target?.current?.pinhuntId;
        const facts = [c.releaseYear, c.limitedEditionSize ? `LE ${c.limitedEditionSize}` : c.edition].filter(Boolean).join(' · ');
        return (
          <Pressable
            key={c.pinhuntId}
            onPress={() => pick(c, refs)}
            accessibilityRole="button"
            accessibilityLabel={`Use ${c.title}${facts ? `, ${facts}` : ''}${fits ? ', fits the listing' : ''}`}
            style={[styles.tile, {
              borderColor: fits ? colors.owned : now ? colors.homeCoral : colors.homeLine,
              borderWidth: fits || now ? 2 : 1,
              backgroundColor: colors.homeSurface,
            }]}
          >
            <View style={[styles.tileImg, { backgroundColor: colors.homeSurface }]}>
              {uri ? <Image source={{ uri }} style={styles.img} resizeMode="contain" /> : (
                <View style={styles.center}><Feather name="image" size={18} color={colors.homeMuted} /></View>
              )}
            </View>
            <Text style={[styles.tileTitle, { color: colors.homeInk }]} numberOfLines={2}>{c.title}</Text>
            {facts ? <Text style={[styles.meta, { color: colors.homeMuted }]} numberOfLines={1}>{facts}</Text> : null}
            {fits ? <Text style={[styles.meta, { color: colors.owned, fontFamily: 'Inter_600SemiBold' }]}>Fits the listing</Text> : null}
            {now && !fits ? <Text style={[styles.meta, { color: colors.homeCoralDeep }]}>Suggested now</Text> : null}
          </Pressable>
        );
      })}
    </View>
  );

  const setCount = browse ? (browse.total ?? browse.results.length) : 0;
  const searchCount = results?.results.length ?? 0;
  const options = useMemo(() => [
    { value: 'set' as const, label: `Same set (${setCount})`, tone: 'coral' as const },
    { value: 'search' as const, label: `Search results (${searchCount})`, tone: 'coral' as const },
  ], [setCount, searchCount]);

  return (
    <Sheet visible={!!target} onClose={onClose} title="Find the right pin" fullHeight>
      {target ? (
        <View style={{ gap: spacing.md, paddingBottom: spacing.xl }}>
          <View style={styles.head}>
            <View style={[styles.seller, { backgroundColor: colors.homeTeal }]}>
              {target.item.originalUrl ? <Image source={{ uri: target.item.originalUrl }} style={styles.img} resizeMode="contain" /> : null}
            </View>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={[styles.meta, { color: colors.homeMuted }]}>{listing ? "Seller's listing" : 'Photo'}</Text>
              <Text style={[styles.headTitle, { color: colors.homeInk }]} numberOfLines={3}>
                {listing?.title ?? target.item.original_filename ?? target.item.id}
              </Text>
              {listing?.url && isSafeListingUrl(listing.url) ? (
                <Pressable onPress={() => openLink(listing.url!)} accessibilityRole="link" hitSlop={12} style={styles.link}>
                  <Text style={[styles.meta, { color: colors.homeCoralDeep, textDecorationLine: 'underline' }]}>
                    {listing.source === 'seller_upload' ? 'Open the source ↗' : 'Open on eBay ↗'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          <View style={[styles.searchRow, { borderColor: colors.homeLine, backgroundColor: colors.homeBackground }]}>
            <Feather name="search" size={16} color={colors.homeMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={() => { setTab('search'); void search(query); }}
              returnKeyType="search"
              placeholder="Name, set, character, PHUK id or a Pin & Pop link"
              placeholderTextColor={colors.homeMuted}
              accessibilityLabel="Search the catalogue"
              style={[styles.input, { color: colors.homeInk }]}
            />
            <Pressable onPress={() => { setTab('search'); void search(query); }} accessibilityRole="button" accessibilityLabel="Search"
              style={styles.go}>
              <Text style={{ color: colors.homeCoralDeep, fontFamily: 'Inter_600SemiBold', fontSize: 14 }}>Search</Text>
            </Pressable>
          </View>

          <SegmentedControl options={options} value={tab} onChange={setTab} />

          {tab === 'set' ? (
            <View style={{ gap: spacing.sm }}>
              {sets.length > 1 ? (
                <View style={styles.chips}>
                  {sets.map((name) => {
                    const on = name === set;
                    return (
                      <Pressable key={name} onPress={() => { setSet(name); setBrowse(null); void loadSet(name); }}
                        accessibilityRole="button" accessibilityState={{ selected: on }} hitSlop={6}
                        style={[styles.chip, { borderColor: colors.homeCoral, backgroundColor: on ? colors.homeCoral : 'transparent' }]}>
                        <Text style={[styles.meta, { color: on ? colors.homeSurface : colors.homeInk }]} numberOfLines={1}>{name}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : set ? <Text style={[styles.meta, { color: colors.homeInk, fontFamily: 'Inter_600SemiBold' }]}>{set}</Text> : null}
              {!set ? <Text style={[styles.meta, { color: colors.homeMuted }]}>No set to show: search instead.</Text>
                : browse ? (browse.results.length ? (
                  <>
                    {grid(browse.results, browse.pinAndPop)}
                    <Text style={[styles.meta, { color: colors.homeMuted }]}>{browse.results.length} of {browse.total ?? browse.results.length}</Text>
                    {browse.more ? <Button label="Show more" variant="secondary" size="compact" onPress={() => loadSet(set, browse.results.length)} disabled={loading === 'set'} /> : null}
                  </>
                ) : <Text style={[styles.meta, { color: colors.homeMuted }]}>No pins in {set}.</Text>) : null}
            </View>
          ) : (
            <View style={{ gap: spacing.sm }}>
              {results?.pinAndPopLink ? (
                <View style={[styles.notice, { borderColor: colors.homeLine }]}>
                  <Text style={[styles.meta, { color: colors.homeInk, flexShrink: 1 }]}>
                    {results.pinAndPopLink.found
                      ? `Pin & Pop #${results.pinAndPopLink.id} is this catalogue pin. Check it, then tap it.`
                      : `Pin & Pop #${results.pinAndPopLink.id} isn't linked to any catalogue pin yet, so this pin is probably missing from the catalogue. Create it below, or skip the photo for now.`}
                  </Text>
                </View>
              ) : null}
              {results ? (results.results.length ? grid(results.results, results.pinAndPop)
                : results.pinAndPopLink ? null : <Text style={[styles.meta, { color: colors.homeMuted }]}>No pins found. Try fewer words.</Text>)
                : <Text style={[styles.meta, { color: colors.homeMuted }]}>Type at least two letters and search.</Text>}
            </View>
          )}
          {loading && loading !== 'picks' ? <ActivityIndicator color={colors.homeCoral} /> : null}

          {lookalikes ? (
            <View style={{ gap: spacing.sm }}>
              <Text style={[styles.section, { color: colors.homeInk }]}>Looks like your pin</Text>
              {lookalikes.lookalikes.length ? grid(lookalikes.lookalikes, lookalikes.pinAndPop) : (
                <Text style={[styles.meta, { color: colors.homeMuted }]}>
                  {lookalikes.pictureIndex ? 'No look-alikes found for this photo.' : 'Look-alikes appear once the picture index is switched on.'}
                </Text>
              )}
            </View>
          ) : (
            <Button label={loading === 'picks' ? 'Looking…' : 'Look-alikes by picture'} icon="grid" variant="secondary" size="compact"
              onPress={loadLookalikes} disabled={loading === 'picks'} />
          )}
          {error ? <Text style={[styles.meta, { color: colors.destructive }]}>{error}</Text> : null}

          <View style={[styles.divider, { backgroundColor: colors.homeLine }]} />
          <Button label="Not in the catalogue: create a new pin" icon="plus-circle" variant="text" align="start" onPress={onCreate} />
          <View style={styles.actions}>
            <Button label="Fix crop" icon="crop" variant="secondary" size="compact" fullWidth={false} onPress={onCrop} />
            <Button label="Skip photo" icon="skip-forward" variant="secondary" size="compact" fullWidth={false} onPress={onSkip} />
            <Button label="Flag" icon="flag" variant="secondary" size="compact" fullWidth={false} onPress={onFlag}
              disabled={target.item.status === 'flagged'} />
          </View>
        </View>
      ) : null}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' },
  seller: { width: 84, height: 84, borderRadius: radius.md, overflow: 'hidden' },
  headTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold', lineHeight: 19 },
  link: { alignSelf: 'flex-start', paddingVertical: 4 },
  img: { width: '100%', height: '100%' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  meta: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17 },
  section: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, borderWidth: 1, borderRadius: radius.md, paddingLeft: spacing.md, minHeight: 44 },
  input: { flex: 1, minWidth: 0, fontSize: 14, fontFamily: 'Inter_400Regular', paddingVertical: 10 },
  go: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7, maxWidth: '100%' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  tile: { flexBasis: '47%', flexGrow: 1, maxWidth: '50%', borderRadius: radius.md, padding: spacing.sm, gap: 3 },
  tileImg: { width: '100%', aspectRatio: 1, borderRadius: radius.sm, overflow: 'hidden' },
  tileTitle: { fontSize: 13, fontFamily: 'Inter_600SemiBold', lineHeight: 17 },
  notice: { borderWidth: 1, borderRadius: radius.md, padding: 10 },
  divider: { height: StyleSheet.hairlineWidth },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
});
