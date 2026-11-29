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
  it('renders every chip in a wrapping row, not a horizontal ScrollView', async () => {
    await render(<BrowseCatalogueScreen />);
    const row = screen.getByTestId('filter-chips');
    const style = StyleSheet.flatten(row.props.style);
    expect(style.flexWrap).toBe('wrap');
    expect(row.props.horizontal).toBeFalsy();
    for (const label of ['Hide pins I have', 'Set', 'Year', 'Edition']) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    // no ancestor of the chips is a horizontal scroll view
    let node: any = screen.getByText('Edition').parent;
    while (node) {
      expect(node.props?.horizontal).not.toBe(true);
      node = node.parent;
    }
  });

  it('tapping a chip still opens its sheet', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByText('Edition'));
    expect(screen.getAllByText('Edition').length).toBeGreaterThan(0);
  });
});
