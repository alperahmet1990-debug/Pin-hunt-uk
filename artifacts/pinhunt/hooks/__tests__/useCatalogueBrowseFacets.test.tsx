import { renderHook, waitFor } from '@testing-library/react-native';
import { useCatalogueBrowseIndex, type BrowseFilters } from '../useCatalogueBrowseIndex';

// #976: loadFacets asks for the filter choices that still have pins, with the
// same filters as the browse pages (an edition option = all its stored spellings).
let mockPins: Array<Record<string, unknown>> = [];
let mockRepository: Record<string, jest.Mock> | null = null;
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: mockPins, repository: mockRepository }),
}));

const pin = (id: string, collection: string, releaseYear: number, edition: string, title = id) =>
  ({ id, title, collection, releaseYear, edition, brand: 'Disney Parks', characters: [] });
const NONE: BrowseFilters = { query: '', setName: null, year: null, edition: null };

describe('useCatalogueBrowseIndex loadFacets (#976)', () => {
  it('Supabase mode: sends the page filters, with every stored spelling of the edition', async () => {
    const facets = { sets: [{ value: 'Hidden Disney 2026', count: 24 }], setsTruncated: false, years: [], editions: [] };
    mockRepository = {
      getCatalogueBrowsePage: jest.fn(async () => ({ rows: [], total: 0 })),
      getAllSetNames: jest.fn(),
      getCatalogueBrowseFacets: jest.fn(async () => facets),
    };
    const { result } = await renderHook(() =>
      useCatalogueBrowseIndex({ ...NONE, query: 'stitch 2026', edition: 'limited_edition' }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await expect(result.current.loadFacets()).resolves.toBe(facets);
    expect(mockRepository.getCatalogueBrowseFacets).toHaveBeenCalledWith({
      query: 'stitch', setName: undefined, year: 2026, editions: ['Limited Edition', 'limited_edition'],
    });
  });

  it('Supabase mode: passes on null when the server has no facets yet', async () => {
    mockRepository = {
      getCatalogueBrowsePage: jest.fn(async () => ({ rows: [], total: 0 })),
      getAllSetNames: jest.fn(),
      getCatalogueBrowseFacets: jest.fn(async () => null),
    };
    const { result } = await renderHook(() => useCatalogueBrowseIndex({ ...NONE, setName: 'A' }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await expect(result.current.loadFacets()).resolves.toBeNull();
  });

  it('mock mode: counts the in-memory pins, each list ignoring its own filter', async () => {
    mockRepository = null;
    mockPins = [
      pin('a', 'Hidden Disney 2026', 2026, 'Limited Edition', 'Stitch A'),
      pin('b', 'Hidden Disney 2026', 2026, 'Open Edition', 'Stitch B'),
      pin('c', 'Festive 2025', 2025, 'limited_edition', 'Stitch C'),
      pin('d', 'Festive 2025', 2025, 'Open Edition', 'Mickey D'),
    ];
    const { result } = await renderHook(() =>
      useCatalogueBrowseIndex({ ...NONE, query: 'stitch', edition: 'limited_edition' }));
    await waitFor(() => expect(result.current.rows.map(r => r.id)).toEqual(['a', 'c']));
    const f = await result.current.loadFacets();
    expect(f?.sets).toEqual([{ value: 'Festive 2025', count: 1 }, { value: 'Hidden Disney 2026', count: 1 }]);
    expect(f?.years).toEqual([{ value: 2026, count: 1 }, { value: 2025, count: 1 }]);
    // Editions ignore the edition filter, but keep the search.
    expect(f?.editions).toEqual(expect.arrayContaining([
      { value: 'Limited Edition', count: 1 }, { value: 'Open Edition', count: 1 }, { value: 'limited_edition', count: 1 },
    ]));
  });
});
