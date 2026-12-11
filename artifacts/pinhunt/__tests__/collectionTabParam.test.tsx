import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import CollectionScreen from '../app/(tabs)/collection';
jest.mock('@/hooks/useTileSoldValues', () => ({ useTileSoldValues: () => () => undefined }));
jest.mock('@/components/CollectionValueCard', () => ({ CollectionValueCard: () => null })); // value totals: collectionValueCard.test.tsx

const mockPush = jest.fn();
const mockSetParams = jest.fn((p: { tab?: string }) => { mockParams = { ...mockParams, ...p }; });
const mockCreateBoard = jest.fn(() => ({ id: 'b-new' }));
let mockParams: { tab?: string } = {};
let mockCollection: Record<string, { pinId: string; status: string; quantity: number; dateAdded: string }> = {};
let mockBoards: { id: string; name: string; pinIds: string[] }[] = [];
const mockPins = [
  { id: 'p1', title: 'Mickey', collection: 'Park Icons', characters: [] },
  { id: 'p2', title: 'Dumbo', collection: 'Park Icons', characters: [] },
  { id: 'p3', title: 'Castle', collection: 'Park Icons', characters: [] },
  { id: 'p4', title: 'Stitch', collection: 'Park Icons', characters: [] },
];
const mockEnsure = () => Promise.resolve();

jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ back: jest.fn(), push: mockPush, setParams: mockSetParams }),
}));
jest.mock('@/components/PhotoGapsCard', () => ({ PhotoGapsCard: () => null }));
jest.mock('@/context/ProfileContext', () => ({ useProfile: () => ({ profile: null }) }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: mockCollection, getEntry: (id: string) => mockCollection[id] }),
}));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({
    customBoards: mockBoards,
    createBoard: mockCreateBoard,
    getBoardPins: (b: { pinIds: string[] }) => mockPins.filter(p => b.pinIds.includes(p.id)),
  }),
}));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: mockPins, repository: null, ensurePins: mockEnsure, ensureCollections: mockEnsure }),
}));


beforeEach(async () => {
  jest.clearAllMocks();
  await require('@react-native-async-storage/async-storage').clear();
  mockParams = {};
  mockBoards = [];
  mockCollection = {
    p1: { pinId: 'p1', status: 'owned', quantity: 1, dateAdded: '2026-10-01' },
    p2: { pinId: 'p2', status: 'for_trade', quantity: 1, dateAdded: '2026-10-02' },
    p3: { pinId: 'p3', status: 'wanted', quantity: 1, dateAdded: '2026-10-03' },
  };
});

const isSelected = (name: string) => screen.getByRole('tab', { name }).props.accessibilityState?.selected === true;

describe('Collection tab param from Home tiles (UXR-09)', () => {
  it.each([
    ['iso', 'ISO'],
    ['traders', 'For Trade'],
  ])('"%s" lands on its tab, clears the param, and works again after switching to Boards', async (tab, label) => {
    mockParams = { tab };
    const view = await render(<CollectionScreen />);
    expect(isSelected(label)).toBe(true);
    expect(mockSetParams).toHaveBeenCalledWith({ tab: undefined });
    expect(mockParams.tab).toBeUndefined();

    await fireEvent.press(screen.getByRole('tab', { name: 'Boards' }));
    expect(isSelected('Boards')).toBe(true);

    // Back on Home, tap the same tile again: the param is a fresh "tab" value.
    mockParams = { tab };
    await view.rerender(<CollectionScreen />);
    expect(isSelected(label)).toBe(true);
  }, 20_000);

  it('"all" (Total pins) opens All pins both times', async () => {
    mockParams = { tab: 'all' };
    const view = await render(<CollectionScreen />);
    expect(mockSetParams).toHaveBeenCalledWith({ tab: undefined });
    expect(screen.getByRole('button', { name: 'Back to boards' })).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Back to boards' }));
    expect(screen.queryByRole('button', { name: 'Back to boards' })).toBeNull();

    mockParams = { tab: 'all' };
    await view.rerender(<CollectionScreen />);
    expect(screen.getByRole('button', { name: 'Back to boards' })).toBeTruthy();
  }, 20_000);
});
