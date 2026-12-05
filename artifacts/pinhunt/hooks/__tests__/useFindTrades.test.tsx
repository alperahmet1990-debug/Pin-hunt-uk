import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useFindTrades } from '../useFindTrades';

const inv = (traderId: string, pinId = 'pin-1') => ({
  pinId, traderId, traderUsername: `user-${traderId}`, title: `Pin ${pinId}`, imageUrl: undefined,
});

let mockRepo: any; // eslint-disable-line
jest.mock('../useMarketplace', () => ({ useMarketplace: () => mockMarketplace }));
// Stable references: the hook's effect depends on them.
const mockCollectionValue = { collection: { 'pin-1': { pinId: 'pin-1', status: 'wanted', quantity: 1 } } };
const mockBlocked = { blockedIds: new Set<string>() };
const mockMarketplace = { repo: undefined as any, userId: 'me' };
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => mockCollectionValue }));
const mockCatRepo = {
  getPinsByIds: jest.fn(async () => []),
  getSetSummaries: jest.fn(async () => []),
  getPinsBySeries: jest.fn(async () => []),
};
const mockCatValue = { repository: mockCatRepo };
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => mockCatValue }));
jest.mock('@/context/BlockedUsersContext', () => ({ useBlockedUsers: () => mockBlocked }));

const both = [
  { direction: 'they_have_i_want' }, { direction: 'i_have_they_want' },
];

beforeEach(() => {
  mockRepo = mockMarketplace.repo = {
    getForTradeInventory: jest.fn(async () => [inv('t1'), inv('t2')]),
    getPotentialTrades: jest.fn(async ({ collectorId }: any) => {
      if (collectorId === 't1') throw new Error('boom');
      return both;
    }),
    getPublicProfile: jest.fn(async (u: string) => ({ username: u })),
  };
});

describe('useFindTrades (#679)', () => {
  it('drops a trader whose getPotentialTrades rejects instead of failing the page', async () => {
    const { result } = await renderHook(() => useFindTrades());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeNull();
    expect(result.current.isoOpportunities).toHaveLength(1);
    expect(result.current.potentialTrades.map(c => c.traderId)).toEqual(['t2']);
  });

  it('drops a trader whose getPublicProfile rejects', async () => {
    mockMarketplace.repo.getPotentialTrades = jest.fn(async () => both);
    mockRepo.getPublicProfile = jest.fn(async (u: string) => {
      if (u === 'user-t1') throw new Error('boom');
      return { username: u };
    });
    const { result } = await renderHook(() => useFindTrades());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeNull();
    expect(result.current.potentialTrades.map(c => c.traderId)).toEqual(['t2']);
  });

  it('refresh reloads without blanking the page', async () => {
    const { result } = await renderHook(() => useFindTrades());
    await waitFor(() => expect(result.current.loading).toBe(false));
    const calls = mockRepo.getForTradeInventory.mock.calls.length;
    await act(async () => { result.current.refresh(); });
    await waitFor(() => expect(mockRepo.getForTradeInventory.mock.calls.length).toBeGreaterThan(calls));
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(result.current.loading).toBe(false);
    expect(result.current.isoOpportunities).toHaveLength(1);
  });
});
