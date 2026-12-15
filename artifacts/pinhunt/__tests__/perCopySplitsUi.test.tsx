/**
 * Part 2b UI (#1098): For Trade stepper, "which copy?" on Copies −, private
 * ISO note, and the per-copy bulk ISO / "All copies or one each" choices.
 * PER_COPY_SPLITS is mocked on (as it will be after #1092 step 2).
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import type { CollectionEntry } from '../types/collection';
jest.mock('@/constants/clientApi', () => ({ ...jest.requireActual('@/constants/clientApi'), PER_COPY_SPLITS: false })); // splits controlled per test

let mockSplits = true;
jest.mock('@/lib/demoMode', () => ({ ...jest.requireActual('@/lib/demoMode'), demoSplits: () => mockSplits }));
let mockEntries: Record<string, Partial<CollectionEntry>> = {};
let mockPerCopy = true;
const mockFns = {
  setStatus: jest.fn(), setStatuses: jest.fn(), setHoldings: jest.fn(), restoreEntries: jest.fn(),
  adjustQuantity: jest.fn(), restoreEntry: jest.fn(), setIso: jest.fn(() => true), setForTrade: jest.fn(), removeCopy: jest.fn(),
};
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ ...mockFns, getEntry: (id: string) => mockEntries[id], perCopy: mockPerCopy }),
}));
jest.mock('@/context/BoardsContext', () => ({
  useBoards: () => ({ customBoards: [], createBoard: jest.fn(), addPinToBoard: jest.fn(), removePinToBoard: jest.fn(), removePinFromBoard: jest.fn(), getBoardPins: () => [], addPinsToBoard: jest.fn(), removePinsFromBoard: jest.fn() }),
}));
const mockToast = jest.fn();
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: mockToast, hide: jest.fn() }), ToastHost: () => null }));
jest.mock('@/components/YourPriceEditor', () => ({ YourPriceEditor: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), back: jest.fn() }) }));
jest.mock('react-native-keyboard-controller', () => {
  const RN = require('react-native');
  return { KeyboardStickyView: RN.View, KeyboardAwareScrollView: RN.ScrollView, KeyboardAvoidingView: RN.View };
});

/* eslint-disable @typescript-eslint/no-require-imports */
const { QuickAddSheet } = require('../components/QuickAddSheet') as typeof import('../components/QuickAddSheet');
const { BulkSelectBar } = require('../components/BulkSelectBar') as typeof import('../components/BulkSelectBar');
/* eslint-enable @typescript-eslint/no-require-imports */

const PIN = { id: 'P1', title: 'Castle Pin', collection: 'Park Icons', characters: [], brand: 'Disney Parks' } as never;
const e = (pinId: string, owned: number, forTrade: number, iso = false, isoNote: string | null = null): Partial<CollectionEntry> => ({
  pinId, owned, forTrade, iso, isoNote, notes: '', dateAdded: 'd',
  status: forTrade > 0 ? 'for_trade' : owned > 0 ? 'owned' : 'wanted', quantity: Math.max(1, owned),
});

afterEach(async () => { await cleanup(); });

beforeEach(() => {
  Object.values(mockFns).forEach(f => f.mockClear());
  mockToast.mockClear();
  mockSplits = true; mockPerCopy = true; mockEntries = {};
});

