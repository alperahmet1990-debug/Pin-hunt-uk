import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import BrowseCatalogueScreen from '../app/browse-catalogue';

// Browse Catalogue with no results (#977): with filters on, name them and
// remove each in one tap; offer to add a pin only for a search with no filters.

const mockPush = jest.fn();
const mockIndex = { rows: [] as unknown[], total: 0, catalogueTotal: 118422, loading: false, error: null, refresh: () => Promise.resolve(), loadSetNames: () => Promise.resolve([]) };

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn(), hide: jest.fn() }) }));
jest.mock('@/hooks/useCatalogueBrowseIndex', () => ({ useCatalogueBrowseIndex: () => mockIndex }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {}, setStatuses: jest.fn() }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({ useCoverageFor: () => ({ rows: [] }) }));
jest.mock('@/hooks/useOwnedPins', () => ({ useOwnedPins: () => ({ pins: [], ids: [] }) }));
jest.mock('@/context/BoardsContext', () => ({ useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinsToBoard: jest.fn() }) }));

beforeEach(() => jest.clearAllMocks());

describe('Browse Catalogue: no results (#977)', () => {
  it('with filters on, names each one with a remove button and does not offer to add a pin', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByText('Filters'));
    await fireEvent.press(await screen.findByText('Limited Edition'));
    await fireEvent(screen.getByRole('switch', { name: 'Hide pins I have' }), 'valueChange', true);
    await fireEvent.press(screen.getByTestId('filters-apply'));

    expect(screen.getByText('No pins with these filters')).toBeTruthy();
    expect(screen.queryByText(/Can.t find it\?/)).toBeNull();
    expect(screen.getByText('Show pins I have')).toBeTruthy();

    await fireEvent.press(screen.getByText('Remove Limited Edition'));
    expect(screen.queryByText('Remove Limited Edition')).toBeNull();
    expect(screen.queryByLabelText('Remove filter Limited Edition')).toBeNull();
  }, 20_000);

  it('a search with no filters offers to add the pin', async () => {
    await render(<BrowseCatalogueScreen />);
    // The search box opens the full-screen search (#987); the Search key goes back to the list.
    await fireEvent.press(screen.getByTestId('catalogue-search-open'));
    await fireEvent.changeText(screen.getByTestId('catalogue-search-input'), 'Moana sunset');
    await fireEvent(screen.getByTestId('catalogue-search-input'), 'submitEditing');
    expect(screen.getByText('No pins match "Moana sunset"')).toBeTruthy();
    await fireEvent.press(screen.getByText(/Can.t find it\?/));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/add-pin', params: { name: 'Moana sunset' } });
  });

  it('"Hide pins I have" is an on/off switch on the Filters sheet, shown as a chip once on', async () => {
    await render(<BrowseCatalogueScreen />);
    await fireEvent.press(screen.getByText('Filters'));
    const toggle = await screen.findByRole('switch', { name: 'Hide pins I have' });
    expect(toggle.props.value).toBe(false);
    await fireEvent(toggle, 'valueChange', true);
    expect(screen.getByRole('switch', { name: 'Hide pins I have' }).props.value).toBe(true);
    await fireEvent.press(screen.getByTestId('filters-apply'));
    expect(screen.getByLabelText('Remove filter Hide pins I have')).toBeTruthy();
  });
});
