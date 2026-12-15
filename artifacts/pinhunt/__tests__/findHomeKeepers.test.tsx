/** Find them a home: the Keepers filter includes pins with some copies For Trade and some kept (#1098). */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import FindThemAHomeScreen from '../app/places/home';

const entry = (pinId: string, owned: number, forTrade: number) => ({
  pinId, owned, forTrade, iso: false, isoNote: null, notes: '', dateAdded: '2026-01-01',
  status: forTrade > 0 ? 'for_trade' : 'owned', quantity: owned,
});
const mockCollection = {
  split: entry('split', 3, 1),
  all: entry('all', 2, 2),
  kept: entry('kept', 2, 0),
  // Saved by an older app version: no per-copy counts.
  old: { pinId: 'old', status: 'for_trade', quantity: 2, notes: '', dateAdded: '2026-01-01' },
};
const mockCatalogue = {
  pins: [['split', 'Split pin'], ['all', 'Trade pin'], ['kept', 'Kept pin'], ['old', 'Old trade pin']]
    .map(([id, title]) => ({ id, title, collection: 'Set', characters: [] })),
  ensurePins: () => Promise.resolve(),
};

jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: mockCollection }) }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => mockCatalogue }));
jest.mock('@/hooks/usePinLocations', () => ({ usePinLocations: () => ({ status: 'ready', locations: {} }) }));
jest.mock('@/components/locations/LocationEditor', () => ({ LocationEditor: () => null }));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('expo-router', () => ({ Stack: { Screen: () => null } }));
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), selectionAsync: jest.fn(), ImpactFeedbackStyle: {} }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

const tiles = () => screen.getAllByRole('checkbox', { name: / pin(,|$)/ }).map(el => el.props.accessibilityLabel);
const choose = (name: string) => fireEvent.press(screen.getByRole('radio', { name }));

it('a split pin is listed under Keepers and under For Trade', async () => {
  await render(<FindThemAHomeScreen />);
  expect(tiles()).toEqual(['Kept pin', 'Old trade pin, For Trade', 'Split pin, 1 for trade', 'Trade pin, For Trade']);

  await choose('Keepers');
  expect(tiles()).toEqual(['Kept pin', 'Split pin, 1 for trade']);
  expect(screen.getByText('Select 2')).toBeTruthy();

  await choose('For Trade');
  expect(tiles()).toEqual(['Old trade pin, For Trade', 'Split pin, 1 for trade', 'Trade pin, For Trade']);
});
