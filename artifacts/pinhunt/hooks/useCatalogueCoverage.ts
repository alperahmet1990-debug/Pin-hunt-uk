/**
 * Catalogue photo coverage (photo status and missing info per pin), for
 * people who can use 'catalogue_contributions'.
 *
 * The catalogue is ~116k pins (Pin & Pop), so nothing here loads all of it:
 *  - useCoverageFor(ids): rows for specific pins — the pins on screen in
 *    Browse Catalogue, or the collector's own pins for photo gaps — asked
 *    for 240 at a time (the non-admin page cap, migration 089).
 *  - useCoveragePage(filters): the "Help build the catalogue" screen, filtered,
 *    counted and paged in the database (migration 077), 240 pins at a time.
 * Without 077 the repository answers the same calls from the old full list.
 *
 * Every row loaded either way goes into one module-level cache, so the
 * contribute flow can read a pin's row (getCachedCoverage) and suggest the
 * next pin to photograph, and `markCoverage*` can update a tile immediately
 * after a contribution, before the next refresh.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
  createSupabaseUserRepository,
  type CatalogueImageCoverage,
  type CoverageFacetKey,
  type CoverageFacets,
  type CoverageFilter,
  type CoverageSort,
  type CoverageStats,
} from '@workspace/pin-repository';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { demoIsContributor, isDemoMode } from '@/lib/demoMode';

const byId = new Map<string, CatalogueImageCoverage>();
/** Ids already asked for, including ones the server had no row for. */
const requested = new Set<string>();
const listeners = new Set<() => void>();
const publish = () => listeners.forEach(l => l());
/** Told about each contribution (after the server saved it), so counts can reload. */
const contributionListeners = new Set<(row: CatalogueImageCoverage) => void>();
const contributed = (row: CatalogueImageCoverage) => contributionListeners.forEach(l => l(row));

function remember(rows: CatalogueImageCoverage[]) {
  for (const r of rows) byId.set(r.pinhuntId, r);
}

type CoverageRepository = Pick<ReturnType<typeof createSupabaseUserRepository>,
  'getCatalogueCoveragePage' | 'getCatalogueCoverageSummary' | 'getCatalogueCoverageSetTotals'>;

function useCoverageRepository(): CoverageRepository | null {
  return useMemo(() => {
    if (!isSupabaseConfigured) {
      // Screenshot demo contributor only; never a real build (demoMode.ts).
      if (isDemoMode && demoIsContributor()) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return (require('@/mock-data/coverage') as typeof import('@/mock-data/coverage')).createDemoCoverage();
      }
      return null;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return createSupabaseUserRepository(supabase as any);
  }, []);
}

/** Re-render when the shared cache changes. */
function useCacheVersion() {
  const [version, bump] = useReducer((x: number) => x + 1, 0);
  useEffect(() => {
    listeners.add(bump);
    return () => { listeners.delete(bump); };
  }, []);
  return version;
}

/** Mark a pin as having the caller's photo pending — callable from any screen. */
export function markCoveragePending(pinhuntId: string) {
  const row = byId.get(pinhuntId);
  if (!row) return;
  const next: CatalogueImageCoverage = { ...row, myStatus: 'pending', pendingCount: row.myStatus === 'pending' ? row.pendingCount : row.pendingCount + 1 };
  byId.set(pinhuntId, next);
  publish();
  contributed(next);
}

/** Mark a pin's photo as live — admin/App Creator contributions skip review. */
export function markCoveragePublished(pinhuntId: string, imageUrl: string) {
  const row = byId.get(pinhuntId);
  if (!row) return;
  const next: CatalogueImageCoverage = { ...row, imageUrl, imageSource: 'community', myStatus: 'approved' };
  byId.set(pinhuntId, next);
  publish();
  contributed(next);
}

/** Read a pin's coverage row from the cache (if a screen has loaded it). */
export function getCachedCoverage(pinhuntId: string): CatalogueImageCoverage | undefined {
  return byId.get(pinhuntId);
}

