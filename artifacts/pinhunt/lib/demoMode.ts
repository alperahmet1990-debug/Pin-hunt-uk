/**
 * Demo mode: a signed-in, profile-complete session backed only by mock data.
 *
 * Used by the screenshot harness (scripts/screenshots.mjs) so auth-gated
 * screens render in a web export with no Supabase project. It can only be
 * active when Supabase is NOT configured, so a real build (which always has
 * EXPO_PUBLIC_SUPABASE_URL/ANON_KEY) can never enter it, even if the flag
 * is set by mistake.
 */
import type { Session } from '@supabase/supabase-js';
import type { ContributedPinImage, Profile } from '@workspace/pin-repository';
import { isSupabaseConfigured } from '@/lib/supabase';

export const isDemoMode =
  !isSupabaseConfigured && process.env.EXPO_PUBLIC_DEMO_MODE === '1';

/**
 * Admin preview (scripts/research-review-preview.mjs): EXPO_PUBLIC_DEMO_ADMIN=1 makes the demo
 * account an App Creator so admin screens can be previewed against a local mock API. Demo mode
 * only, so it can never apply to a build that talks to Supabase. The screenshot harness uses
 * `?demo_admin=1` in a route's address instead (same demo-only rule), so admin screens can be
 * captured without a separate build.
 */
export const isDemoAdmin = isDemoMode &&
  (process.env.EXPO_PUBLIC_DEMO_ADMIN === '1' || demoQueryParam('demo_admin') === '1');

/**
 * Large-collection demo (UX-051, #159): EXPO_PUBLIC_DEMO_PINS=2000 swaps the
 * mock catalogue for a generated one of that size, and a fresh install's
 * collection for a collector holding most of it (mock-data/largeFixture.ts).
 * Demo mode only, so never in a real build. 0 when off; capped at 20,000.
 */
export const demoCatalogueSize = isDemoMode
  ? Math.min(Math.max(0, Math.floor(Number(process.env.EXPO_PUBLIC_DEMO_PINS) || 0)), 20000)
  : 0;

const DEMO_USER_ID = '00000000-0000-4000-8000-00000000d3e0';
const EPOCH = '2026-01-01T00:00:00.000Z';

export const DEMO_SESSION = {
  access_token: 'demo',
  refresh_token: 'demo',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: 4102444800,
  user: {
    id: DEMO_USER_ID,
    aud: 'authenticated',
    role: 'authenticated',
    email: 'demo@pinhunt.invalid',
    app_metadata: {},
    user_metadata: {},
    created_at: EPOCH,
  },
} as Session;

/** Screenshot harness only: My Submissions "Photos you sent" in all three states (#920). */
const DEMO_PHOTO_BASE = {
  uploadedBy: DEMO_USER_ID,
  storagePath: 'demo/photo.jpg',
  contributorConsentAt: EPOCH,
};
export const DEMO_MY_PHOTOS: ContributedPinImage[] = [
  { ...DEMO_PHOTO_BASE, id: 'demo-photo-1', pinId: 'dp-001', pinhuntId: 'PHUK-00000001', pinTitle: 'Mickey Mouse Classic', status: 'pending', createdAt: '2026-12-03T10:00:00.000Z' },
  { ...DEMO_PHOTO_BASE, id: 'demo-photo-2', pinId: 'dp-002', pinhuntId: 'PHUK-00000002', pinTitle: 'Stitch Surprise', status: 'approved', createdAt: '2026-12-02T10:00:00.000Z' },
  { ...DEMO_PHOTO_BASE, id: 'demo-photo-3', pinId: 'dp-003', pinhuntId: 'PHUK-00000003', pinTitle: 'Elsa Frozen Fever', status: 'rejected', reviewerNotes: 'The photo is blurry, so we kept the current one. Please try again in better light.', createdAt: '2026-12-01T10:00:00.000Z' },
];

/** Screenshot harness only: the public list page settings (#147). */
export const DEMO_LIST_SHARING = { iso: false, trade: true };

export const DEMO_PROFILE: Profile = {
  id: DEMO_USER_ID,
  username: 'demo.collector',
  displayName: 'Demo Collector',
  bio: 'Screenshot demo account (mock data only).',
  internationalTradingEnabled: false,
  allowTradeRequests: true,
  // `?demo_messages=off`: a new account's default (#1164), for screenshots.
  allowMessages: demoQueryParam('demo_messages') !== 'off',
  profileVisibility: 'public',
  isAdmin: isDemoAdmin,
  createdAt: EPOCH,
  updatedAt: EPOCH,
  hasLocationSet: false,
  nearbyDiscoveryEnabled: false,
  preferredRadiusMiles: 25,
  openToLocalTrades: false,
  openToPostalTrades: true,
  happyToTravel: false,
  homeMarket: 'UK',
};

/**
 * Screenshot-only knobs read from the page address (web demo mode only, never
 * a real build): `?demo_age=unconfirmed|declined` sets the demo account's age
 * status (LP-8, #530), and `?demo_session=none` starts signed out so the
 * Register screen can be captured.
 */
function demoQueryParam(name: string): string | null {
  if (!isDemoMode || typeof window === 'undefined' || !window.location) return null;
  try {
    return new URLSearchParams(window.location.search).get(name);
  } catch {
    return null;
  }
}

export function demoAgeStatus(): 'confirmed' | 'unconfirmed' | 'declined' {
  const v = demoQueryParam('demo_age');
  return v === 'unconfirmed' || v === 'declined' ? v : 'confirmed';
}

export function demoStartsSignedOut(): boolean {
  return demoQueryParam('demo_session') === 'none';
}

/**
 * `?demo_contributor=1` makes the demo account a photo contributor
 * ('catalogue_contributions' on, demo coverage from mock-data/coverage.ts), so
 * Home's "New to the catalogue", Contribute pictures and the set-page photo
 * link can be captured. Off by default, so other screenshots are unchanged.
 */
export function demoIsContributor(): boolean {
  return demoQueryParam('demo_contributor') === '1';
}

/**
 * `?demo_trades=1` gives the screens that use useMarketplace a small fixed
 * trade and chat (lib/demoTradeRepository.ts), so the trade screen and a
 * chat's Propose Trade sheet can be captured. Off by default, so other
 * screenshots are unchanged. Demo mode only, never a real build.
 */
export function demoTradesOn(): boolean {
  return demoQueryParam('demo_trades') === '1';
}

/** `?demo_walls=1`: wall fixtures (lib/demoWalls.ts) through the demo repository. */
export function demoWallsOn(): boolean {
  return demoQueryParam('demo_walls') === '1';
}

/**
 * `?demo_min_api_level=N` makes demo mode answer the update-required check
 * (#1099) with that minimum, so the Update required screen can be captured.
 * Off by default (no requirement), so other screenshots are unchanged.
 */
export function demoMinApiLevel(): number | null {
  const v = Number(demoQueryParam('demo_min_api_level'));
  return Number.isInteger(v) && v >= 1 ? v : null;
}

/** `?demo_my_prices=1` seeds the demo collector's own prices (valuation UI screenshots). Demo mode only. */
export function demoMyPricesOn(): boolean {
  return demoQueryParam('demo_my_prices') === '1';
}

/**
 * Screenshot demo only: `?demo_splits=1` shows the split For Trade controls
 * (#1098 part 2b) before PER_COPY_SPLITS is on. Inert outside demo mode.
 */
export function demoSplits(): boolean {
  return demoQueryParam('demo_splits') === '1';
}
