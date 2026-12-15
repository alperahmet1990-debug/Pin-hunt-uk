/**
 * Split counts (#1098 part 2b) against the real CollectionProvider, with
 * PER_COPY_SPLITS on.
 */
import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CollectionEntry } from '../types/collection';

const MOCK_USER = 'u-1';
type RpcCall = [string, Record<string, unknown>];
let mockRpcCalls: RpcCall[] = [];
let mockHoldingFnMissing = false;
let mockColumnsMissing = false;
let mockPullRows: Record<string, unknown>[] = [];
let mockPullSelects: string[] = [];

const mockMissingFn = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
jest.mock('@/lib/supabase', () => ({
  isSupabaseConfigured: true,
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => {
      mockRpcCalls.push([name, args]);
      if (mockHoldingFnMissing && name.startsWith('set_user_pin_holding')) return Promise.resolve(mockMissingFn);
      return Promise.resolve({ data: name.endsWith('s') ? [] : null, error: null });
    },
    from: () => ({
      select: (cols: string) => ({
        eq: () => {
          mockPullSelects.push(cols);
          if (mockColumnsMissing && cols.includes('total_owned_qty')) {
            return Promise.resolve({ data: null, error: { code: '42703', message: 'column user_pins.total_owned_qty does not exist' } });
          }
          return Promise.resolve({ data: mockPullRows, error: null });
        },
      }),
    }),
  },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ user: { id: MOCK_USER } }) }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ ensurePins: jest.fn() }) }));
jest.mock('@/lib/demoMode', () => ({ demoCatalogueSize: 0, demoSplits: () => true }));


// Required after the mocks so the provider picks them up.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { CollectionProvider, useCollection } = require('../context/CollectionContext') as typeof import('../context/CollectionContext');

let api: ReturnType<typeof useCollection>;
function Probe() {
  api = useCollection();
  return null;
}
let unmount: (() => void) | null = null;
const mount = async () => {
  const r = await render(<CollectionProvider><Probe /></CollectionProvider>);
  unmount = r.unmount;
  await waitFor(() => expect(api?.ready).toBe(true));
};
afterEach(async () => {
  if (unmount) await act(async () => unmount!());
  unmount = null;
});
const entry = (pinId: string) => api.collection[pinId];
const lastHoldingCall = (pinId: string) =>
  [...mockRpcCalls].reverse().find(([n, a]) => n === 'set_user_pin_holding' && a.p_pinhunt_id === pinId)?.[1];
const settle = () => act(async () => { await new Promise(r => setTimeout(r, 0)); });

beforeEach(async () => {
  mockRpcCalls = []; mockPullSelects = []; mockPullRows = [];
  mockHoldingFnMissing = false; mockColumnsMissing = false;
  await AsyncStorage.clear();
});

