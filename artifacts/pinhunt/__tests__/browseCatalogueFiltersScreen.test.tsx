import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// #986: every filter on one full-height Filters sheet. Changing one choice
// narrows the others and updates the live "Show N pins"; applying closes it,
// "Clear all" resets the draft, closing drops it, and the filters that are on
// show as removable chips under the search bar. Without facets (migration
// 109 missing) the fixed lists show without counts.
type Filters = { query: string; setName: string | null; year: number | null; edition: string | null };
let mockFilters: Filters = { query: '', setName: null, year: null, edition: null };
let mockLoadFacets: jest.Mock | undefined;
let mockCollection: Record<string, { pinId: string; status: string; quantity: number }> = {};
let mockParams: Record<string, string> = {};
const mockCountPins = jest.fn(async (f: Filters) => (f.edition === 'limited_edition' ? 7 : 43));
const mockLoadSetNames = jest.fn(async () => ['Festive 2025', 'Hidden Disney 2026']);
// Every pin I have matches (the device check is the hook's job).
const mockMatchingIds = jest.fn((ids: string[]) => ids);
const mockIndex = {
  rows: [] as unknown[], total: 43, catalogueTotal: 118422, loading: false, loadingMore: false, hasMore: false, error: null,
  loadMore: jest.fn(), refresh: () => Promise.resolve(),
  loadSetNames: mockLoadSetNames,
  countPins: mockCountPins,
  matchingIds: mockMatchingIds,
  get loadFacets() { return mockLoadFacets; },
};

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn(), hide: jest.fn() }) }));
jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({
  useCatalogueBrowseIndex: (f: Filters) => { mockFilters = f; return mockIndex; },
}));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: mockCollection, setStatuses: jest.fn() }),
}));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({
    customBoards: [{ id: 'b1', name: 'Hidden Disney', pinIds: [], createdAt: '', isCustom: true }],
    createBoard: jest.fn(), addPinsToBoard: jest.fn(),
  }),
}));

/** Server stand-in: answers for the filters it is asked about (each list ignores its own filter). */
function serverFacets() {
  return jest.fn(async (f: Filters) => {
    const le = f.edition === 'limited_edition';
    const y25 = f.year === 2025;
    return {
      sets: le ? [{ value: 'Hidden Disney 2026', count: 24 }]
        : y25 ? [{ value: 'Festive 2025', count: 3 }]
          : [{ value: 'Festive 2025', count: 3 }, { value: 'Hidden Disney 2026', count: 40 }],
      setsTruncated: false,
      years: le ? [{ value: 2026, count: 24 }] : [{ value: 2026, count: 40 }, { value: 2025, count: 3 }],
      editions: y25
        ? [{ value: 'Open Edition', count: 3 }]
        : [{ value: 'Limited Edition', count: 20 }, { value: 'limited_edition', count: 4 }, { value: 'Open Edition', count: 19 }],
    };
  });
}

const openFilters = async () => {
  await fireEvent.press(screen.getByRole('button', { name: /^Filters/ }));
};
const showButton = () => screen.getByTestId('filters-apply');

beforeEach(() => {
  jest.clearAllMocks();
  mockFilters = { query: '', setName: null, year: null, edition: null };
  mockCollection = {};
  mockParams = {};
  mockLoadFacets = serverFacets();
});

