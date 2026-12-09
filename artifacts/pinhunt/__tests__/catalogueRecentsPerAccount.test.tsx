/**
 * #987 review: recent catalogue searches belong to the signed-in account, so
 * on a shared device the next account never sees the previous one's.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { CatalogueSearchScreen } from '@/components/CatalogueSearchScreen';
import { catalogueRecentsKey } from '@/utils/recentSearches';

let mockUserId: string | undefined = 'user-a';
jest.mock('@/context/AuthContext', () => ({ useSignedInUserId: () => mockUserId }));
jest.mock('@/hooks/useOwnedPins', () => ({ useOwnedPins: () => ({ pins: [], ids: [] }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const props = {
  visible: true, initialQuery: '', onQueryChange: jest.fn(), resultsQuery: '', rows: [], total: null, loading: false,
  loadSets: async () => [], onCancel: jest.fn(), onSeeAll: jest.fn(), onPickSet: jest.fn(), onPickCharacter: jest.fn(), onOpenPin: jest.fn(),
};

describe('recent catalogue searches are per account', () => {
  beforeEach(async () => { await AsyncStorage.clear(); });

  it('keys by the signed-in user, and the plain key when signed out', () => {
    expect(catalogueRecentsKey('user-a')).toBe('recent_catalogue_searches:user-a');
    expect(catalogueRecentsKey(undefined)).toBe('recent_catalogue_searches');
  });

  it("one account's searches are saved under its own key and not shown to another", async () => {
    mockUserId = 'user-a';
    const first = await render(<CatalogueSearchScreen {...props} />);
    await fireEvent.changeText(screen.getByTestId('catalogue-search-input'), 'stitch');
    await fireEvent(screen.getByTestId('catalogue-search-input'), 'submitEditing');
    await waitFor(async () => expect(JSON.parse((await AsyncStorage.getItem('recent_catalogue_searches:user-a'))!)).toEqual(['stitch']));
    expect(await AsyncStorage.getItem('recent_catalogue_searches')).toBeNull();
    await first.unmount();

    mockUserId = 'user-b';
    await render(<CatalogueSearchScreen {...props} />);
    await waitFor(() => expect(screen.getByTestId('catalogue-search-input')).toBeTruthy());
    await new Promise(r => setTimeout(r, 0));
    expect(screen.queryByText('stitch')).toBeNull();
  });
});
