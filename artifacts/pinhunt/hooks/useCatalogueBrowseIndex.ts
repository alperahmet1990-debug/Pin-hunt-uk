/**
 * useCatalogueBrowseIndex — browsable catalogue pins as lightweight rows,
 * for the Browse Entire Catalogue (multi-select add) screen.
 *
 * The catalogue is ~116k pins (Pin & Pop), so with Supabase the rows are
 * filtered (search, set, year, edition) and paged on the server: the first
 * page comes back in well under a second and `loadMore` fetches the next as
 * the list scrolls (utils/catalogueBrowsePager keeps each set whole).
 * Previously this downloaded the whole catalogue: ~43 s at 116k pins.
 *
 * In mock mode (no Supabase) it filters the context's cached pins on the
 * device, as before.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { computeCatalogueBrowseFacets, matchesMaker, type CatalogueBrowseFacets, type CatalogueBrowsePin } from '@workspace/pin-repository';
import { usePinCatalogue } from '@/context/PinCatalogueContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  START, browseTotal, facetsQuery, nextBrowsePage, splitYear,
  type BrowseCursor, type BrowseFilters,
} from '@/utils/catalogueBrowsePager';

export type { BrowseFilters } from '@/utils/catalogueBrowsePager';

const NO_FILTERS: BrowseFilters = { query: '', setName: null, year: null, edition: null };

// The unfiltered first pages, kept so reopening the screen shows them instantly.
let cachedUnfiltered: { rows: CatalogueBrowsePin[]; cursor: BrowseCursor } | null = null;
// The whole catalogue's count, once known (it loads separately from the rows).
let cachedCatalogueTotal: number | null = null;

/** Forget the cached pages and count, so the next open loads them again. */
// Bumped by each reset: a fetch that started before it must not refill the cache.
let cacheEpoch = 0;

export function resetCatalogueBrowseCache() {
  cacheEpoch++;
  cachedUnfiltered = null;
  cachedCatalogueTotal = null;
}

// Forget the cache when the account signs out or switches (#642), as
// useCatalogueCoverage does, so the next collector never sees the last one's pages.
let cacheUserId: string | null = null;
if (isSupabaseConfigured && typeof supabase?.auth?.onAuthStateChange === 'function') {
  supabase.auth.onAuthStateChange((event, session) => {
    const userId = session?.user?.id ?? null;
    if (event === 'SIGNED_OUT' || (cacheUserId !== null && userId !== null && userId !== cacheUserId)) resetCatalogueBrowseCache();
    cacheUserId = event === 'SIGNED_OUT' ? null : userId ?? cacheUserId;
  });
}

/** Collector-facing error text. A database timeout reads as gibberish to collectors ("canceling statement due to statement timeout"). */
export function browseErrorMessage(e: unknown): string {
  const msg = e instanceof Error ? e.message : '';
  if (/statement timeout|canceling statement|timed? ?out/i.test(msg)) {
    return 'The catalogue took too long to load. Pull down to try again.';
  }
  // Other errors (network, server) are not worded for collectors either (#642).
  if (__DEV__ && msg) console.warn('Catalogue browse failed:', msg);
  return 'Could not load the catalogue. Pull down to try again.';
}

const isUnfiltered = (f: BrowseFilters) => !f.query.trim() && f.setName === null && f.year === null && f.edition === null && !f.maker;

function matchesQuery(pin: CatalogueBrowsePin, tokens: string[]) {
  if (tokens.length === 0) return true;
  const haystack = [
    pin.title, pin.setName, pin.brand, pin.mainCharacter, pin.allCharacters, pin.id,
    pin.releaseYear ? String(pin.releaseYear) : '',
  ].join(' ').toLowerCase();
  return tokens.every(t => haystack.includes(t));
}

const queryTokens = (query: string) => query.trim().toLowerCase().split(/\s+/).filter(Boolean);

