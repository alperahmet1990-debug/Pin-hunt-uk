/**
 * useWallPhotos — a collector's profile wall (migration 123): plain photos
 * of their pinboards, newest first. No recognition or catalogue matching.
 *
 * `{ mine: true }` loads the signed-in collector's own wall (direct read,
 * owner RLS); `{ username }` loads someone else's through get_collector_wall
 * (public, unblocked, unsuspended collectors only). Reloads when the screen
 * regains focus, so a photo posted or removed elsewhere shows on return.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import type { WallPhoto } from '@workspace/pin-repository';
import { useMarketplace } from '@/hooks/useMarketplace';

/** Photos per page (the server caps pages at 60). */
export const WALL_PAGE_SIZE = 30;

export type WallSource = { mine: true; username?: undefined } | { mine?: false; username: string | undefined };

export function useWallPhotos(source: WallSource) {
  const { repo, userId } = useMarketplace();
  const [photos, setPhotos] = useState<WallPhoto[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState(false);
  const requestId = useRef(0);

  const mine = source.mine === true;
  const username = source.username;
  // No repository (demo / Supabase not configured) or nothing to load: no wall.
  const available = !!repo && (mine ? !!userId : !!username);

  const fetchPage = useCallback(async (before?: string) => {
    if (!repo) return [];
    if (mine) return userId ? repo.getMyWall(userId, { before, limit: WALL_PAGE_SIZE }) : [];
    return username ? repo.getCollectorWall(username, { before, limit: WALL_PAGE_SIZE }) : [];
  }, [repo, mine, userId, username]);

  const reload = useCallback(async () => {
    if (!available) { setPhotos([]); setLoading(false); setHasMore(false); return; }
    const id = ++requestId.current;
    setError(false);
    try {
      const page = await fetchPage();
      if (id !== requestId.current) return;
      setPhotos(page);
      setHasMore(page.length === WALL_PAGE_SIZE);
    } catch {
      if (id !== requestId.current) return;
      setError(true);
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [available, fetchPage]);

  const loadMore = useCallback(async () => {
    if (!available || loadingMore || !hasMore || photos.length === 0) return;
    const id = requestId.current;
    setLoadingMore(true);
    try {
      const page = await fetchPage(photos[photos.length - 1].createdAt);
      if (id !== requestId.current) return;
      setPhotos(prev => {
        const seen = new Set(prev.map(p => p.id));
        return [...prev, ...page.filter(p => !seen.has(p.id))];
      });
      setHasMore(page.length === WALL_PAGE_SIZE);
    } catch {
      // Keep what's shown; the next scroll or focus retries.
    } finally {
      setLoadingMore(false);
    }
  }, [available, loadingMore, hasMore, photos, fetchPage]);

  // First load, and again whenever the target changes.
  useEffect(() => { setLoading(true); void reload(); }, [reload]);

  // Refresh quietly when returning to the screen (after posting or deleting).
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) { firstFocus.current = false; return; }
    void reload();
  }, [reload]));

  return { photos, loading, loadingMore, hasMore, error, available, reload, loadMore };
}