describe('split counts (PER_COPY_SPLITS on)', () => {
  it('setForTrade splits copies and syncs the split', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 3, forTrade: 0, iso: false }));
    await act(async () => api.setForTrade('P1', 1));
    expect(entry('P1')).toMatchObject({ owned: 3, forTrade: 1, status: 'for_trade', quantity: 3 });
    await settle();
    expect(lastHoldingCall('P1')).toMatchObject({ p_total_owned_qty: 3, p_for_trade_qty: 1 });
    await act(async () => api.setForTrade('P1', 9));
    expect(entry('P1')).toMatchObject({ forTrade: 3 });
    await act(async () => api.setForTrade('P1', 0));
    expect(entry('P1')).toMatchObject({ forTrade: 0, status: 'owned' });
  });

  it('taking copies For Trade takes the pin off the ISO', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 2, forTrade: 0, iso: true, isoNote: 'LE' }));
    await act(async () => api.setForTrade('P1', 1));
    expect(entry('P1')).toMatchObject({ owned: 2, forTrade: 1, iso: false, isoNote: null });
  });

  it('removeCopy takes the chosen kind; the last copy keeps an ISO pin on the ISO', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 3, forTrade: 1, iso: false }));
    await act(async () => api.removeCopy('P1', 'kept'));
    expect(entry('P1')).toMatchObject({ owned: 2, forTrade: 1 });
    await act(async () => api.removeCopy('P1', 'for_trade'));
    expect(entry('P1')).toMatchObject({ owned: 1, forTrade: 0, status: 'owned' });

    await act(async () => api.setHolding('P2', { owned: 1, forTrade: 0, iso: true }));
    await act(async () => api.removeCopy('P2', 'kept'));
    expect(entry('P2')).toMatchObject({ owned: 0, iso: true, status: 'wanted' });

    await act(async () => api.setHolding('P3', { owned: 1, forTrade: 0, iso: false }));
    await act(async () => api.removeCopy('P3', 'kept'));
    expect(entry('P3')).toBeUndefined();
  });

  it('removeCopy asked for a kind the pin has none of removes the other kind', async () => {
    await mount();
    await act(async () => api.setHolding('P4', { owned: 3, forTrade: 3, iso: false }));
    await act(async () => api.removeCopy('P4', 'kept'));
    expect(entry('P4')).toMatchObject({ owned: 2, forTrade: 2, status: 'for_trade' });
    await act(async () => api.setHolding('P5', { owned: 2, forTrade: 0, iso: false }));
    await act(async () => api.removeCopy('P5', 'for_trade'));
    expect(entry('P5')).toMatchObject({ owned: 1, forTrade: 0, status: 'owned' });
  });

  it('a legacy −1 on a split removes a kept copy (maintainer decision 5)', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 3, forTrade: 1, iso: false }));
    await act(async () => api.adjustQuantity('P1', -1));
    expect(entry('P1')).toMatchObject({ owned: 2, forTrade: 1 });
  });
});

