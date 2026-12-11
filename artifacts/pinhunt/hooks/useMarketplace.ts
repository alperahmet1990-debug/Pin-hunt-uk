/**
 * useMarketplace — thin hook that exposes the external-sale-listing
 * repository methods, the current user ID, and a loading flag.
 *
 * Does not cache listing state; each screen manages its own fetch.
 */
import { useMemo } from 'react';
import { createSupabaseUserRepository } from '@workspace/pin-repository';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { demoTradesOn, demoWallsOn, isDemoMode } from '@/lib/demoMode';
import { createDemoTradeRepository } from '@/lib/demoTradeRepository';
import type { IUserPinRepository } from '@workspace/pin-repository';

export function useMarketplace(): {
  repo: IUserPinRepository | null;
  userId: string | null;
  isConfigured: boolean;
} {
  const { session } = useAuth();

  const repo = useMemo<IUserPinRepository | null>(() => {
    // Screenshot harness only (`?demo_trades=1` / `?demo_walls=1`, demo mode): fixed fixtures.
    if (!isSupabaseConfigured) return isDemoMode && (demoTradesOn() || demoWallsOn()) ? createDemoTradeRepository() : null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return createSupabaseUserRepository(supabase as any);
  }, []);

  return {
    repo,
    userId: session?.user?.id ?? null,
    isConfigured: isSupabaseConfigured,
  };
}
