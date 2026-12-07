import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// The Maker filter: Disney, Loungefly, BoxLunch, PALM, … sent with the search.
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
const mockFilters: Array<Record<string, unknown>> = [];
jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({
  useCatalogueBrowseIndex: (f: Record<string, unknown>) => { mockFilters.push(f); return mockIndex; },
}));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: {}, setStatuses: jest.fn() }),
}));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinsToBoard: jest.fn() }),
}));

describe('Browse catalogue Maker filter', () => {
  it('lists the makers and filters by the one picked', async () => {
    mockRows = [{ id: 'p1', title: 'A', setName: 'S' }];
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByText('Maker'));
    for (const l of ['Disney (parks & stores)', 'Loungefly', 'BoxLunch', 'PALM (Pink a la Mode)']) {
      expect(screen.getAllByText(l).length).toBeGreaterThan(0);
    }
    await fireEvent.press(screen.getByText('PALM (Pink a la Mode)'));
    await waitFor(() => expect(mockFilters[mockFilters.length - 1]).toMatchObject({ maker: 'palm' }));
    // The chip now names the maker, and Clear filters resets it.
    expect(screen.getByText('PALM (Pink a la Mode)')).toBeTruthy();
    await fireEvent.press(screen.getByText('Clear filters'));
    await waitFor(() => expect(mockFilters[mockFilters.length - 1]).toMatchObject({ maker: null }));
  });
});
