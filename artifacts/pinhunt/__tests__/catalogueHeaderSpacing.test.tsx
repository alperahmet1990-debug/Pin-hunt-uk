import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import CatalogueScreen from '../app/catalogue';

// #943: the Stack already renders the "Catalogue" header, so the screen must not
// add the safe-area top inset again (an ~80 px empty band above the search bar).
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn() }),
  Redirect: () => null,
}));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: [], repository: null }),
}));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ getEntry: () => undefined }),
}));
jest.mock('@/components/QuickAddSheet', () => ({ QuickAddSheet: () => null }), { virtual: false });

describe('Catalogue header spacing (#943)', () => {
  it('does not add the safe-area top inset above the search bar', async () => {
    await render(<CatalogueScreen />);
    const search = screen.getByPlaceholderText('Search pins, characters…');
    let node: any = search;
    let padTop: number | undefined;
    while (node) {
      const st = StyleSheet.flatten(node.props?.style);
      if (st && st.borderBottomWidth !== undefined && st.paddingTop !== undefined) { padTop = st.paddingTop as number; break; }
      node = node.parent;
    }
    expect(padTop).toBe(12);
  });
});
