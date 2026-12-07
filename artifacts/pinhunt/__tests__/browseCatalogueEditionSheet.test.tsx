import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// CAT-F3: the Edition choices are a fixed, labelled list (on the Filters sheet since #986).
let mockRows: Array<{ id: string; title: string; setName: string; edition?: string }> = [];
const mockIndex = { get rows() { return mockRows; }, loading: false, error: null, refresh: () => Promise.resolve() };

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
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

const LABELS = ['Open Edition', 'Limited Edition', 'Limited Release', 'Mystery', 'Hidden Disney'];

describe('Browse catalogue Edition sheet (CAT-F3)', () => {
  it('shows the same options whatever rows have loaded, with no raw values', async () => {
    mockRows = [{ id: 'p1', title: 'A', setName: 'S' }];
    const { rerender } = await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByText('Filters'));
    for (const l of LABELS) expect((await screen.findAllByText(l)).length).toBeGreaterThan(0);

    mockRows = [
      { id: 'p1', title: 'A', setName: 'S', edition: 'limited_edition' },
      { id: 'p2', title: 'B', setName: 'S', edition: 'LE 500' },
      { id: 'p3', title: 'C', setName: 'S', edition: 'Chaser' },
    ];
    await rerender(<BrowseCatalogueScreen />);
    for (const l of LABELS) expect(screen.getAllByText(l).length).toBeGreaterThan(0);
    expect(screen.queryByText('limited_edition')).toBeNull();
    expect(screen.queryByText('Chaser')).toBeNull();
    expect(screen.queryByText('LE 500')).toBeNull();
  });
});
