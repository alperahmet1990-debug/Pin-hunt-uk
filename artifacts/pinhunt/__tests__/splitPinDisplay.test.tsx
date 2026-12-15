/**
 * A split pin (some copies For Trade, some kept, #1098) says how many are For
 * Trade wherever its copies are shown, and stays on its suggested board.
 */
import React from 'react';
import { Text } from 'react-native';
import { cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import type { CollectionEntry } from '../types/collection';
import { holdingOf, splitForTrade } from '../utils/holding';
import { collectionStatusLine } from '../utils/collectionStatusLine';
import { buildCollectionExportText } from '../utils/exportCollection';
import { PinTile, pinTileLabel } from '../components/ui/PinTile';

const e = (pinId: string, owned: number, forTrade: number): CollectionEntry => ({
  pinId, owned, forTrade, iso: false, isoNote: null, notes: '', dateAdded: 'd',
  status: forTrade > 0 ? 'for_trade' : 'owned', quantity: Math.max(1, owned),
});

let mockEntries: Record<string, CollectionEntry> = {};
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({
    collection: mockEntries, getEntry: (id: string) => mockEntries[id], perCopy: true,
    adjustQuantity: jest.fn(), removeCopy: jest.fn(), setStatus: jest.fn(), restoreEntry: jest.fn(),
    onPinsAdded: () => () => {},
  }),
}));
const mockPins = ['KEPT', 'SPLIT', 'ALL'].map(id => ({ id, title: id, collection: 'Park Icons' }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: mockPins }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: null, loading: false }) }));
jest.mock('@/lib/supabase', () => ({ isSupabaseConfigured: false, supabase: {} }));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn(), hide: jest.fn() }), ToastHost: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));

/* eslint-disable @typescript-eslint/no-require-imports */
const { BoardsProvider, useBoards } = require('../context/BoardsContext') as typeof import('../context/BoardsContext');
const { usePinActions } = require('../components/PinActionsSheet') as typeof import('../components/PinActionsSheet');
/* eslint-enable @typescript-eslint/no-require-imports */

afterEach(async () => { await cleanup(); mockEntries = {}; });

it('splitForTrade is set only when some copies, not all, are For Trade', () => {
  expect(splitForTrade(e('P', 3, 1))).toBe(1);
  expect(splitForTrade(e('P', 3, 3))).toBeUndefined();
  expect(splitForTrade(e('P', 3, 0))).toBeUndefined();
  expect(splitForTrade(undefined)).toBeUndefined();
  // An entry without per-copy counts reads as all For Trade.
  expect(splitForTrade({ status: 'for_trade', quantity: 3 })).toBeUndefined();
  expect(holdingOf({ status: 'for_trade', quantity: 3 })?.forTrade).toBe(3);
});

it('Pin detail line: a split pin is not "all for trade"', () => {
  expect(collectionStatusLine('for_trade', 3, false, 1)).toBe('You own 3 · 1 for trade');
  expect(collectionStatusLine('for_trade', 3, false, undefined)).toBe('You own 3 · all for trade');
});

it('tile shows the For Trade count on a split pin only', async () => {
  const r = await render(<PinTile title="Emile" size={95} status="for_trade" copies={3} splitCopies={1} onPress={() => {}} />);
  expect(screen.getByText('×3')).toBeTruthy();
  expect(screen.getByText('1')).toBeTruthy();
  expect(screen.getByLabelText('Emile, 1 of 3 copies for trade')).toBeTruthy();
  await r.unmount();
  await render(<PinTile title="Emile" size={95} status="for_trade" copies={3} onPress={() => {}} />);
  expect(screen.queryByText('1')).toBeNull();
  expect(screen.getByLabelText('Emile, For Trade, 3 copies')).toBeTruthy();
  // Boards hide the copy count while editing.
  expect(pinTileLabel({ title: 'Emile', status: 'for_trade', splitCopies: 1 })).toBe('Emile, 1 for trade');
});

it('export lists a split pin once, with how many are for trade', () => {
  const text = buildCollectionExportText({ S: e('S', 3, 1), A: e('A', 2, 2) }, { S: 'Emile', A: 'Remy' })!;
  expect(text).toContain('- Emile (S) x3, 1 for trade');
  expect(text).toMatch(/- Remy \(A\) x2$/m);
  expect(text).not.toContain('Owned (');
});

describe('long-press sheet', () => {
  function Harness() {
    const actions = usePinActions();
    return <><Text onPress={() => actions.open({ id: 'SPLIT', title: 'SPLIT' } as never)}>open</Text>{actions.sheet}</>;
  }
  it.each([[3, 1, true], [3, 3, false], [3, 0, false]])('%i copies, %i for trade', async (owned, forTrade, shown) => {
    mockEntries = { SPLIT: e('SPLIT', owned, forTrade) };
    await render(<><BoardsProvider><Harness /></BoardsProvider></>);
    await fireEvent.press(screen.getByText('open'));
    expect(screen.getByText('Copies')).toBeTruthy();
    expect(screen.queryByText('1 for trade · 2 kept') !== null).toBe(shown);
  });
});

it('suggested boards keep split pins and leave out pins that are all For Trade', async () => {
  mockEntries = { KEPT: e('KEPT', 1, 0), SPLIT: e('SPLIT', 3, 1), ALL: e('ALL', 2, 2) };
  function Probe() {
    const { suggestedBoards, getBoardPins } = useBoards();
    const b = suggestedBoards[0];
    return <><Text testID="ids">{b?.pinIds.join()}</Text><Text testID="pins">{b ? getBoardPins(b).map(p => p.id).join() : ''}</Text></>;
  }
  await render(<BoardsProvider><Probe /></BoardsProvider>);
  expect(screen.getByTestId('ids').props.children).toBe('KEPT,SPLIT');
  expect(screen.getByTestId('pins').props.children).toBe('KEPT,SPLIT');
});