/** On-device match for filters already through splitYear (mock mode, and the collector's own pins). */
function rowMatcher(f: BrowseFilters) {
  const tokens = queryTokens(f.query);
  // An edition option matches each of its stored spellings, as on the server.
  const editions = new Set(facetsQuery(f).editions ?? []);
  return (r: CatalogueBrowsePin & { origin?: string }) =>
    (!f.setName || r.setName === f.setName)
    && (!f.year || r.releaseYear === f.year)
    && (!f.edition || (r.edition !== undefined && editions.has(r.edition)))
    && matchesMaker(f.maker, r)
    && matchesQuery(r, tokens);
}

type CataloguePins = ReturnType<typeof usePinCatalogue>['pins'];

/** Mock mode (no Supabase): the context's pins as browse rows (with origin, for the Maker filter). */
function mockRows(pins: CataloguePins): Array<CatalogueBrowsePin & { origin?: string }> {
  return pins.map(p => ({
    id: p.id,
    title: p.title,
    setName: p.collection || 'Uncategorised',
    brand: p.brand,
    releaseYear: p.releaseYear,
    edition: p.edition,
    imageUrl: p.imageUrl,
    mainCharacter: p.mainCharacter,
    allCharacters: p.allCharacters ?? p.characters.join(';'),
    origin: p.origin,
  }));
}