describe('Browse catalogue Filters screen (#986)', () => {
  it('quick taps on the draft ask the server for facets once, after they settle', async () => {
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    await screen.findByLabelText('Limited Edition, 24 pins');
    expect(mockLoadFacets).toHaveBeenCalledTimes(1);

    // Limited Edition on, off, on again in quick succession.
    await fireEvent.press(screen.getByLabelText('Limited Edition, 24 pins'));
    await fireEvent.press(screen.getByLabelText('Limited Edition, 24 pins'));
    await fireEvent.press(screen.getByLabelText('Limited Edition, 24 pins'));
    expect(await screen.findByText('Show 24 pins')).toBeTruthy();
    expect(mockLoadFacets).toHaveBeenCalledTimes(2);
    expect(mockLoadFacets).toHaveBeenLastCalledWith({ query: '', setName: null, year: null, edition: 'limited_edition' });
  });

  it('holds every filter, and changing one updates the others and the count', async () => {
    await render(<BrowseCatalogueScreen />);
    await openFilters();

    expect(await screen.findByLabelText('Limited Edition, 24 pins')).toBeTruthy();
    expect(screen.getByLabelText('Open Edition, 19 pins')).toBeTruthy();
    // Editions with no pins are shown greyed, not tappable.
    expect(screen.getByLabelText('Mystery, 0 pins').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(screen.getByLabelText('2026, 40 pins')).toBeTruthy();
    expect(screen.getByLabelText('2025, 3 pins')).toBeTruthy();
    expect(screen.getByLabelText('Set, any set')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Hide pins I have' })).toBeTruthy();
    // Nothing chosen: the list's own total, no extra request.
    expect(screen.getByText('Show 43 pins')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Limited Edition, 24 pins'));
    expect(await screen.findByText('Show 24 pins')).toBeTruthy();
    // Years narrow to those with LE pins; the draft isn't applied yet.
    expect(await screen.findByLabelText('2026, 24 pins')).toBeTruthy();
    expect(screen.queryByLabelText(/^2025/)).toBeNull();
    expect(mockFilters.edition).toBeNull();
    expect(mockLoadFacets).toHaveBeenLastCalledWith({ query: '', setName: null, year: null, edition: 'limited_edition' });

    // Swap Limited Edition for 2025: editions narrow to 2025's.
    await fireEvent.press(screen.getByLabelText('Limited Edition, 24 pins'));
    await fireEvent.press(await screen.findByLabelText('2025, 3 pins'));
    expect(await screen.findByText('Show 3 pins')).toBeTruthy();
    expect(screen.getByLabelText('Limited Edition, 0 pins').props.accessibilityState).toEqual(expect.objectContaining({ disabled: true }));
    expect(screen.getByLabelText('Open Edition, 3 pins')).toBeTruthy();
    // Counts came from the facets, never a separate count query.
    expect(mockCountPins).not.toHaveBeenCalled();
  });

  it('"Show N pins" applies the draft and closes; the filters show as removable chips', async () => {
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    await fireEvent.press(await screen.findByLabelText('Limited Edition, 24 pins'));
    await fireEvent.press(await screen.findByLabelText('2026, 24 pins'));
    await fireEvent.press(screen.getByLabelText('Set, any set'));
    await fireEvent.changeText(await screen.findByLabelText('Search sets'), 'hiden disney');
    await fireEvent.press(await screen.findByLabelText('Hidden Disney 2026, 24 pins'));
    expect(screen.getByLabelText('Set, Hidden Disney 2026')).toBeTruthy();
    await fireEvent(screen.getByRole('switch', { name: 'Hide pins I have' }), 'valueChange', true);
    await fireEvent.press(await screen.findByText('Show 24 pins'));

    expect(mockFilters).toEqual({ query: '', setName: 'Hidden Disney 2026', year: 2026, edition: 'limited_edition' });
    expect(screen.queryByTestId('filters-apply')).toBeNull();
    for (const label of ['Set: Hidden Disney 2026', 'Limited Edition', '2026', 'Hide pins I have']) {
      expect(screen.getByLabelText(`Remove filter ${label}`)).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'Filters, 4 on' })).toBeTruthy();

    // ✕ removes just that filter.
    await fireEvent.press(screen.getByLabelText('Remove filter Limited Edition'));
    expect(mockFilters.edition).toBeNull();
    expect(mockFilters.year).toBe(2026);
    expect(screen.queryByLabelText('Remove filter Limited Edition')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Remove filter Set: Hidden Disney 2026'));
    expect(mockFilters.setName).toBeNull();
    await fireEvent.press(screen.getByLabelText('Remove filter Hide pins I have'));
    expect(screen.queryByLabelText('Remove filter Hide pins I have')).toBeNull();
  });

  it('"Clear all" resets the draft; closing without applying drops it', async () => {
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    await fireEvent.press(await screen.findByLabelText('Limited Edition, 24 pins'));
    expect(await screen.findByText('Show 24 pins')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Clear all' }));
    expect(await screen.findByText('Show 43 pins')).toBeTruthy();
    expect(screen.getByLabelText('Limited Edition, 24 pins').props.accessibilityState).toEqual(expect.objectContaining({ selected: false }));

    // Choose again, then close: nothing applied, and the next opening starts clean.
    await fireEvent.press(screen.getByLabelText('Limited Edition, 24 pins'));
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(mockFilters.edition).toBeNull();
    expect(screen.queryByLabelText(/^Remove filter/)).toBeNull();
    await openFilters();
    expect((await screen.findByLabelText('Limited Edition, 24 pins')).props.accessibilityState).toEqual(expect.objectContaining({ selected: false }));

    // Clear all on applied filters: applying it clears the list's filters too.
    await fireEvent.press(screen.getByLabelText('Limited Edition, 24 pins'));
    await fireEvent.press(await screen.findByText('Show 24 pins'));
    expect(mockFilters.edition).toBe('limited_edition');
    await openFilters();
    await fireEvent.press(await screen.findByRole('button', { name: 'Clear all' }));
    await fireEvent.press(showButton());
    expect(mockFilters.edition).toBeNull();
  });

  it('takes pins I have off the count when hiding them', async () => {
    mockCollection = { p1: { pinId: 'p1', status: 'owned', quantity: 1 }, p2: { pinId: 'p2', status: 'wanted', quantity: 1 } };
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    expect(await screen.findByText('Show 43 pins')).toBeTruthy();
    await fireEvent(screen.getByRole('switch', { name: 'Hide pins I have' }), 'valueChange', true);
    // The owned pin goes; the ISO one stays.
    expect(await screen.findByText('Show 42 pins')).toBeTruthy();
    expect(mockMatchingIds).toHaveBeenLastCalledWith(['p1'], { query: '', setName: null, year: null, edition: null });
    await fireEvent.press(showButton());
    // The list counts it the same way.
    expect(screen.getByText(/^42 pins/)).toBeTruthy();
  });

  it('without facets, quick taps send one count query after they settle', async () => {
    mockLoadFacets = jest.fn(async () => null);
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    await fireEvent.press(await screen.findByLabelText('Limited Edition'));
    expect(await screen.findByText('Show 7 pins')).toBeTruthy();
    expect(mockCountPins).toHaveBeenCalledTimes(1);

    // Open Edition then Limited Release in quick succession: only the last is counted.
    await fireEvent.press(screen.getByLabelText('Open Edition'));
    await fireEvent.press(screen.getByLabelText('Limited Release'));
    await waitFor(() => expect(mockCountPins).toHaveBeenCalledTimes(2));
    await new Promise(r => setTimeout(r, 400));
    expect(mockCountPins).toHaveBeenCalledTimes(2);
    expect(mockCountPins.mock.calls[1][0].edition).not.toBe(mockCountPins.mock.calls[0][0].edition);
    expect(mockCountPins.mock.calls[1][0].edition).toMatch(/release/i);
  });

  it('falls back to the fixed lists without counts when the server has no facets', async () => {
    mockLoadFacets = jest.fn(async () => null);
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    for (const l of ['Open Edition', 'Limited Edition', 'Limited Release', 'Mystery', 'Hidden Disney']) {
      expect(await screen.findByLabelText(l)).toBeTruthy();
    }
    expect(screen.queryByLabelText(/, \d+ pins?$/)).toBeNull();
    expect(screen.getByLabelText('1960')).toBeTruthy();
    expect(screen.getByLabelText(String(new Date().getFullYear()))).toBeTruthy();
    expect(screen.getByText('Show 43 pins')).toBeTruthy();

    // The count comes from a count query instead.
    await fireEvent.press(screen.getByLabelText('Limited Edition'));
    expect(await screen.findByText('Show 7 pins')).toBeTruthy();
    expect(mockCountPins).toHaveBeenLastCalledWith({ query: '', setName: null, year: null, edition: 'limited_edition' });

    // Every set name loads for the set list.
    await fireEvent.press(screen.getByLabelText('Set, any set'));
    expect(await screen.findByLabelText('Festive 2025')).toBeTruthy();
    expect(mockLoadSetNames).toHaveBeenCalled();
  });

  it('falls back when the facets request fails', async () => {
    mockLoadFacets = jest.fn(async () => { throw new Error('canceling statement due to statement timeout'); });
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    expect(await screen.findByLabelText('Limited Edition')).toBeTruthy();
    expect(screen.getByLabelText(String(new Date().getFullYear() - 1))).toBeTruthy();
  });

  it('keeps the board target working with filters applied', async () => {
    mockParams = { board: 'b1' };
    await render(<BrowseCatalogueScreen />);
    expect(screen.getByRole('header', { name: 'Add to board' })).toBeTruthy();
    await openFilters();
    await fireEvent.press(await screen.findByLabelText('Limited Edition, 24 pins'));
    await fireEvent.press(await screen.findByText('Show 24 pins'));
    await waitFor(() => expect(mockFilters.edition).toBe('limited_edition'));
    expect(screen.getByText(/Tap pins to add them to Hidden Disney/)).toBeTruthy();
  });
});
