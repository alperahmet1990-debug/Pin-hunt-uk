import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import BoardDetailScreen from '../app/board/[id]';

const mockPush = jest.fn();
const mockPin = { id: 'p1', title: 'Mickey', collection: 'Park Icons', characters: [], releaseYear: 2022 };
const mockBoard = { id: 'b1', name: 'New board', pinIds: [] as string[], createdAt: '', isCustom: true };
let mockBoardPins: unknown[] = [];
let mockCollection: Record<string, unknown> = {};

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: require('react-native').View,
}));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'b1' }),
  useRouter: () => ({ back: jest.fn(), push: mockPush }),
  Stack: { Screen: () => null },
}));
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), notificationAsync: jest.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock('@/hooks/useMarketValue', () => ({ useLatestMarketValue: () => null, formatLatestValue: () => '' }));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({
    getBoardById: () => mockBoard,
    getBoardPins: () => mockBoardPins,
    addPinToBoard: jest.fn(),
    removePinFromBoard: jest.fn(),
    removePinsFromBoard: jest.fn(),
    addPinsToBoard: jest.fn(),
    customBoards: [],
    deleteBoard: jest.fn(),
    setBoardThumbnail: jest.fn(),
    renameBoard: jest.fn(),
  }),
}));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: mockCollection, getEntry: () => undefined, setStatuses: jest.fn(), restoreEntries: jest.fn() }),
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn(), hide: jest.fn() }) }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: [mockPin] }) }));

const openAddPins = async () => {
  await render(<BoardDetailScreen />);
  await fireEvent.press((await screen.findAllByText('Add Pins'))[0]);
};

describe('Add Pins on a board: from my collection, or search the catalogue (#391, #973)', () => {
  beforeEach(() => { jest.clearAllMocks(); mockBoard.pinIds = []; mockBoardPins = []; });

  it('offers the catalogue to a collector with no pins, set to this board', async () => {
    mockCollection = {};
    await openAddPins();
    expect(screen.getByText('FROM MY COLLECTION')).toBeTruthy();
    expect(screen.getByText(/No pins marked owned yet/)).toBeTruthy();
    expect(screen.queryByText(/already on this board/)).toBeNull();
    await fireEvent.press(screen.getByTestId('add-pins-catalogue'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/browse-catalogue', params: { board: 'b1' } });
  });

  it('does not count ISO pins as pins they own', async () => {
    mockCollection = { p1: { pinId: 'p1', status: 'wanted', quantity: 1 } };
    await openAddPins();
    expect(await screen.findByText(/No pins marked owned yet/)).toBeTruthy();
  });

  it('offers both: the catalogue and the owned pins', async () => {
    mockCollection = { p1: { pinId: 'p1', status: 'owned', quantity: 1 } };
    await openAddPins();
    expect(screen.queryByText(/No pins marked owned yet/)).toBeNull();
    expect(screen.getByText('Search the catalogue')).toBeTruthy();
    expect(screen.getByText('FROM MY COLLECTION')).toBeTruthy();
    expect(screen.getByText('Mickey')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('add-pins-catalogue'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/browse-catalogue', params: { board: 'b1' } });
  });

  it('says when every owned pin is already on the board, and still offers the catalogue', async () => {
    mockCollection = { p1: { pinId: 'p1', status: 'owned', quantity: 1 } };
    mockBoard.pinIds = ['p1'];
    mockBoardPins = [mockPin];
    await render(<BoardDetailScreen />);
    await fireEvent.press((await screen.findAllByText('Add Pins'))[0]);
    expect(await screen.findByText('All your owned pins are already on this board.')).toBeTruthy();
    expect(screen.getByTestId('add-pins-catalogue')).toBeTruthy();
  });
});