export function useCatalogueBrowseIndex(filters: BrowseFilters = NO_FILTERS) {
  const { repository, pins } = usePinCatalogue();
  const unfiltered = isUnfiltered(filters);
  // compiler-safe: only seeds state on mount (and the first effect run), before anything is cached.
  const startFromCache = Boolean(repository) && unfiltered && cachedUnfiltered !== null;
  const [rows, setRows] = useState<CatalogueBrowsePin[]>(startFromCache ? cachedUnfiltered!.rows : []);
  const [total, setTotal] = useState<number | null>(startFromCache ? cachedCatalogueTotal : null);
  const [catalogueTotal, setCatalogueTotal] = useState<number | null>(cachedCatalogueTotal);
  const [loading, setLoading] = useState(!startFromCache);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cursorRef = useRef<BrowseCursor>(startFromCache ? cachedUnfiltered!.cursor : START);
  const [hasMore, setHasMore] = useState(startFromCache ? cachedUnfiltered!.cursor.phase !== 'done' : false);
  // Each filter change starts a new generation; late responses from an older one are dropped.
  const generation = useRef(0);
  const busy = useRef(false);
  const pinsRef = useRef(pins);
  pinsRef.current = pins;

  const key = JSON.stringify(filters);
  const effective = useCallback(() => splitYear(JSON.parse(key) as BrowseFilters), [key]);

  const page = useCallback(
    (q: Parameters<NonNullable<typeof repository>['getCatalogueBrowsePage']>[0]) => repository!.getCatalogueBrowsePage(q),
    [repository],
  );

  const load = useCallback(async (reset: boolean) => {
    const f = effective();
    if (!repository) {
      const all = mockRows(pinsRef.current);
      const out = all.filter(rowMatcher(f));
      setRows(out);
      setTotal(out.length);
      setCatalogueTotal(all.length);
      setHasMore(false);
      setLoading(false);
      return;
    }
    if (!reset && (busy.current || cursorRef.current.phase === 'done')) return;
    const gen = reset ? ++generation.current : generation.current;
    const epoch = cacheEpoch;
    busy.current = true;
    setError(null);
    if (reset) { setLoading(true); cursorRef.current = START; }
    else setLoadingMore(true);
    // The count is extra: if it's slow or fails, the pins still show
    // (the screen counts the loaded rows instead).
    if (reset) {
      setTotal(null);
      browseTotal(page, f).then(count => {
        if (gen !== generation.current) return;
        setTotal(count);
        if (isUnfiltered(f)) {
          setCatalogueTotal(count);
          if (epoch === cacheEpoch) cachedCatalogueTotal = count;
        }
      }).catch(() => {});
    }
    try {
      const result = await nextBrowsePage(page, f, cursorRef.current);
      if (gen !== generation.current) return;
      cursorRef.current = result.cursor;
      setHasMore(result.cursor.phase !== 'done');
      setRows(prev => (reset ? result.rows : [...prev, ...result.rows]));
      if (isUnfiltered(f) && epoch === cacheEpoch) {
        const prevRows = reset ? [] : (cachedUnfiltered?.rows ?? []);
        cachedUnfiltered = { rows: [...prevRows, ...result.rows], cursor: result.cursor };
      }
    } catch (e) {
      if (gen === generation.current) setError(browseErrorMessage(e));
    } finally {
      if (gen === generation.current) {
        busy.current = false;
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [repository, effective, page]);

  // Filters changed (or first open): start again from the first page,
  // unless this is the unfiltered view and it's already cached.
  const mockPins = repository ? null : pins;
  const firstRun = useRef(true);
  useEffect(() => {
    const cachedStart = firstRun.current && startFromCache;
    firstRun.current = false;
    if (cachedStart) return;
    if (repository && isUnfiltered(effective()) && cachedUnfiltered) {
      generation.current++;
      busy.current = false;
      cursorRef.current = cachedUnfiltered.cursor;
      setRows(cachedUnfiltered.rows);
      setTotal(cachedCatalogueTotal);
      setHasMore(cachedUnfiltered.cursor.phase !== 'done');
      setLoading(false);
      return;
    }
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, repository, mockPins]);

  // The catalogue total is shown as "N of <total>" while filtering, so fetch it once if needed.
  // Not while the unfiltered list is loading: that load counts the catalogue itself.
  useEffect(() => {
    if (!repository || catalogueTotal !== null || isUnfiltered(effective())) return;
    let cancelled = false;
    const epoch = cacheEpoch;
    browseTotal(page, NO_FILTERS).then(n => { if (epoch === cacheEpoch) cachedCatalogueTotal = n; if (!cancelled) setCatalogueTotal(n); }).catch(() => {});
    return () => { cancelled = true; };
  }, [repository, catalogueTotal, page, effective]);

  const loadMore = useCallback(() => { void load(false); }, [load]);
  const refresh = useCallback(async () => {
    if (isUnfiltered(effective())) { cachedUnfiltered = null; cachedCatalogueTotal = null; }
    await load(true);
  }, [load, effective]);

  /** Every set name, for the Set filter (names only; ~13k with Pin & Pop). */
  const loadSetNames = useCallback(async (): Promise<string[]> => {
    if (repository) return repository.getAllSetNames();
    return [...new Set(pinsRef.current.map(p => p.collection || 'Uncategorised'))];
  }, [repository]);

  /**
   * The Set, Year and Edition choices that still have pins under the current
   * search and filters, with counts (#976). null when the server can't answer
   * yet (migration 109 not applied): the screen keeps its fixed lists.
   */
  const loadFacets = useCallback(async (filters?: BrowseFilters): Promise<CatalogueBrowseFacets | null> => {
    // Without filters: the screen's own. The Filters screen passes its draft (#986).
    const f = filters ? splitYear(filters) : effective();
    const q = facetsQuery(f);
    if (repository) return repository.getCatalogueBrowseFacets(q);
    const tokens = queryTokens(f.query);
    return computeCatalogueBrowseFacets(mockRows(pinsRef.current).filter(r => matchesQuery(r, tokens)), q);
  }, [repository, effective]);

  /**
   * How many pins match these filters: the same count query as the list's
   * total (browseTotal), for the Filters screen's "Show N pins" when the
   * facets can't answer (#986).
   */
  const countPins = useCallback(async (filters: BrowseFilters): Promise<number> => {
    const f = splitYear(filters);
    if (repository) return browseTotal(page, f);
    return mockRows(pinsRef.current).filter(rowMatcher(f)).length;
  }, [repository, page]);

  /**
   * Which of these pin ids match the filters, judged on the device from the
   * pins already loaded (the collector's own pins always are). Used to take
   * "pins I have" out of a count without asking the server (#986).
   */
  const matchingIds = useCallback((ids: string[], filters: BrowseFilters): string[] => {
    if (ids.length === 0) return [];
    const wanted = new Set(ids);
    const matches = rowMatcher(splitYear(filters));
    return mockRows(pinsRef.current.filter(p => wanted.has(p.id))).filter(matches).map(r => r.id);
  }, []);

  return { rows, total, catalogueTotal, loading, loadingMore, hasMore, error, loadMore, refresh, loadSetNames, loadFacets, countPins, matchingIds };
}
