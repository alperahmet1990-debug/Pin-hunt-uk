import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// #671: a set header in Browse opens the set page; Select all stays separate.
const mockPush = jest.fn();
const mockRows = [
  { id: 'p1', title: 'Mickey Classic', setName: 'Classics 2024' },
  { id: 'p2', title: 'Minnie Bow', setName: 'Classics 2024' },
];
const mockIndex = { rows: mockRows, loading: false, error: null, refresh: () => Promise.resolve() };

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({ mode: 'add' }),
  Stack: { Screen: () => null },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn(), hide: jest.fn() }) }));
jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({ useCatalogueBrowseIndex: () => mockIndex }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: {}, setStatuses: jest.fn() }),
}));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinsToBoard: jest.fn() }),
}));

describe('Browse catalogue set header (#671)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('pressing the set title opens the set page', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Open set Classics 2024' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/set/[collection]', params: { collection: 'Classics 2024' } });
  });

  it('Select all selects without navigating', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Select all in Classics 2024' }));
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.getByText('2 selected')).toBeTruthy();
  });
});