describe('when the per-copy write is briefly unavailable', () => {
  const row = (id: string, owned: number, forTrade: number, iso = false) => ({
    status: forTrade > 0 ? 'for_trade' : owned > 0 ? 'owned' : 'wanted', quantity: Math.max(1, owned),
    total_owned_qty: owned, for_trade_qty: forTrade, iso, iso_note: null, notes: null, created_at: 'x', pins: { pinhunt_id: id },
  });
  /** Every pin sent through a legacy write, single or batch. */
  const legacyPins = () => mockRpcCalls.flatMap(([n, a]) =>
    n === 'set_user_pin_status' ? [a.p_pinhunt_id as string]
      : n === 'set_user_pin_statuses' ? (a.p_items as { pinhunt_id: string }[]).map(i => i.pinhunt_id) : []);
  const HELD = 30_000;

  beforeEach(() => { jest.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { jest.useRealTimers(); (console.warn as jest.Mock).mockRestore(); });

  it('a split is never sent through the old write; it waits, then syncs as a split by itself', async () => {
    mockPullRows = [row('P1', 3, 0)];
    await mount();
    jest.useFakeTimers();
    mockHoldingFnMissing = true;
    await act(async () => { api.setForTrade('P1', 1); await jest.advanceTimersByTimeAsync(0); });
    expect(legacyPins()).toEqual([]);
    expect(api.pendingCount).toBe(1);
    expect(entry('P1')).toMatchObject({ owned: 3, forTrade: 1 });
    expect(api.perCopy).toBe(false);

    mockHoldingFnMissing = false; mockRpcCalls = [];
    await act(async () => { await jest.advanceTimersByTimeAsync(HELD); });
    expect(lastHoldingCall('P1')).toMatchObject({ p_total_owned_qty: 3, p_for_trade_qty: 1 });
    expect(legacyPins()).toEqual([]);
    expect(api.pendingCount).toBe(0);
    expect(api.perCopy).toBe(true);
  });

  it('keeps retrying while the function stays missing', async () => {
    await mount();
    jest.useFakeTimers();
    mockHoldingFnMissing = true;
    await act(async () => { api.setHolding('P1', { owned: 2, forTrade: 1, iso: false }); await jest.advanceTimersByTimeAsync(HELD * 3); });
    expect(mockRpcCalls.filter(([n]) => n === 'set_user_pin_holding')).toHaveLength(4);
    expect(legacyPins()).toEqual([]);
    expect(api.pendingCount).toBe(1);
  });

  it('a queued split does not block other pins, one at a time or in a batch', async () => {
    await mount();
    mockHoldingFnMissing = true;
    await act(async () => api.setHolding('S1', { owned: 2, forTrade: 1, iso: false }));
    await settle();
    await act(async () => api.setStatus('A1', 'owned'));
    await settle();
    await act(async () => api.setHoldings([
      ['S2', { owned: 4, forTrade: 2, iso: false }],
      ['A2', { owned: 2, forTrade: 2, iso: false }],
      ['A3', { owned: 1, forTrade: 0, iso: false }],
    ]));
    await settle();
    expect([...new Set(legacyPins())].sort()).toEqual(['A1', 'A2', 'A3']);
    expect(api.pendingCount).toBe(2); // S1 and S2

    // Sign Out tries the per-copy write again rather than waiting.
    mockHoldingFnMissing = false;
    let left = -1;
    await act(async () => { left = await api.flushPending(); });
    expect(left).toBe(0);
    const batch = mockRpcCalls.filter(([n]) => n === 'set_user_pin_holdings').pop()?.[1].p_items;
    expect(batch).toEqual(expect.arrayContaining([
      expect.objectContaining({ pinhunt_id: 'S1', total_owned_qty: 2, for_trade_qty: 1 }),
      expect.objectContaining({ pinhunt_id: 'S2', total_owned_qty: 4, for_trade_qty: 2 }),
    ]));
  });

  it('changes the old write would store differently wait too: all For Trade on a split row, and Owned + ISO', async () => {
    mockPullRows = [row('P1', 3, 1), row('P2', 2, 0), row('P3', 3, 1)];
    await mount();
    mockHoldingFnMissing = true;
    await act(async () => api.setForTrade('P1', 3));
    await settle();
    await act(async () => api.setIso('P2', true));
    await settle();
    expect(legacyPins()).toEqual([]);
    // Taking every copy off For Trade is stored exactly, so it goes.
    await act(async () => api.setForTrade('P3', 0));
    await settle();
    expect(mockRpcCalls).toContainEqual(['set_user_pin_status', { p_pinhunt_id: 'P3', p_status: 'owned', p_quantity: 3 }]);
    expect(legacyPins()).toEqual(['P3']);
  });

  it('a split already queued on the phone is kept when the fallback starts at launch', async () => {
    await AsyncStorage.multiSet([
      ['@pinhunt_collection_owner_v1', MOCK_USER],
      ['@pinhunt_collection_v1', JSON.stringify({
        P1: { pinId: 'P1', owned: 3, forTrade: 1, iso: false, isoNote: null, status: 'for_trade', quantity: 3, notes: '', dateAdded: 'd' },
        P2: { pinId: 'P2', owned: 1, forTrade: 0, iso: false, isoNote: null, status: 'owned', quantity: 1, notes: '', dateAdded: 'd' },
      })],
      ['@pinhunt_collection_pending_v1', JSON.stringify({ ownerId: MOCK_USER, pushes: {
        P1: { owned: 3, forTrade: 1, iso: false, isoNote: null, status: 'for_trade', quantity: 3 },
        P2: { owned: 1, forTrade: 0, iso: false, isoNote: null, status: 'owned', quantity: 1 },
      } })],
    ]);
    mockPullRows = [row('P1', 3, 0)];
    mockHoldingFnMissing = true;
    await mount();
    await settle();
    expect(legacyPins()).toEqual(['P2']);
    expect(entry('P1')).toMatchObject({ owned: 3, forTrade: 1 });
    const saved = JSON.parse((await AsyncStorage.getItem('@pinhunt_collection_pending_v1'))!);
    expect(saved.pushes).toEqual({ P1: expect.objectContaining({ owned: 3, forTrade: 1 }) });
  });

  it('a server without migration 119 still gets everything but splits through the old write', async () => {
    mockColumnsMissing = true; mockHoldingFnMissing = true;
    await mount();
    await act(async () => api.setHoldings([
      ['P1', { owned: 2, forTrade: 2, iso: false }],
      ['P2', { owned: 1, forTrade: 0, iso: true }],
      ['S1', { owned: 2, forTrade: 1, iso: false }],
    ]));
    await settle();
    expect(legacyPins().sort()).toEqual(['P1', 'P2']);
    expect(mockRpcCalls.some(([n]) => n.startsWith('set_user_pin_holding'))).toBe(false);
    expect(api.perCopy).toBe(false);
  });
});
