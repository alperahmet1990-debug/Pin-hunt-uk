import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';
import { setScanPick } from '../utils/scanPickHandoff';

// "Scan a pin" in the catalogue's search box (#988): opens the scanner; a
// confirmed match comes back shown and selected; closing it changes nothing.

const mockPush = jest.fn();
const mockToast = jest.fn();
const mockPin = (id: string, title: string, setName: string) => ({ id, title, setName, releaseYear: 2024 });
const mockResults: Record<string, ReturnType<typeof mockPin>[]> = {
  '': [mockPin('p1', 'Castle Fireworks', 'Park Icons'), mockPin('p9', 'Hades', 'Villains')],
  'dumbo blue sky': [mockPin('p2', 'Dumbo Blue Sky', 'Park Icons')],
  'castle fireworks': [mockPin('p1', 'Castle Fireworks', 'Park Icons')],
};
let mockFilters: { query: string; setName: string | null } = { query: '', setName: null };
let mockCollection: Record<string, { status: string }> = {};
let mockLoading = false;
jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({
  useCatalogueBrowseIndex: (f: { query: string; setName: string | null }) => {
    mockFilters = f;
    const rows = mockLoading ? [] : (mockResults[f.query.trim().toLowerCase()] ?? [])
      .filter(r => !f.setName || r.setName === f.setName);
    return {
      rows, total: rows.length, catalogueTotal: 118422, loading: mockLoading, error: null,
      refresh: () => Promise.resolve(), loadSetNames: () => Promise.resolve([]),
      loadFacets: () => Promise.resolve({ sets: [], sets_truncated: false, years: [], editions: [] }),
    };
  },
}));
jest.mock('@/hooks/useOwnedPins', () => ({ useOwnedPins: () => ({ pins: [], ids: [] }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ mode: 'add' }),
  Stack: { Screen: () => null },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: mockToast, hide: jest.fn() }) }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: mockCollection, setStatuses: jest.fn() }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/context/BoardsContext', () => ({ useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinsToBoard: jest.fn() }) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockCollection = {};
  mockLoading = false;
});

describe('Scan a pin from the catalogue search box (#988)', () => {
  it('opens while the first page loads, then shows the list (the same hooks on every render)', async () => {
    mockLoading = true;
    const view = await render(<BrowseCatalogueScreen />);
    expect(screen.queryByRole('button', { name: 'Scan a pin' })).toBeNull();
    mockLoading = false;
    await view.rerender(<BrowseCatalogueScreen />);
    expect(screen.getByRole('button', { name: 'Scan a pin' })).toBeTruthy();
  });

  it('the camera in the search box opens the scanner', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Scan a pin' }));
    expect(mockPush).toHaveBeenCalledWith('/scan-pick');
  });

  it('a confirmed match comes back searched by name and selected', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Scan a pin' }));
    await act(async () => { setScanPick({ id: 'p2', title: 'Dumbo Blue Sky' }); });
    expect(screen.getByLabelText('Search: Dumbo Blue Sky. Tap to change')).toBeTruthy();
    await waitFor(() => expect(mockFilters).toMatchObject({ query: 'Dumbo Blue Sky', setName: null }), { timeout: 2000 });
    expect(await screen.findByText('1 selected')).toBeTruthy();
    expect(mockToast).toHaveBeenCalledWith({ message: 'Selected Dumbo Blue Sky' });
  });

  it("a pin already owned is shown but not selected, and says so", async () => {
    mockCollection = { p1: { status: 'owned' } };
    await render(<BrowseCatalogueScreen />);
    await act(async () => { setScanPick({ id: 'p1', title: 'Castle Fireworks' }); });
    expect(screen.getByLabelText('Search: Castle Fireworks. Tap to change')).toBeTruthy();
    expect(screen.queryByText('1 selected')).toBeNull();
    expect(mockToast).toHaveBeenCalledWith({ message: 'You already have Castle Fireworks' });
  });

  it('closing the scanner without a match leaves the search and selection as they were', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByLabelText('Castle Fireworks'));
    expect(screen.getByText('1 selected')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Scan a pin' }));
    // The scanner closes with nothing handed back.
    expect(screen.getByText('1 selected')).toBeTruthy();
    expect(screen.getByLabelText('Search pins, sets or Pin & Pop ID')).toBeTruthy();
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('a pick waiting from before the list opened is shown once it does, and only once', async () => {
    await act(async () => { setScanPick({ id: 'p2', title: 'Dumbo Blue Sky' }); });
    const first = await render(<BrowseCatalogueScreen />);
    expect(screen.getByLabelText('Search: Dumbo Blue Sky. Tap to change')).toBeTruthy();
    await first.unmount();
    await render(<BrowseCatalogueScreen />);
    expect(screen.getByLabelText('Search pins, sets or Pin & Pop ID')).toBeTruthy();
  });
});
