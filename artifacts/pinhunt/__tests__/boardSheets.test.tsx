import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import BoardDetailScreen from '../app/board/[id]';

const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockCanGoBack = true;
const mockRename = jest.fn();
const mockDelete = jest.fn();
const mockRemovePin = jest.fn();
const mockBoard = { id: 'b1', name: 'Favourites', pinIds: ['p1'], createdAt: '', isCustom: true };
const mockPins = [{ id: 'p1', title: 'Mickey', collection: 'Park Icons', characters: [] }];
const mockBoards = [mockBoard, { id: 'b2', name: 'Trade Bait ', pinIds: [], createdAt: '', isCustom: true }];

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: require('react-native').View,
}));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ id: 'b1' }),
  useRouter: () => ({ back: mockBack, push: jest.fn(), replace: mockReplace, canGoBack: () => mockCanGoBack }),
  Stack: { Screen: () => null },
}));
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), notificationAsync: jest.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock('@/hooks/useMarketValue', () => ({ useLatestMarketValue: () => null, formatLatestValue: () => '' }));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({
    customBoards: mockBoards,
    getBoardById: () => mockBoard,
    getBoardPins: () => mockPins,
    addPinToBoard: jest.fn(),
    removePinFromBoard: mockRemovePin,
    deleteBoard: mockDelete,
    setBoardThumbnail: jest.fn(),
    renameBoard: mockRename,
  }),
}));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {}, getEntry: () => undefined }) }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: mockPins }) }));

/** True when the element sits inside the shared Sheet's keyboard handling (#47). */
function insideKeyboardAvoidingView(el: { parent: unknown }): boolean {
  for (let n = el.parent as { props?: { testID?: string }; parent: unknown } | null; n; n = n.parent as typeof n) {
    if (n.props?.testID === 'keyboard-avoiding-view') return true;
  }
  return false;
}

beforeEach(() => { jest.clearAllMocks(); mockCanGoBack = true; });

describe('Board detail: options, rename and delete (UX-041)', () => {
  it('renames through the options sheet and the rename sheet', async () => {
    await render(<BoardDetailScreen />);
    await fireEvent.press(screen.getByLabelText('Board options'));
    expect(screen.getByRole('header', { name: 'Board options' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /Rename Board/ }));
    expect(screen.getByRole('header', { name: 'Rename board' })).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Board name'), 'Swaps');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(mockRename).toHaveBeenCalledWith('b1', 'Swaps');
  }, 20_000);

  it('will not rename to the name of another board, ignoring case and spaces', async () => {
    await render(<BoardDetailScreen />);
    await fireEvent.press(screen.getByLabelText('Board options'));
    await fireEvent.press(screen.getByRole('button', { name: /Rename Board/ }));
    await fireEvent.changeText(screen.getByLabelText('Board name'), '  trade bait');
    expect(screen.getByRole('alert')).toHaveTextContent('You already have a board called “Trade Bait”.');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(mockRename).not.toHaveBeenCalled();
    // Its own name (a case change) is fine.
    await fireEvent.changeText(screen.getByLabelText('Board name'), 'FAVOURITES');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByLabelText('Board name').props.maxLength).toBe(80);
  });

  it('Delete asks first in an in-app dialog; Cancel deletes nothing', async () => {
    await render(<BoardDetailScreen />);
    await fireEvent.press(screen.getByLabelText('Board options'));
    await fireEvent.press(screen.getByRole('button', { name: /Delete Board/ }));
    expect(screen.getByRole('header', { name: 'Delete Board?' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('confirming Delete deletes the board and goes back', async () => {
    await render(<BoardDetailScreen />);
    await fireEvent.press(screen.getByLabelText('Board options'));
    await fireEvent.press(screen.getByRole('button', { name: /Delete Board/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(mockDelete).toHaveBeenCalledWith('b1');
    expect(mockBack).toHaveBeenCalled();
  });

  it('opened from a link with no history, deleting goes to the Collection', async () => {
    mockCanGoBack = false;
    await render(<BoardDetailScreen />);
    await fireEvent.press(screen.getByLabelText('Board options'));
    await fireEvent.press(screen.getByRole('button', { name: /Delete Board/ }));
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/collection');
  });

  it('keeps the board name field above the keyboard (B-P1-21)', async () => {
    await render(<BoardDetailScreen />);
    await fireEvent.press(screen.getByLabelText('Board options'));
    await fireEvent.press(screen.getByRole('button', { name: /Rename Board/ }));
    expect(insideKeyboardAvoidingView(screen.getByLabelText('Board name'))).toBe(true);
  });
});