/** The Contribute pictures screen's order within a set (catalogue_coverage_page: set, title, id). */
const setOrder = (a: CatalogueImageCoverage, b: CatalogueImageCoverage) =>
  a.title.localeCompare(b.title) || a.pinhuntId.localeCompare(b.pinhuntId);

/**
 * The next pin worth photographing after `afterId`, from the rows loaded so
 * far: a pin with no photo that the caller hasn't already sent one for.
 * The next such pin in the same set, in the order the screen lists them
 * (wrapping round to the set's start); with none left in that set, a pin
 * the caller owns, then any other.
 */
export function findNextContributionTarget(
  afterId: string,
  ownedIds: Set<string>,
): CatalogueImageCoverage | undefined {
  const open = [...byId.values()].filter(row =>
    row.pinhuntId !== afterId && row.imageSource === null && row.myStatus !== 'pending',
  );
  const current = byId.get(afterId);
  if (current) {
    const inSet = open.filter(row => row.setName === current.setName).sort(setOrder);
    if (inSet.length) return inSet.find(row => setOrder(row, current) > 0) ?? inSet[0];
  }
  return open.find(row => ownedIds.has(row.pinhuntId)) ?? open[0];
}

/** For tests: put rows in the shared cache. */
export function __rememberForTests(rows: CatalogueImageCoverage[]) {
  remember(rows);
  publish();
}

/** For tests: forget everything cached. */
export function resetCoverageCache() {
  newestCache = null;
  byId.clear();
  requested.clear();
  publish();
}

// Rows carry the caller's own photo status (myStatus), and the Home strip
// answer is cached: forget both when the account signs out (security review, #784).
// Also on an account switch (a sign-in as someone else without a sign-out first).
let cacheUserId: string | null = null;
if (isSupabaseConfigured && typeof supabase?.auth?.onAuthStateChange === 'function') {
  supabase.auth.onAuthStateChange((event, session) => {
    const userId = session?.user?.id ?? null;
    if (event === 'SIGNED_OUT' || (cacheUserId !== null && userId !== null && userId !== cacheUserId)) resetCoverageCache();
    cacheUserId = event === 'SIGNED_OUT' ? null : userId ?? cacheUserId;
  });
}

// Matches the database's page cap for non-admin callers (migration 089, #796):
// a bigger chunk would come back cut short for contributors.
const ID_CHUNK = 240;

/** Coverage rows for these pins (in the given order; pins with no row are left out). */
export function useCoverageFor(enabled: boolean, ids: string[]) {
  const repo = useCoverageRepository();
  const version = useCacheVersion();
  const key = ids.join(',');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (force: boolean) => {
    if (!repo || !enabled || !key) return;
    const want = [...new Set(key.split(','))];
    const missing = force ? want : want.filter(id => !requested.has(id));
    if (!missing.length) return;
    missing.forEach(id => requested.add(id));
    setLoading(true);
    setError(null);
    try {
      for (let i = 0; i < missing.length; i += ID_CHUNK) {
        const chunk = missing.slice(i, i + ID_CHUNK);
        const { rows } = await repo.getCatalogueCoveragePage({ ids: chunk, offset: 0, limit: ID_CHUNK });
        remember(rows);
      }
      publish();
    } catch (e) {
      missing.forEach(id => requested.delete(id));
      setError(e instanceof Error ? e.message : 'Could not load photo status.');
    } finally {
      setLoading(false);
    }
  }, [repo, enabled, key]);

  useEffect(() => { void load(false); }, [load]);

  const rows = useMemo(
    () => (key ? key.split(',').map(id => byId.get(id)).filter((r): r is CatalogueImageCoverage => Boolean(r)) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, version],
  );
  const refresh = useCallback(() => load(true), [load]);
  return { rows: enabled ? rows : [], loading: enabled && loading, error, refresh };
}

