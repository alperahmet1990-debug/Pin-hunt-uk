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
 * In mock mode (no Supabase) the context's pins are used, highest id first.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatalogueBrowsePin, CataloguePin } from '@workspace/pin-repository';
import { usePinCatalogue } from '@/context/PinCatalogueContext';

/** How long Home keeps the first page before asking again. */
const CACHE_TTL_MS = 10 * 60 * 1000;

let firstPage: { limit: number; rows: CatalogueBrowsePin[]; more: boolean; at: number } | null = null;

/** Tests only. */
export function resetNewestPinsCacheForTests() {
  firstPage = null;
}

const toRow = (p: CataloguePin): CatalogueBrowsePin => ({
  id: p.id,
  title: p.title,
  setName: p.collection || 'Uncategorised',
  brand: p.brand,
  imageUrl: p.imageUrl,
});

export function useNewestPins(pageSize: number) {
  const { repository, pins } = usePinCatalogue();
  // compiler-safe: only seeds state on mount, before anything is cached.
  const fresh = repository && firstPage && firstPage.limit === pageSize && Date.now() - firstPage.at < CACHE_TTL_MS ? firstPage : null;
  const [rows, setRows] = useState<CatalogueBrowsePin[]>(fresh?.rows ?? []);
  const [hasMore, setHasMore] = useState(fresh?.more ?? false);
  const [loading, setLoading] = useState(!fresh);
  const [loadingMore, setLoadingMore] = useState(false);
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
    const cached = firstPage;
    if (!force && cached && cached.limit === pageSize && Date.now() - cached.at < CACHE_TTL_MS) {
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
      firstPage = { limit: pageSize, rows: next, more, at: Date.now() };
      setRows(next);
      setHasMore(more);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the newest pins.');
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
      setError(e instanceof Error ? e.message : 'Could not load more pins.');
    } finally {
      busy.current = false;
      setLoadingMore(false);
    }
  }, [repository, pageSize, hasMore, mockRows]);

  const refresh = useCallback(() => load(true), [load]);

  return { rows, loading, loadingMore, hasMore, error, loadMore, refresh };
}
