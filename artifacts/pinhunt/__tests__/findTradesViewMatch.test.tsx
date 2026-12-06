import React from 'react';
import { StyleSheet } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import FindTradesScreen from '../app/find-trades';

// B-P2-08 (#63): the Potential Trades "View match" button is at least 44 pt tall.
const mockResults = {
  isoOpportunities: [],
  reciprocalTraderIds: new Set<string>(),
  potentialTrades: [{
    traderId: 'u2',
    profile: { id: 'u2', username: 'pinpal', displayName: 'Pin Pal' },
    theyHaveCount: 1,
    iHaveCount: 1,
    samplePins: [{ title: 'Mickey' }, { title: 'Dumbo' }],
  }],
  setOpportunities: [],
  discoveryItems: [],
  loading: false,
  error: null,
  refresh: () => {},
};

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaView: require('react-native').View,
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }), Stack: { Screen: () => null } }));
jest.mock('@/hooks/useFindTrades', () => ({ useFindTrades: () => mockResults }));
let mockCollection: Record<string, { status: string }> = {};
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: mockCollection }) }));
jest.mock('@/components/Avatar', () => ({ Avatar: () => null }));

it('"View match" is at least 44 pt tall', async () => {
  await render(<FindTradesScreen />);
  // The pill is the label's nearest ancestor with a minHeight.
  let node: ReturnType<typeof screen.getByText> | null = screen.getByText('View match');
  let minHeight: number | undefined;
  while (node && minHeight === undefined) {
    minHeight = StyleSheet.flatten(node.props.style)?.minHeight as number | undefined;
    node = node.parent;
  }
  expect(minHeight).toBeGreaterThanOrEqual(44);
});

it('names a collector with no display name by @username, as elsewhere', async () => {
  const card = mockResults.potentialTrades[0];
  const saved = card.profile;
  card.profile = { id: 'u2', username: 'pinpal' } as typeof saved;
  try {
    await render(<FindTradesScreen />);
    expect(screen.getByText('@pinpal')).toBeTruthy();
  } finally {
    card.profile = saved;
  }
});

describe('Based on your collection, with nothing to suggest', () => {
  afterEach(() => { mockCollection = {}; });

  it('asks a collector with no pins to add some', async () => {
    await render(<FindTradesScreen />);
    expect(screen.getByText(/^Add a few pins you own/)).toBeTruthy();
  });

  it('does not tell a collector who has pins to add some', async () => {
    mockCollection = { p1: { status: 'owned' } };
    await render(<FindTradesScreen />);
    expect(screen.queryByText(/^Add a few pins you own/)).toBeNull();
    expect(screen.getByText(/^Nothing new to suggest yet\./)).toBeTruthy();
  });
});
