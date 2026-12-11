/**
 * Owned + ISO (#1098 part 2a): an owned pin can stay on the ISO while the
 * collector hunts an upgrade. Covers the sheet switch, the readers that list
 * ISO pins, and the split guard.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { CollectionEntry, CollectionMap } from '../types/collection';
import { copiesOf, isOnIso, withoutSplit } from '../utils/holding';
import { partitionByStatus } from '../utils/collectionDerive';
import { buildCollectionExportText } from '../utils/exportCollection';
import { collectionStatusLine } from '../utils/collectionStatusLine';

let mockEntry: Partial<CollectionEntry> | undefined;
let mockPerCopy = true;
const mockSetIso = jest.fn(() => true);
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({
    getEntry: () => mockEntry,
    setStatus: jest.fn(),
    adjustQuantity: jest.fn(),
    restoreEntry: jest.fn(),
    setIso: mockSetIso,
    perCopy: mockPerCopy,
  }),
}));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinToBoard: jest.fn(), removePinFromBoard: jest.fn(), getBoardPins: () => [] }),
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
jest.mock('@/components/YourPriceEditor', () => ({ YourPriceEditor: () => null }));
jest.mock('react-native-keyboard-controller', () => {
  const { View } = require('react-native');
  return { KeyboardStickyView: View, KeyboardAwareScrollView: require('react-native').ScrollView };
});

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { QuickAddSheet } = require('../components/QuickAddSheet') as typeof import('../components/QuickAddSheet');
const PIN = { id: 'P1', title: 'Castle Pin', collection: 'Park Icons', characters: [], brand: 'Disney Parks' } as never;
const e = (pinId: string, owned: number, forTrade: number, iso: boolean): CollectionEntry => ({
  pinId, owned, forTrade, iso, isoNote: null, notes: '', dateAdded: 'd',
  status: forTrade > 0 ? 'for_trade' : owned > 0 ? 'owned' : 'wanted', quantity: Math.max(1, owned),
});

beforeEach(() => { mockSetIso.mockClear(); mockPerCopy = true; });

describe('QuickAddSheet: "Also on your ISO"', () => {
  it('is offered on an owned pin and keeps the copies', async () => {
    mockEntry = e('P1', 2, 0, false);
    await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
    const sw = screen.getByLabelText('Also on your ISO');
    expect(sw.props.value).toBe(false);
    fireEvent(sw, 'valueChange', true);
    expect(mockSetIso).toHaveBeenCalledWith('P1', true);
  });

  it('is hidden until the server stores per-copy holdings', async () => {
    mockEntry = e('P1', 2, 0, false);
    mockPerCopy = false;
    await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
    expect(screen.queryByLabelText('Also on your ISO')).toBeNull();
  });

  it('shows the switch on for an Owned + ISO pin', async () => {
    mockEntry = e('P1', 2, 0, true);
    await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
    expect(screen.getByLabelText('Also on your ISO').props.value).toBe(true);
  });

  it('is not offered for For Trade, ISO-only or new pins', async () => {
    for (const entry of [e('P1', 2, 2, false), e('P1', 0, 0, true), undefined]) {
      mockEntry = entry;
      const r = await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
      expect(screen.queryByLabelText('Also on your ISO')).toBeNull();
      r.unmount();
    }
  });
});

describe('readers list Owned + ISO pins as ISO too', () => {
  const collection: CollectionMap = { A: e('A', 2, 0, true), B: e('B', 0, 0, true), C: e('C', 1, 1, false) };
  const pins = ['A', 'B', 'C'].map(id => ({ id, title: `Pin ${id}` })) as never[];

  it('partitionByStatus: in owned and wanted', () => {
    const lists = partitionByStatus(pins, collection);
    expect(lists.owned.map(p => (p as { id: string }).id)).toEqual(['A', 'C']);
    expect(lists.wanted.map(p => (p as { id: string }).id)).toEqual(['A', 'B']);
    expect(lists.forTrade.map(p => (p as { id: string }).id)).toEqual(['C']);
  });

  it('export: under Owned with copies, and under ISO without', () => {
    const text = buildCollectionExportText(collection, { A: 'Castle', B: 'Mickey', C: 'Tink' })!;
    expect(text).toContain('Owned (1)\n- Castle (A) x2');
    expect(text).toContain('ISO (In Search Of) (2)\n- Castle (A)\n- Mickey (B)');
  });

  it('isOnIso and copiesOf read old entries too', () => {
    expect(isOnIso({ status: 'wanted' })).toBe(true);
    expect(isOnIso({ status: 'owned' })).toBe(false);
    expect(isOnIso(collection.A)).toBe(true);
    expect(copiesOf({ status: 'for_trade', quantity: 3 })).toBe(3);
    expect(copiesOf({ status: 'wanted', quantity: 1 })).toBe(0);
  });
});

describe('status line', () => {
  it('says when an owned pin is also on the ISO', () => {
    expect(collectionStatusLine('owned', 2, true)).toBe('You own 2 · on your ISO');
    expect(collectionStatusLine('owned', 2)).toBe('You own 2');
  });
});

describe('withoutSplit', () => {
  it('keeps a pin all For Trade or none while splits are off', () => {
    expect(withoutSplit({ owned: 3, forTrade: 1, iso: false }, false)).toEqual({ owned: 3, forTrade: 3, iso: false, isoNote: null });
    expect(withoutSplit({ owned: 3, forTrade: 0, iso: true }, false)).toEqual({ owned: 3, forTrade: 0, iso: true });
    expect(withoutSplit({ owned: 3, forTrade: 1, iso: false }, true)).toEqual({ owned: 3, forTrade: 1, iso: false });
  });
});
