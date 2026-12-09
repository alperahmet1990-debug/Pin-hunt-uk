import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// Add from catalogue: full-screen search with recent searches and grouped
// suggestions (#987).

const mockPush = jest.fn();
const MOCK_VILLAINS = 'Disney Villains Framed Portrait Mystery Collection';
const mockPin = (n: number, title: string, setName: string, allCharacters: string) => ({
  id: `PHUK-${String(n).padStart(8, '0')}`, title, setName, allCharacters, releaseYear: 2024,
});
// What the server finds for each search (best match first).
const mockResults: Record<string, ReturnType<typeof mockPin>[]> = {
  villains: [
    mockPin(1, 'Maleficent', MOCK_VILLAINS, 'Maleficent'),
    mockPin(2, 'Ursula', MOCK_VILLAINS, 'Ursula'),
    mockPin(3, 'Hades', MOCK_VILLAINS, 'Hades'),
    mockPin(4, 'Jafar', MOCK_VILLAINS, 'Jafar'),
    mockPin(5, 'Evil Queen', MOCK_VILLAINS, 'Evil Queen'),
    mockPin(6, 'Scar', MOCK_VILLAINS, 'Scar'),
    mockPin(7, 'Villains Cruella', 'Villains Pin Trading', 'Cruella de Vil'),
  ],
  mouse: [
    mockPin(20, 'Classic Mickey', 'Mice 2021', 'Mickey Mouse'),
    mockPin(21, 'Classic Minnie', 'Mice 2021', 'Minnie Mouse'),
    mockPin(22, 'Mickey and Minnie', 'Mice 2021', 'Mickey Mouse, Minnie Mouse'),
    mockPin(23, 'Mortimer', 'Mice 2021', 'Mortimer Mouse'),
    mockPin(24, 'Mickey Again', 'Mice 2021', 'Mickey Mouse'),
    mockPin(25, 'Great Mouse Detective', 'Mice 2021', 'Basil'),
    mockPin(26, 'Mouse Ears', 'Mice 2021', 'Mouse Ears Guy'),
  ],
  mickey: [
    mockPin(10, 'Mickey Classic', 'Hidden Mickey 2020', 'Mickey Mouse'),
    mockPin(11, 'Mickey and Minnie', 'Hidden Mickey 2020', 'Mickey Mouse, Minnie Mouse'),
    mockPin(12, 'Mickey Steamboat', 'Mickey Through the Years', 'Mickey Mouse'),
  ],
};
let mockFilters: { query: string; setName: string | null } = { query: '', setName: null };
jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({
  useCatalogueBrowseIndex: (f: { query: string; setName: string | null }) => {
    mockFilters = f;
    const rows = mockResults[f.query.trim().toLowerCase()] ?? [];
    return {
      rows, total: rows.length * 10, catalogueTotal: 118422, loading: false, error: null,
      refresh: () => Promise.resolve(), loadSetNames: () => Promise.resolve([]),
      loadFacets: () => Promise.resolve({
        sets: [
          { value: MOCK_VILLAINS, count: 12 },
          { value: 'Villains Pin Trading', count: 40 },
          { value: 'Disney Villains Hats', count: 6 },
          { value: 'Disney Villains Sketch', count: 8 },
          { value: 'Hidden Mickey 2020', count: 30 },
          { value: 'Mickey Through the Years', count: 25 },
        ],
        sets_truncated: false, years: [], editions: [],
      }),
    };
  },
}));
jest.mock('@/hooks/useOwnedPins', () => ({
  useOwnedPins: () => ({
    pins: [{ pin: { collection: MOCK_VILLAINS }, status: 'owned' }, { pin: { collection: MOCK_VILLAINS }, status: 'for_trade' }],
    ids: [],
  }),
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ mode: 'add' }),
  Stack: { Screen: () => null },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn(), hide: jest.fn() }) }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {}, setStatuses: jest.fn() }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/context/BoardsContext', () => ({ useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinsToBoard: jest.fn() }) }));

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.clear();
});

async function openAndType(text: string) {
  await render(<BrowseCatalogueScreen />);
  await fireEvent.press(screen.getByTestId('catalogue-search-open'));
  await fireEvent.changeText(screen.getByTestId('catalogue-search-input'), text);
  // The list searches after a pause in typing (300 ms).
  await waitFor(() => expect(screen.queryByTestId('catalogue-search-see-all')).toBeTruthy(), { timeout: 2000 });
}

