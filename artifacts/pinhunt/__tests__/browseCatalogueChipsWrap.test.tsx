import React from 'react';
import { StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// #756: filter chips wrap so none sits off-screen inside a horizontal ScrollView.
const mockIndex = { rows: [{ id: 'p1', title: 'Mickey', setName: 'Classics 2024' }], loading: false, error: null, refresh: () => Promise.resolve() };

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({}),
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

describe('Browse catalogue filter chips (#756)', () => {
  it('renders the Filters button in a wrapping row, not a horizontal ScrollView', async () => {
    await render(<BrowseCatalogueScreen />);
    const row = screen.getByTestId('filter-chips');
    const style = StyleSheet.flatten(row.props.style);
    expect(style.flexWrap).toBe('wrap');
    expect(row.props.horizontal).toBeFalsy();
    expect(screen.getByText('Filters')).toBeTruthy();
    // no ancestor of the chips is a horizontal scroll view
    let node: any = screen.getByText('Filters').parent;
    while (node) {
      expect(node.props?.horizontal).not.toBe(true);
      node = node.parent;
    }
  });

  it('tapping Filters opens one sheet with every filter (#986)', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByText('Filters'));
    for (const label of ['Edition', 'Year', 'Set', 'Hide pins I have']) {
      expect(await screen.findByText(label)).toBeTruthy();
    }
  });
});
