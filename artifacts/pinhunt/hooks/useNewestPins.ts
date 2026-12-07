/**
 * useNewestPins — the newest pins in the catalogue, newest first (#917).
 *
 * For Home "New in the catalogue" and its See all screen. Reads the same
 * public rows as Browse Catalogue (getCatalogueBrowsePage: verified,
 * searchable, not archived), so it works for every collector, not only
 * photo contributors. Pins with and without a photo are both included.
 *
 * pins.image_url only ever holds PinHunt's own catalogue photos; Pin & Pop's
 * reference images live in a separate admin-only table and never come
 * through here.
 *
 * Newest first is pinhunt_id descending. Every id is 'PHUK-' plus eight
 * zero-padded digits (078_pinhunt_id_sequence.sql; Pin & Pop pins are
 * PHUK-(10,000,000 + P&P id)), so text order is number order. Migration 088
 * orders Catalogue Coverage's 'newest' the same way.
 *
 * In mock mode (no Supabase) the context's pins are used, highest id first.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogueBrowsePin, CataloguePin } from '@workspace/pin-repository';
import { usePinCatalogue } from '@/context/PinCatalogueContext';

/** How long Home keeps the first page before asking again. */
const CACHE_TTL_MS = 10 * 60 * 1000;

/** The first page, per page size, so Home and See all don't replace each other's. */
const firstPages = new Map<number, { rows: CatalogueBrowsePin[]; more: boolean; at: number }>();

/** Tests only. */
export function resetNewestPinsCacheForTests() {
  firstPages.clear();
}

const LOAD_ERROR = 'Could not load the newest pins. Pull down to try again.';
const MORE_ERROR = 'Could not load more pins.';

const toRow = (p: CataloguePin): CatalogueBrowsePin => ({
  id: p.id,
  title: p.title,
  setName: p.collection || 'Uncategorised',
  brand: p.brand,
  imageUrl: p.imageUrl,
});

export function useNewestPins(pageSize: number) {
  const { repository, pins } = usePinCatalogue();
  const cachedFirst = firstPages.get(pageSize);
  // compiler-safe: only seeds state on mount, before anything is cached.
  const fresh = repository && cachedFirst && Date.now() - cachedFirst.at < CACHE_TTL_MS ? cachedFirst : null;
  const [rows, setRows] = useState<CatalogueBrowsePin[]>(fresh?.rows ?? []);
  const [hasMore, setHasMore] = useState(fresh?.more ?? false);
  const [loading, setLoading] = useState(!fresh);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // Mock mode only: read through a ref, so a new pins array doesn't reload the list.
  const pinsRef = useRef(pins);
  pinsRef.current = pins;
  const mockRows = useCallback(
    () => [...pinsRef.current].sort((a, b) => b.id.localeCompare(a.id, undefined, { numeric: true })).map(toRow),
    [],
  );

  const load = useCallback(async (force = false) => {
    if (!repository) {
      const all = mockRows();
      setRows(all.slice(0, pageSize));
      setHasMore(all.length > pageSize);
      setLoading(false);
      return;
    }
    const cached = firstPages.get(pageSize);
    if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
      setRows(cached.rows);
      setHasMore(cached.more);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      // One extra row says whether there is a next page, without counting the catalogue.
      const page = await repository.getCatalogueBrowsePage({ sort: 'newest', offset: 0, limit: pageSize + 1 });
      const next = page.rows.slice(0, pageSize);
      const more = page.rows.length > pageSize;
      firstPages.set(pageSize, { rows: next, more, at: Date.now() });
      setRows(next);
      setHasMore(more);
    } catch (e) {
      // A fixed message: the backend's own text isn't for collectors.
      if (__DEV__) console.warn('[useNewestPins] load failed', e);
      setError(LOAD_ERROR);
    } finally {
      setLoading(false);
    }
  }, [repository, pageSize, mockRows]);

  useEffect(() => { void load(); }, [load]);

  const loadMore = useCallback(async () => {
    if (busy.current || !hasMore) return;
    busy.current = true;
    setLoadingMore(true);
    try {
      const offset = rowsRef.current.length;
      if (!repository) {
        const all = mockRows();
        setRows(all.slice(0, offset + pageSize));
        setHasMore(all.length > offset + pageSize);
        return;
      }
      const page = await repository.getCatalogueBrowsePage({ sort: 'newest', offset, limit: pageSize + 1 });
      const seen = new Set(rowsRef.current.map(r => r.id));
      setRows(prev => [...prev, ...page.rows.slice(0, pageSize).filter(r => !seen.has(r.id))]);
      setHasMore(page.rows.length > pageSize);
    } catch (e) {
      if (__DEV__) console.warn('[useNewestPins] load more failed', e);
      setError(MORE_ERROR);
    } finally {
      busy.current = false;
      setLoadingMore(false);
    }
  }, [repository, pageSize, hasMore, mockRows]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try { await load(true); } finally { setRefreshing(false); }
  }, [load]);

  return { rows, loading, loadingMore, refreshing, hasMore, error, loadMore, refresh };
}
