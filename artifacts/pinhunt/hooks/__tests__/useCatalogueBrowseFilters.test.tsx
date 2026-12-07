import { renderHook, waitFor } from '@testing-library/react-native';
import { useCatalogueBrowseIndex, type BrowseFilters } from '../useCatalogueBrowseIndex';

// #986: the Filters screen's helpers. loadFacets(draft) and countPins(draft)
// answer for the draft, not the page's applied filters; matchingIds judges the
// collector's own pins against the draft on the device.
let mockPins: Array<Record<string, unknown>> = [];
let mockRepository: Record<string, jest.Mock> | null = null;
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: mockPins, repository: mockRepository }),
}));

const pin = (id: string, collection: string, releaseYear: number, edition: string, title = id) =>
  ({ id, title, collection, releaseYear, edition, brand: 'Disney Parks', characters: [] });
const NONE: BrowseFilters = { query: '', setName: null, year: null, edition: null };

const PINS = [
  pin('a', 'Hidden Disney 2026', 2026, 'Limited Edition', 'Stitch A'),
  pin('b', 'Hidden Disney 2026', 2026, 'Open Edition', 'Stitch B'),
  pin('c', 'Festive 2025', 2025, 'limited_edition', 'Stitch C'),
  pin('d', 'Festive 2025', 2025, 'Open Edition', 'Mickey D'),
];

function supabaseRepo() {
  return {
    getCatalogueBrowsePage: jest.fn(async (q: Record<string, unknown>) => ({ rows: [], total: q.uncategorised ? 2 : 5 })),
    getAllSetNames: jest.fn(),
    getCatalogueBrowseFacets: jest.fn(async () => null),
  };
}

beforeEach(() => {
  mockPins = PINS;
  mockRepository = null;
});

describe('useCatalogueBrowseIndex Filters screen helpers (#986)', () => {
  it('loadFacets(draft) asks for the draft, not the applied filters', async () => {
    mockRepository = supabaseRepo();
    const { result } = await renderHook(() => useCatalogueBrowseIndex({ ...NONE, setName: 'Applied set' }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await result.current.loadFacets({ ...NONE, query: 'stitch', year: 2026, edition: 'limited_edition' });
    expect(mockRepository.getCatalogueBrowseFacets).toHaveBeenLastCalledWith({
      query: 'stitch', setName: undefined, year: 2026, editions: ['Limited Edition', 'limited_edition'],
    });
  });

  it('countPins(draft) in Supabase mode runs the list\'s count query for the draft', async () => {
    mockRepository = supabaseRepo();
    const { result } = await renderHook(() => useCatalogueBrowseIndex(NONE));
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockRepository.getCatalogueBrowsePage.mockClear();

    // No set: named sets plus uncategorised.
    await expect(result.current.countPins({ ...NONE, edition: 'limited_edition' })).resolves.toBe(7);
    const calls = mockRepository.getCatalogueBrowsePage.mock.calls.map(c => c[0]);
    expect(calls).toHaveLength(2);
    for (const q of calls) {
      expect(q).toEqual(expect.objectContaining({ withCount: true, editions: ['Limited Edition', 'limited_edition'] }));
    }

    // A set: one count.
    mockRepository.getCatalogueBrowsePage.mockClear();
    await expect(result.current.countPins({ ...NONE, setName: 'Festive 2025' })).resolves.toBe(5);
    expect(mockRepository.getCatalogueBrowsePage).toHaveBeenCalledTimes(1);
  });

  it('countPins(draft) in mock mode counts the in-memory pins', async () => {
    const { result } = await renderHook(() => useCatalogueBrowseIndex(NONE));
    await waitFor(() => expect(result.current.loading).toBe(false));
    // Both stored spellings of Limited Edition count.
    await expect(result.current.countPins({ ...NONE, edition: 'limited_edition' })).resolves.toBe(2);
    await expect(result.current.countPins({ ...NONE, edition: 'limited_edition', year: 2025 })).resolves.toBe(1);
    await expect(result.current.countPins({ ...NONE, setName: 'Hidden Disney 2026', query: 'stitch' })).resolves.toBe(2);
    await expect(result.current.countPins({ ...NONE, query: 'mickey' })).resolves.toBe(1);
  });

  it('matchingIds judges the given pins against the draft: edition spellings, year, set and search words', async () => {
    const { result } = await renderHook(() => useCatalogueBrowseIndex(NONE));
    await waitFor(() => expect(result.current.loading).toBe(false));
    const held = ['a', 'c', 'd'];
    expect(result.current.matchingIds(held, NONE)).toEqual(['a', 'c', 'd']);
    expect(result.current.matchingIds(held, { ...NONE, edition: 'limited_edition' })).toEqual(['a', 'c']);
    expect(result.current.matchingIds(held, { ...NONE, edition: 'limited_edition', year: 2026 })).toEqual(['a']);
    expect(result.current.matchingIds(held, { ...NONE, setName: 'Festive 2025' })).toEqual(['c', 'd']);
    expect(result.current.matchingIds(held, { ...NONE, query: 'stitch' })).toEqual(['a', 'c']);
    // A year typed into the search works like the Year filter (as on the list).
    expect(result.current.matchingIds(held, { ...NONE, query: 'stitch 2025' })).toEqual(['c']);
    expect(result.current.matchingIds([], { ...NONE, query: 'stitch' })).toEqual([]);
  });

  it('matchingIds leaves out ids whose pins are not loaded', async () => {
    const { result } = await renderHook(() => useCatalogueBrowseIndex(NONE));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.matchingIds(['a', 'not-loaded'], NONE)).toEqual(['a']);
  });
});
