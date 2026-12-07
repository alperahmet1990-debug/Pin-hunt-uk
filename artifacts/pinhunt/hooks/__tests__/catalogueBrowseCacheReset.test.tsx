import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { CatalogueBrowsePageQuery } from '@workspace/pin-repository';

type AuthListener = (event: string, session: { user: { id: string } } | null) => void;
// The hook subscribes when its module loads (before this file's consts run), so the list lives in the mock.
jest.mock('@/lib/supabase', () => {
  const listeners: AuthListener[] = [];
  return {
    isSupabaseConfigured: true,
    __listeners: listeners,
    supabase: { auth: { onAuthStateChange: (cb: AuthListener) => { listeners.push(cb); return { data: { subscription: { unsubscribe() {} } } }; } } },
  };
});

let mockRepository: { getCatalogueBrowsePage: jest.Mock; getAllSetNames: jest.Mock } | null = null;
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: [], repository: mockRepository }),
}));

import { resetCatalogueBrowseCache, useCatalogueBrowseIndex } from '../useCatalogueBrowseIndex';

const mockListeners: AuthListener[] = (jest.requireMock('@/lib/supabase') as { __listeners: AuthListener[] }).__listeners;

const page = () => jest.fn(async (q: CatalogueBrowsePageQuery) => ({
  rows: q.offset === 0 ? [{ id: 'p1', title: 'P1', setName: 'S' }] : [],
  total: q.withCount ? 1 : null,
}));
const emit = (event: string, userId: string | null) =>
  mockListeners.forEach(cb => cb(event, userId ? { user: { id: userId } } : null));

/** Open the unfiltered screen and return how many page requests it made (rows; and the count, with `count`). */
async function open(count = false) {
  const fetch = page();
  mockRepository = { getCatalogueBrowsePage: fetch, getAllSetNames: jest.fn() };
  const { result } = await renderHook(() => useCatalogueBrowseIndex());
  await waitFor(() => expect(result.current.rows.map(r => r.id)).toEqual(['p1']));
  await waitFor(() => expect(result.current.loading).toBe(false));
  return fetch.mock.calls.filter(([q]) => (count ? q.withCount : q.offset === 0 && !q.withCount)).length;
}

describe('catalogue browse cache reset (#642)', () => {
  beforeEach(() => resetCatalogueBrowseCache());

  it('listens for auth changes', () => {
    expect(mockListeners.length).toBeGreaterThan(0);
  });

  it('reopening uses the cache', async () => {
    emit('SIGNED_IN', 'user-a');
    expect(await open()).toBe(1);
    expect(await open()).toBe(0);
  });

  it('signing out clears the cache, so the next open refetches', async () => {
    emit('SIGNED_IN', 'user-a');
    await open();
    emit('SIGNED_OUT', null);
    expect(await open(true)).toBeGreaterThan(0); // the count reloads too
  });

  it('reopening reuses the count', async () => {
    emit('SIGNED_IN', 'user-a');
    await open();
    expect(await open(true)).toBe(0);
  });

  it('a page still loading when the account signs out does not refill the cache', async () => {
    emit('SIGNED_IN', 'user-a');
    let finish!: () => void;
    const slow = jest.fn((q: CatalogueBrowsePageQuery) => new Promise<{ rows: unknown[]; total: number | null }>(resolve => {
      finish = () => resolve({ rows: q.offset === 0 ? [{ id: 'old', title: 'Old', setName: 'S' }] : [], total: null });
    }));
    mockRepository = { getCatalogueBrowsePage: slow, getAllSetNames: jest.fn() };
    await renderHook(() => useCatalogueBrowseIndex());
    emit('SIGNED_OUT', null);
    await act(async () => { finish(); });
    expect(await open()).toBe(1);
  });

  it('a different account signing in clears the cache', async () => {
    emit('SIGNED_IN', 'user-a');
    await open();
    emit('SIGNED_IN', 'user-b');
    expect(await open()).toBe(1);
  });

  it('the same account refreshing its token keeps the cache', async () => {
    emit('SIGNED_IN', 'user-a');
    await open();
    emit('TOKEN_REFRESHED', 'user-a');
    expect(await open()).toBe(0);
  });
});
