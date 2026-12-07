import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// #976: the Set, Year and Edition choices only offer those that still have
// pins for the other filters, each with its count (read out as "Name, N pins"). Fixed lists when the
// server can't answer yet (migration 109 not applied). Since #986 they share one Filters sheet.
type Filters = { query: string; setName: string | null; year: number | null; edition: string | null };
let mockFilters: Filters = { query: '', setName: null, year: null, edition: null };
let mockLoadFacets: jest.Mock | undefined;
const mockLoadSetNames = jest.fn(async () => ['Festive 2025', 'Hidden Disney 2026', 'Retired Set 1999']);
const mockIndex = {
  rows: [] as unknown[], total: 0, catalogueTotal: 118422, loading: false, loadingMore: false, hasMore: false, error: null,
  loadMore: jest.fn(), refresh: () => Promise.resolve(),
  get loadSetNames() { return mockLoadSetNames; },
  get loadFacets() { return mockLoadFacets; },
};

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ mode: 'add' }),
  Stack: { Screen: () => null },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn(), hide: jest.fn() }) }));
jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({
  useCatalogueBrowseIndex: (f: Filters) => { mockFilters = f; return mockIndex; },
}));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: {}, setStatuses: jest.fn() }),
}));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinsToBoard: jest.fn() }),
}));

/** Server stand-in: answers for the filters it is asked about. */
function serverFacets() {
  return jest.fn(async (f: Filters = mockFilters) => {
    const le = f.edition === 'limited_edition';
    return {
      sets: le
        ? [{ value: 'Hidden Disney 2026', count: 24 }]
        : [{ value: 'Festive 2025', count: 3 }, { value: 'Hidden Disney 2026', count: 40 }],
      setsTruncated: false,
      years: le ? [{ value: 2026, count: 24 }] : [{ value: 2026, count: 40 }, { value: 2025, count: 3 }],
      editions: [{ value: 'Limited Edition', count: 20 }, { value: 'limited_edition', count: 4 }, { value: 'Open Edition', count: 19 }],
    };
  });
}

// Since #986 every filter is on one Filters sheet; the set list opens from its Set row.
const openFilters = async () => { await fireEvent.press(screen.getByRole('button', { name: /^Filters/ })); };
const openSetList = async () => { await fireEvent.press(await screen.findByLabelText(/^Set, /)); };

beforeEach(() => {
  mockFilters = { query: '', setName: null, year: null, edition: null };
  mockLoadSetNames.mockClear();
});

describe('Browse catalogue filter choices narrow each other (#976)', () => {
  it('after Limited Edition, the set list offers only sets with LE pins, with counts', async () => {
    mockLoadFacets = serverFacets();
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    // Spellings of one edition are added together.
    expect(await screen.findByLabelText('Limited Edition, 24 pins')).toBeTruthy();
    expect(screen.getByLabelText('Open Edition, 19 pins')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Limited Edition, 24 pins'));

    await openSetList();
    expect(await screen.findByLabelText('Hidden Disney 2026, 24 pins')).toBeTruthy();
    expect(screen.getByText('Hidden Disney 2026')).toBeTruthy();
    expect(screen.getByText('24')).toBeTruthy(); // the visible count
    expect(screen.queryByText(/Festive 2025/)).toBeNull();
    expect(screen.queryByText(/Retired Set 1999/)).toBeNull();
    // Facets replace the 13k-name download.
    expect(mockLoadSetNames).not.toHaveBeenCalled();
  });

  it('the year row only lists years that still have pins', async () => {
    mockLoadFacets = serverFacets();
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    await fireEvent.press(await screen.findByLabelText('Limited Edition, 24 pins'));
    expect(await screen.findByLabelText('2026, 24 pins')).toBeTruthy();
    expect(screen.queryByText('2025')).toBeNull();
    expect(screen.queryByText('1960')).toBeNull();
  });

  it('keeps a picked choice visible so it can be changed', async () => {
    mockLoadFacets = serverFacets();
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    await openSetList();
    await fireEvent.press(await screen.findByLabelText('Festive 2025, 3 pins'));
    await fireEvent.press(await screen.findByLabelText('Limited Edition, 24 pins'));
    // Festive 2025 has no LE pins, but it is the current choice: still listed, with 0.
    await openSetList();
    expect(await screen.findByLabelText('Festive 2025, 0 pins')).toBeTruthy();
    expect(screen.getByLabelText('Hidden Disney 2026, 24 pins')).toBeTruthy();
    expect(screen.getByText('All sets')).toBeTruthy();
  });

  it('keeps the fixed lists when the server has no facets yet', async () => {
    mockLoadFacets = jest.fn(async () => null);
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    for (const l of ['Open Edition', 'Limited Edition', 'Limited Release', 'Mystery', 'Hidden Disney']) {
      expect(await screen.findByText(l)).toBeTruthy();
    }
    await fireEvent.press(screen.getByText('Limited Edition'));
    await openSetList();
    expect(await screen.findByText('Retired Set 1999')).toBeTruthy();
    expect(mockLoadSetNames).toHaveBeenCalled();
  });

  it('keeps the fixed lists when the facets request fails', async () => {
    mockLoadFacets = jest.fn(async () => { throw new Error('canceling statement due to statement timeout'); });
    await render(<BrowseCatalogueScreen />);
    await openFilters();
    // The fixed year list, without counts.
    expect(await screen.findByText(String(new Date().getFullYear()))).toBeTruthy();
    expect(screen.getByText(String(new Date().getFullYear() - 1))).toBeTruthy();
  });
});