describe('Catalogue full-screen search (#987)', () => {
  it('opens full screen with recent searches, which can be cleared', async () => {
    await AsyncStorage.setItem('recent_catalogue_searches', JSON.stringify(['hidden mickey', 'stitch']));
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByTestId('catalogue-search-open'));
    expect(await screen.findByText('Recent searches')).toBeTruthy();
    expect(screen.getByLabelText('Search hidden mickey')).toBeTruthy();
    expect(screen.getByLabelText('Search stitch')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Clear recent searches'));
    expect(screen.queryByText('Recent searches')).toBeNull();
    expect(screen.getByText(/Your recent searches will show here/)).toBeTruthy();
    await waitFor(async () => expect(await AsyncStorage.getItem('recent_catalogue_searches')).toBeNull());
  });

  it('tapping a recent search searches for it', async () => {
    await AsyncStorage.setItem('recent_catalogue_searches', JSON.stringify(['mickey']));
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByTestId('catalogue-search-open'));
    await fireEvent.press(await screen.findByLabelText('Search mickey'));
    expect(screen.getByTestId('catalogue-search-input').props.value).toBe('mickey');
    await waitFor(() => expect(screen.getByLabelText('Pin Mickey Classic')).toBeTruthy(), { timeout: 2000 });
  });

  it('typing shows up to 3 sets, 3 characters and 5 pins under headings', async () => {
    await openAndType('villains');
    for (const h of ['Sets', 'Pins']) expect(screen.getByRole('header', { name: h })).toBeTruthy();
    expect(screen.queryByRole('header', { name: 'Characters' })).toBeNull();
    // Sets: by name, best match first, at most 3, with "You have X of Y".
    const sets = screen.getAllByLabelText(/^Set /);
    expect(sets).toHaveLength(3);
    expect(screen.getByLabelText(`Set ${MOCK_VILLAINS}, You have 2 of 12`)).toBeTruthy();
    expect(screen.getByLabelText('Set Villains Pin Trading, 40 pins')).toBeTruthy();
    // Characters: only names matching what was typed ("Cruella de Vil" is not "villains").
    expect(screen.queryAllByLabelText(/^Character /)).toHaveLength(0);
    // Pins: the server's first 5, in its order.
    expect(screen.getAllByLabelText(/^Pin /).map(e => e.props.accessibilityLabel))
      .toEqual(['Pin Maleficent', 'Pin Ursula', 'Pin Hades', 'Pin Jafar', 'Pin Evil Queen']);
    expect(within(screen.getByTestId('catalogue-search-see-all')).getByText('See all 70 pins')).toBeTruthy();
  });

  it('characters: matching names, most pins first, at most 3', async () => {
    await openAndType('mouse');
    expect(screen.getByRole('header', { name: 'Characters' })).toBeTruthy();
    // Mickey Mouse (3 pins), Minnie Mouse (2), then Mortimer Mouse (1, first by name); Mouse Ears Guy cut at 3; Basil never.
    expect(screen.getAllByLabelText(/^Character /).map(e => e.props.accessibilityLabel)).toEqual([
      'Character Mickey Mouse', 'Character Minnie Mouse', 'Character Mortimer Mouse',
    ]);
  });

  it('sets match by name', async () => {
    await openAndType('mickey');
    expect(screen.getAllByLabelText(/^Character /).map(e => e.props.accessibilityLabel)).toEqual(['Character Mickey Mouse']);
    expect(screen.getAllByLabelText(/^Set /).map(e => e.props.accessibilityLabel)).toEqual([
      'Set Hidden Mickey 2020, 30 pins', 'Set Mickey Through the Years, 25 pins',
    ]);
  });

  it('tapping a set opens the list filtered to that set, with the search cleared', async () => {
    await openAndType('villains');
    await fireEvent.press(screen.getByLabelText(`Set ${MOCK_VILLAINS}, You have 2 of 12`));
    expect(screen.queryByTestId('catalogue-search-input')).toBeNull();
    expect(screen.getByLabelText(`Remove filter Set: ${MOCK_VILLAINS}`)).toBeTruthy();
    expect(screen.getByLabelText('Search pins, sets or Pin & Pop ID')).toBeTruthy();
    await waitFor(() => expect(mockFilters).toMatchObject({ query: '', setName: MOCK_VILLAINS }), { timeout: 2000 });
    expect(JSON.parse((await AsyncStorage.getItem('recent_catalogue_searches'))!)).toEqual([MOCK_VILLAINS]);
  });

  it('tapping a character searches for that character', async () => {
    await openAndType('mickey');
    await fireEvent.press(screen.getByLabelText('Character Mickey Mouse'));
    expect(screen.queryByTestId('catalogue-search-input')).toBeNull();
    expect(screen.getByLabelText('Search: Mickey Mouse. Tap to change')).toBeTruthy();
  });

  it('"See all" goes back to the list with the search, and remembers it', async () => {
    await openAndType('villains');
    await fireEvent.press(screen.getByTestId('catalogue-search-see-all'));
    expect(screen.queryByTestId('catalogue-search-input')).toBeNull();
    expect(screen.getByLabelText('Search: villains. Tap to change')).toBeTruthy();
    expect(JSON.parse((await AsyncStorage.getItem('recent_catalogue_searches'))!)).toEqual(['villains']);
  });

  it('tapping a pin opens it', async () => {
    await openAndType('villains');
    await fireEvent.press(screen.getByLabelText('Pin Ursula'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/pin/[id]', params: { id: 'PHUK-00000002' } });
  });

  it('no results says so and suggests fewer words', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByTestId('catalogue-search-open'));
    await fireEvent.changeText(screen.getByTestId('catalogue-search-input'), 'moana sunset rose');
    expect(await screen.findByText('No pins match “moana sunset rose”', undefined, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByText(/Try fewer words/)).toBeTruthy();
  });

  it('Cancel puts back the search there was before', async () => {
    await openAndType('mickey');
    await fireEvent.press(screen.getByTestId('catalogue-search-see-all'));
    await fireEvent.press(screen.getByTestId('catalogue-search-open'));
    await fireEvent.changeText(screen.getByTestId('catalogue-search-input'), 'villains');
    await fireEvent.press(screen.getByLabelText('Cancel'));
    expect(screen.getByLabelText('Search: mickey. Tap to change')).toBeTruthy();
    await act(async () => { await new Promise(r => setTimeout(r, 350)); });
    expect(mockFilters.query).toBe('mickey');
  });

  it('the clear button on the list removes the search', async () => {
    await openAndType('mickey');
    await fireEvent.press(screen.getByTestId('catalogue-search-see-all'));
    await fireEvent.press(screen.getByLabelText('Clear search'));
    expect(screen.getByLabelText('Search pins, sets or Pin & Pop ID')).toBeTruthy();
  });
});
