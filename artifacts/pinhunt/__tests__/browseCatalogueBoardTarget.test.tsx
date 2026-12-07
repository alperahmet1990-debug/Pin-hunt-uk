import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// A board's Add Pins → Search the catalogue (#973): Browse Catalogue opened
// with `board=<id>` adds the selection straight onto that board.

const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockCanGoBack = true;
const mockToast = jest.fn();
const mockAddPinsToBoard = jest.fn();
let mockCollection: Record<string, { pinId: string; status: string; quantity: number }> = {};
const mockSetStatuses = jest.fn((ids: string[], status: string) => {
  mockCollection = { ...mockCollection };
  for (const id of ids) mockCollection[id] = { pinId: id, status, quantity: 1 };
});
let mockParams: Record<string, string> = {};
const mockRows = [
  { id: 'p1', title: 'Mickey Classic', setName: 'Classics 2024' },
  { id: 'p2', title: 'Minnie Bow', setName: 'Classics 2024' },
  { id: 'p3', title: 'Dumbo', setName: 'Park Icons' },
];
const mockIndex = { rows: mockRows, loading: false, error: null, refresh: () => Promise.resolve() };
const mockBoards = [{ id: 'b1', name: 'Hidden Disney', pinIds: [], createdAt: '', isCustom: true }];

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockBack, canGoBack: () => mockCanGoBack, replace: mockReplace }),
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: mockToast, hide: jest.fn() }) }));
jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({ useCatalogueBrowseIndex: () => mockIndex }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: mockCollection, setStatuses: mockSetStatuses }),
}));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({ customBoards: mockBoards, createBoard: jest.fn(), addPinsToBoard: mockAddPinsToBoard }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockCollection = {};
  mockParams = {};
  mockCanGoBack = true;
});

describe('Browse Catalogue for a board (#973)', () => {
  it('adds the selection to that board as owned, then goes back to it', async () => {
    mockParams = { board: 'b1' };
    const view = await render(<BrowseCatalogueScreen />);
    expect(screen.getByRole('header', { name: 'Add to board' })).toBeTruthy();
    expect(screen.getByText(/Tap pins to add them to Hidden Disney/)).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Dumbo'));
    // Only the one action: no ISO, For Trade or Board picker.
    expect(screen.queryByRole('button', { name: /For Trade/ })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /Add to Hidden Disney/ }));
    expect(mockSetStatuses).toHaveBeenCalledWith(['p3'], 'owned');

    // The collection commits on the next render; then the pins go on the board.
    await act(async () => { view.rerender(<BrowseCatalogueScreen />); });
    expect(mockAddPinsToBoard).toHaveBeenCalledWith('b1', ['p3']);
    expect(mockToast).toHaveBeenCalledWith({ message: 'Added to Hidden Disney · 1 new to your collection' });
    expect(mockBack).toHaveBeenCalled();
  }, 20_000);

  it('an unknown board falls back to the normal Catalogue', async () => {
    mockParams = { board: 'gone' };
    await render(<BrowseCatalogueScreen />);
    expect(screen.getByRole('header', { name: 'Catalogue' })).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Dumbo'));
    expect(screen.getByRole('button', { name: /Add to Collection/ })).toBeTruthy();
  });

  it('with no screen to go back to, opens the board instead', async () => {
    mockParams = { board: 'b1' };
    mockCanGoBack = false;
    const view = await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByLabelText('Dumbo'));
    await fireEvent.press(screen.getByRole('button', { name: /Add to Hidden Disney/ }));
    await act(async () => { view.rerender(<BrowseCatalogueScreen />); });
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith({ pathname: '/board/[id]', params: { id: 'b1' } });
  });
});
