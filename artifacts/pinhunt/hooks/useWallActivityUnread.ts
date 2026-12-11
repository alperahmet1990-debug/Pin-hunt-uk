/**
 * useWallActivityUnread: how many likes and comments on the signed-in
 * collector's wall photos are new since they last opened their wall
 * activity (migration 125). Refreshes on focus, like useTradesWaiting.
 * Before 125 is applied the count stays 0, so nothing shows.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useCommunity } from '@/hooks/useCommunity';

export function useWallActivityUnread(): { count: number; refresh: () => Promise<void> } {
  const { repo, userId } = useCommunity();
  const [count, setCount] = useState(0);
  const userRef = useRef(userId);
  userRef.current = userId;

  const refresh = useCallback(async () => {
    if (!repo || !userId || typeof repo.getWallActivityUnreadCount !== 'function') return;
    const asked = userId;
    try {
      const n = await repo.getWallActivityUnreadCount();
      if (userRef.current === asked) setCount(n);
    } catch {
      // Non-fatal: keep the last count; the next focus retries.
    }
  }, [repo, userId]);

  useEffect(() => { setCount(0); }, [userId]);

  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  return { count, refresh };
}
