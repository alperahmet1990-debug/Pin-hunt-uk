import type { CatalogueImageCoverage } from '@workspace/pin-repository';

// Coverage rows hold the caller's own photo status: a sign-out forgets them.
let mockAuthListener: ((event: string, session?: { user: { id: string } } | null) => void) | null = null;
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: { auth: { onAuthStateChange: (cb: (event: string, session?: { user: { id: string } } | null) => void) => { mockAuthListener = cb; return { data: { subscription: { unsubscribe() {} } } }; } } },
}));

// Loaded after the mock's listener variable exists (imports are hoisted above it).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { __rememberForTests, getCachedCoverage, markCoveragePending } = require('../useCatalogueCoverage') as typeof import('../useCatalogueCoverage');

describe('coverage cache and sign-out', () => {
  it('is cleared when the account signs out, and kept on other auth events', () => {
    expect(mockAuthListener).not.toBeNull();
    // Seed the cache through the public API used after a contribution.
    const row: CatalogueImageCoverage = { pinhuntId: 'PHUK-1', title: 'X', setName: 'S', imageSource: null, pendingCount: 0 };
    __rememberForTests([row]);
    expect(getCachedCoverage('PHUK-1')).toBeDefined();
    markCoveragePending('PHUK-1');
    mockAuthListener!('TOKEN_REFRESHED');
    expect(getCachedCoverage('PHUK-1')?.myStatus).toBe('pending');
    mockAuthListener!('SIGNED_OUT');
    expect(getCachedCoverage('PHUK-1')).toBeUndefined();
  });

  it('is cleared when a different account signs in, and kept for the same account', () => {
    const row: CatalogueImageCoverage = { pinhuntId: 'PHUK-2', title: 'Y', setName: 'S', imageSource: null, pendingCount: 0 };
    mockAuthListener!('SIGNED_IN', { user: { id: 'user-a' } });
    __rememberForTests([row]);
    mockAuthListener!('TOKEN_REFRESHED', { user: { id: 'user-a' } });
    expect(getCachedCoverage('PHUK-2')).toBeDefined();
    mockAuthListener!('SIGNED_IN', { user: { id: 'user-b' } });
    expect(getCachedCoverage('PHUK-2')).toBeUndefined();
  });
});