describe('QuickAddSheet split controls', () => {
  it('For Trade stepper moves copies between kept and For Trade', async () => {
    mockEntries.P1 = e('P1', 3, 1);
    await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
    expect(screen.getByText("Copies you'd trade · 2 kept")).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('More copies for trade'));
    expect(mockFns.setForTrade).toHaveBeenCalledWith('P1', 2);
    await fireEvent.press(screen.getByLabelText('Fewer copies for trade'));
    expect(mockFns.setForTrade).toHaveBeenCalledWith('P1', 0);
  });

  it('Copies − on a split asks which copy (two taps, no modal)', async () => {
    mockEntries.P1 = e('P1', 3, 1);
    await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
    await fireEvent.press(screen.getByLabelText('Decrease quantity'));
    expect(mockFns.adjustQuantity).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Remove a for trade copy'));
    expect(mockFns.removeCopy).toHaveBeenCalledWith('P1', 'for_trade');
  });

  it('Copies − with one kind of copy is one tap', async () => {
    mockEntries.P1 = e('P1', 3, 0);
    await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
    await fireEvent.press(screen.getByLabelText('Decrease quantity'));
    expect(mockFns.adjustQuantity).toHaveBeenCalledWith('P1', -1);
    expect(screen.queryByLabelText('Remove a kept copy')).toBeNull();
  });

  it('no split controls while splits are off or the server is not per-copy', async () => {
    for (const [splits, perCopy] of [[false, true], [true, false]]) {
      mockSplits = splits; mockPerCopy = perCopy;
      mockEntries.P1 = e('P1', 3, 1);
      const r = await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
      expect(screen.queryByLabelText('More copies for trade')).toBeNull();
      await r.unmount();
    }
  });

  it('ISO note is private and saved with the ISO', async () => {
    mockEntries.P1 = e('P1', 2, 0, true, 'LE');
    await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
    const input = screen.getByLabelText('ISO note, only you see this');
    expect(input.props.value).toBe('LE');
    expect(input.props.maxLength).toBe(60);
    await fireEvent.changeText(input, 'gold LE');
    await fireEvent(screen.getByLabelText('ISO note, only you see this'), 'submitEditing');
    expect(mockFns.setIso).toHaveBeenCalledWith('P1', true, 'gold LE');
  });

  it('the ISO note is hidden until the server stores per-copy holdings', async () => {
    // Owned + ISO, then ISO only: shown with per-copy support, hidden without it.
    for (const owned of [2, 0]) {
      for (const perCopy of [true, false]) {
        mockPerCopy = perCopy;
        mockEntries.P1 = e('P1', owned, 0, true, 'LE');
        const r = await render(<QuickAddSheet pin={PIN} onClose={() => {}} />);
        expect(screen.queryAllByLabelText('ISO note, only you see this')).toHaveLength(perCopy ? 1 : 0);
        expect(screen.queryAllByText('Only you see this')).toHaveLength(perCopy ? 1 : 0);
        await r.unmount();
      }
    }
  });
});

describe('BulkSelectBar per-copy', () => {
  it('ISO keeps copies; asks only when pins would come off For Trade', async () => {
    mockEntries = { a: e('a', 3, 0), b: e('b', 0, 0, true) };
    await render(<BulkSelectBar ids={['a', 'b']} onDone={() => {}} />);
    await fireEvent.press(screen.getByRole('button', { name: 'ISO, 2 pins' }));
    expect(mockFns.setHoldings).toHaveBeenCalledWith([['a', { owned: 3, forTrade: 0, iso: true, isoNote: null }]]);
    expect(mockToast.mock.calls[0][0].message).toBe('Added 1 pin to your ISO');
  });

  it('ISO on For Trade pins asks, then keeps copies and takes them off For Trade', async () => {
    mockEntries = { a: e('a', 2, 2), c: e('c', 1, 0) };
    await render(<BulkSelectBar ids={['a', 'c']} onDone={() => {}} />);
    await fireEvent.press(screen.getByRole('button', { name: 'ISO, 2 pins' }));
    expect(mockFns.setHoldings).not.toHaveBeenCalled();
    expect(screen.getByRole('header', { name: 'Add 2 pins to your ISO?' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Add to ISO' }));
    expect(mockFns.setHoldings).toHaveBeenCalledWith([
      ['a', { owned: 2, forTrade: 0, iso: true, isoNote: null }],
      ['c', { owned: 1, forTrade: 0, iso: true, isoNote: null }],
    ]);
  });

  it('For Trade with several copies asks "All copies" or "One each"', async () => {
    mockEntries = { a: e('a', 3, 0), b: e('b', 1, 0) };
    await render(<BulkSelectBar ids={['a', 'b']} onDone={() => {}} />);
    await fireEvent.press(screen.getByRole('button', { name: 'For Trade, 2 pins' }));
    expect(mockFns.setStatuses).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'One each' }));
    expect(mockFns.setHoldings).toHaveBeenCalledWith([
      ['a', { owned: 3, forTrade: 1, iso: false, isoNote: null }],
      ['b', { owned: 1, forTrade: 1, iso: false, isoNote: null }],
    ]);
  });

  it('"All copies" marks every copy of every pin For Trade', async () => {
    mockEntries = { a: e('a', 3, 0), b: e('b', 1, 0) };
    await render(<BulkSelectBar ids={['a', 'b']} onDone={() => {}} />);
    await fireEvent.press(screen.getByRole('button', { name: 'For Trade, 2 pins' }));
    await fireEvent.press(screen.getByRole('button', { name: 'All copies' }));
    expect(mockFns.setStatuses).toHaveBeenCalledWith(['a', 'b'], 'for_trade');
    expect(mockFns.setHoldings).not.toHaveBeenCalled();
  });

  it('without splits, For Trade marks all copies straight away', async () => {
    mockSplits = false;
    mockEntries = { a: e('a', 3, 0) };
    await render(<BulkSelectBar ids={['a']} onDone={() => {}} />);
    await fireEvent.press(screen.getByRole('button', { name: 'For Trade, 1 pin' }));
    expect(mockFns.setStatuses).toHaveBeenCalledWith(['a'], 'for_trade');
  });
});
