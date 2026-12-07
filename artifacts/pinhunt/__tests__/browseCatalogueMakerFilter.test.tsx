import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// The Maker filter on the Filters sheet: Disney, Loungefly, BoxLunch, PALM, …
// The facets (109) can't apply a maker, so with one picked the sheet shows
// its choices without counts and asks the count query for "Show N pins".
type Filters = { query: string; setName: string | null; year: number | null; edition: string | null; maker?: string };
let mockFilters: Filters = { query: '', setName: null, year: null, edition: null };
const mockLoadFacets = jest.fn(async () => ({
  sets: [{ value: 'Festive 2025', count: 3 }], setsTruncated: false,
  years: [{ value: 2025, count: 3 }], editions: [{ value: 'Open Edition', count: 3 }],
}));
const mockCountPins = jest.fn(async (f: Filters) => (f.maker === 'palm' ? 12 : 43));
const mockIndex = {
  rows: [] as unknown[], total: 43, catalogueTotal: 118422, loading: false, loadingMore: false, hasMore: false, error: null,
  loadMore: jest.fn(), refresh: () => Promise.resolve(),
  loadSetNames: jest.fn(async () => ['Festive 2025']),
  countPins: mockCountPins,
  matchingIds: jest.fn(() => []),
  loadFacets: mockLoadFacets,
};

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn(), hide: jest.fn() }) }));
jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({
  useCatalogueBrowseIndex: (f: Filters) => { mockFilters = f; return mockIndex; },
}));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {}, setStatuses: jest.fn() }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinsToBoard: jest.fn() }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockFilters = { query: '', setName: null, year: null, edition: null };
});

describe('Browse catalogue Maker filter', () => {
  it('lists the makers, counts a maker with the count query, and applies it', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
    for (const l of ['Disney (parks & stores)', 'Loungefly', 'BoxLunch', 'PALM (Pink a la Mode)']) {
      expect(await screen.findByLabelText(l)).toBeTruthy();
    }
    await fireEvent.press(screen.getByLabelText('PALM (Pink a la Mode)'));
    expect(await screen.findByText('Show 12 pins')).toBeTruthy();
    expect(mockCountPins).toHaveBeenLastCalledWith(expect.objectContaining({ maker: 'palm' }));
    // Facet counts ignore the maker, so they aren't shown with one picked.
    expect(mockLoadFacets).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Open Edition')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('filters-apply'));
    await waitFor(() => expect(mockFilters).toMatchObject({ maker: 'palm' }));
    // On as a removable chip under the search bar; Clear filters resets it.
    expect(screen.getByText('PALM (Pink a la Mode)')).toBeTruthy();
    await fireEvent.press(screen.getByText('Clear filters'));
    await waitFor(() => expect(mockFilters.maker).toBeUndefined());
  });
});