export interface CoverageView {
  query: string;
  filter: CoverageFilter;
  facets: CoverageFacets;
  mineOnly: boolean;
  /** 'newest' needs migration 088; until then pages come back in set order (see `sort` returned). */
  sort?: CoverageSort;
}

const PAGE = 240;
const NO_STATS: CoverageStats = { total: 0, withPhoto: 0, community: 0, reference: 0, needs: 0, pending: 0, mine: 0, info: 0, back: 0 };

/** The contributor screen: one filtered view, paged, with its counts and set totals. */
export function useCoveragePage(enabled: boolean, view: CoverageView, ownedIds: string[]) {
  const repo = useCoverageRepository();
  const version = useCacheVersion();
  const [ids, setIds] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [appliedSort, setAppliedSort] = useState<CoverageSort>('set');
  // True only once a first page asked for 'newest' came back in set order (088 not applied).
  const [sortUnavailable, setSortUnavailable] = useState(false);
  const [stats, setStats] = useState<CoverageStats>(NO_STATS);
  const [setTotals, setSetTotals] = useState<Record<string, { total: number; withPhoto: number }>>({});
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offset = useRef(0);
  const generation = useRef(0);
  const busy = useRef(false);
  const knownSets = useRef(new Set<string>());

  const viewKey = JSON.stringify(view);
  const ownedKey = ownedIds.slice().sort().join(',');
  const facetsKey = JSON.stringify(view.facets);

  const fetchSetTotals = useCallback(async (rows: CatalogueImageCoverage[]) => {
    if (!repo) return;
    const fresh = [...new Set(rows.map(r => r.setName))].filter(s => !knownSets.current.has(s));
    if (!fresh.length) return;
    fresh.forEach(s => knownSets.current.add(s));
    try {
      const t = await repo.getCatalogueCoverageSetTotals(fresh);
      setSetTotals(prev => ({ ...prev, ...t }));
    } catch { fresh.forEach(s => knownSets.current.delete(s)); }
  }, [repo]);

  const load = useCallback(async (reset: boolean) => {
    if (!repo || !enabled) { setLoading(false); return; }
    if (!reset && (busy.current || offset.current >= total)) return;
    const gen = reset ? ++generation.current : generation.current;
    const v = JSON.parse(viewKey) as CoverageView;
    busy.current = true;
    setError(null);
    if (reset) { setLoading(true); offset.current = 0; } else setLoadingMore(true);
    try {
      const page = await repo.getCatalogueCoveragePage({
        ...v.facets,
        ids: v.mineOnly ? (ownedKey ? ownedKey.split(',') : []) : null,
        query: v.query,
        filter: v.filter,
        sort: v.sort ?? 'set',
        offset: offset.current,
        limit: PAGE,
      });
      if (gen !== generation.current) return;
      remember(page.rows);
      offset.current += page.rows.length;
      setIds(prev => (reset ? page.rows.map(r => r.pinhuntId) : [...prev, ...page.rows.map(r => r.pinhuntId)]));
      setTotal(page.total);
      setAppliedSort(page.sort ?? 'set');
      if (reset && v.sort === 'newest' && page.sort === 'set') setSortUnavailable(true);
      publish();
      void fetchSetTotals(page.rows);
    } catch (e) {
      if (gen === generation.current) setError(e instanceof Error ? e.message : 'Could not load the catalogue.');
    } finally {
      if (gen === generation.current) {
        busy.current = false;
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [repo, enabled, viewKey, ownedKey, total, fetchSetTotals]);

  // Any change to the view starts again at the first page.
  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo, enabled, viewKey, ownedKey]);

  // Counts follow the facets (and owned pins), not the search or photo filter.
  const loadStats = useCallback(async () => {
    if (!repo || !enabled) return;
    try {
      const s = await repo.getCatalogueCoverageSummary(JSON.parse(facetsKey), ownedKey ? ownedKey.split(',') : []);
      setStats(s.stats);
    } catch { /* counts are informational; the list still works */ }
  }, [repo, enabled, facetsKey, ownedKey]);
  useEffect(() => { void loadStats(); }, [loadStats]);

  // After a contribution the tile updates at once (markCoverage*); reload the
  // counts and that set's total too, so they agree with the tiles without a pull-to-refresh.
  useEffect(() => {
    const onContribution = (row: CatalogueImageCoverage) => {
      void loadStats();
      knownSets.current.delete(row.setName);
      void fetchSetTotals([row]);
    };
    contributionListeners.add(onContribution);
    return () => { contributionListeners.delete(onContribution); };
  }, [loadStats, fetchSetTotals]);

  /** Choices (with counts) for one facet, under the other facets. */
  const loadFacet = useCallback(async (facet: CoverageFacetKey) => {
    if (!repo || !enabled) return [];
    const s = await repo.getCatalogueCoverageSummary(JSON.parse(facetsKey), [], facet);
    return s.facet ?? [];
  }, [repo, enabled, facetsKey]);

  const rows = useMemo(
    () => ids.map(id => byId.get(id)).filter((r): r is CatalogueImageCoverage => Boolean(r)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ids, version],
  );

  const loadMore = useCallback(() => { void load(false); }, [load]);
  const refresh = useCallback(async () => {
    knownSets.current.clear();
    setSetTotals({});
    await Promise.all([load(true), loadStats()]);
  }, [load, loadStats]);

  return {
    rows, total, stats, setTotals, sort: appliedSort, sortUnavailable, loading: enabled && loading, loadingMore, hasMore: rows.length < total,
    error, loadMore, refresh, loadFacet,
  };
}

/**
 * Home "New to the catalogue": the newest Pin & Pop pins that still need a
 * photo (no photo, none waiting for review). Empty until migration 088 is
 * applied, rather than showing pins in set order under a "new" heading.
 */
const NEWEST_TTL_MS = 5 * 60 * 1000;
/** Last Home strip answer: Home remounts often, the newest pins change about once a day (sync). */
let newestCache: { limit: number; ids: string[]; at: number } | null = null;

export function useNewestNeedingPhotos(enabled: boolean, limit: number) {
  const repo = useCoverageRepository();
  const version = useCacheVersion();
  // compiler-safe: only seeds state on mount, before anything is cached.
  const fresh = newestCache && newestCache.limit === limit && Date.now() - newestCache.at < NEWEST_TTL_MS ? newestCache : null;
  const [ids, setIds] = useState<string[]>(fresh?.ids ?? []);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (force = false) => {
    if (!repo || !enabled) { setIds([]); return; }
    const cached = newestCache;
    if (!force && cached && cached.limit === limit && Date.now() - cached.at < NEWEST_TTL_MS) {
      setIds(cached.ids);
      return;
    }
    setLoading(true);
    try {
      // A few extra, so pins photographed meanwhile (cache updates) don't empty the strip.
      const page = await repo.getCatalogueCoveragePage({ filter: 'needs', sort: 'newest', offset: 0, limit: limit * 2 });
      remember(page.rows);
      const next = page.sort === 'newest'
        ? page.rows.filter(r => r.catalogueSource === 'pin_and_pop').map(r => r.pinhuntId)
        : [];
      newestCache = { limit, ids: next, at: Date.now() };
      setIds(next);
      publish();
    } catch {
      setIds([]); // optional section: hide it rather than show an error on Home
    } finally {
      setLoading(false);
    }
  }, [repo, enabled, limit]);

  useEffect(() => { void load(); }, [load]);
  const refresh = useCallback(() => load(true), [load]);

  const rows = useMemo(
    () => ids
      .map(id => byId.get(id))
      .filter((r): r is CatalogueImageCoverage => Boolean(r) && r!.imageSource === null && r!.pendingCount === 0 && r!.myStatus !== 'pending')
      .slice(0, limit),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ids, version, limit],
  );
  return { rows: enabled ? rows : [], loading: enabled && loading, refresh };
}
