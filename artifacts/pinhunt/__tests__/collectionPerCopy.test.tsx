/**
 * Per-copy collection model and sync (#1098), against the real
 * CollectionProvider with Supabase mocked. Covers the cases in
 * .agents/memory/collection-mutation-ordering.md: pre-change caches, old
 * pending-queue shapes, repeated taps, and the legacy fallbacks before
 * migration 119 is applied.
 */
import React from 'react';
import { act, render, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { CollectionEntry } from '../types/collection';
jest.mock('@/constants/clientApi', () => ({ ...jest.requireActual('@/constants/clientApi'), PER_COPY_SPLITS: false })); // splits controlled per test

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
jest.mock('@/lib/demoMode', () => ({ demoCatalogueSize: 0 }));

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

describe('pull (#1098)', () => {
  it('reads the split columns, including Owned + ISO', async () => {
    mockPullRows = [
      { status: 'owned', quantity: 3, total_owned_qty: 3, for_trade_qty: 0, iso: true, iso_note: 'upgrade', notes: null, created_at: '2026-01-01', pins: { pinhunt_id: 'P1' } },
      { status: 'for_trade', quantity: 2, total_owned_qty: 2, for_trade_qty: 2, iso: false, iso_note: null, notes: null, created_at: '2026-01-01', pins: { pinhunt_id: 'P2' } },
      { status: 'wanted', quantity: 1, total_owned_qty: 0, for_trade_qty: 0, iso: true, iso_note: null, notes: null, created_at: '2026-01-01', pins: { pinhunt_id: 'P3' } },
    ];
    await mount();
    expect(entry('P1')).toMatchObject({ owned: 3, forTrade: 0, iso: true, isoNote: 'upgrade', status: 'owned', quantity: 3 });
    expect(entry('P2')).toMatchObject({ owned: 2, forTrade: 2, status: 'for_trade' });
    expect(entry('P3')).toMatchObject({ owned: 0, iso: true, status: 'wanted' });
    // Part 2a: Owned + ISO (P1) counts as owned and on the ISO (P1 + P3).
    expect(api.counts).toEqual({ owned: 1, wanted: 2, forTrade: 1, copies: 5 });
  });

  it('falls back to the legacy columns before migration 119', async () => {
    mockColumnsMissing = true;
    mockPullRows = [
      { status: 'for_trade', quantity: 4, notes: null, created_at: '2026-01-01', pins: { pinhunt_id: 'P1' } },
      { status: 'traded', quantity: 1, notes: null, created_at: '2026-01-01', pins: { pinhunt_id: 'P9' } },
    ];
    await mount();
    expect(mockPullSelects).toHaveLength(2);
    expect(mockPullSelects[1]).not.toContain('total_owned_qty');
    expect(entry('P1')).toMatchObject({ owned: 4, forTrade: 4, iso: false, status: 'for_trade', quantity: 4 });
    expect(entry('P9')).toBeUndefined();
  });
});

describe('writes', () => {
  it('setHolding sends the per-copy write with the derived status kept locally', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 2, forTrade: 0, iso: true, isoNote: 'mint' }));
    expect(entry('P1')).toMatchObject({ owned: 2, iso: true, isoNote: 'mint', status: 'owned', quantity: 2 });
    await settle();
    expect(lastHoldingCall('P1')).toEqual({ p_pinhunt_id: 'P1', p_total_owned_qty: 2, p_for_trade_qty: 0, p_iso: true, p_iso_note: 'mint' });
  });

  it("legacy setStatus('owned') on an Owned + ISO pin keeps the ISO", async () => {
    mockPullRows = [{ status: 'owned', quantity: 2, total_owned_qty: 2, for_trade_qty: 0, iso: true, iso_note: 'u', notes: null, created_at: 'x', pins: { pinhunt_id: 'P1' } }];
    await mount();
    await act(async () => api.setStatus('P1', 'owned'));
    expect(entry('P1')).toMatchObject({ owned: 2, iso: true, isoNote: 'u' });
    await act(async () => api.setStatus('P1', 'for_trade'));
    expect(entry('P1')).toMatchObject({ owned: 2, forTrade: 2, iso: false, isoNote: null, status: 'for_trade' });
  });

  it("setStatus('wanted') drops copies, as today", async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 3, forTrade: 0, iso: false }));
    await act(async () => api.setStatus('P1', 'wanted'));
    expect(entry('P1')).toMatchObject({ owned: 0, iso: true, status: 'wanted', quantity: 1 });
  });

  it('two taps of +1 before a render both count, and the last value is synced', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 1, forTrade: 1, iso: false }));
    await act(async () => { api.adjustQuantity('P1', 1); api.adjustQuantity('P1', 1); });
    expect(entry('P1')).toMatchObject({ owned: 3, forTrade: 3, status: 'for_trade', quantity: 3 });
    await settle();
    expect(lastHoldingCall('P1')).toMatchObject({ p_total_owned_qty: 3, p_for_trade_qty: 3 });
  });

  it('Undo restores the exact holding, notes and date', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 2, forTrade: 0, iso: true, isoNote: 'upgrade' }));
    const snapshot = { ...entry('P1'), notes: 'from Paris', dateAdded: '2025-05-05' } as CollectionEntry;
    await act(async () => api.restoreEntry('P1', snapshot));
    await act(async () => api.setStatus('P1', 'none'));
    expect(entry('P1')).toBeUndefined();
    await act(async () => api.restoreEntry('P1', snapshot));
    expect(entry('P1')).toMatchObject({ owned: 2, iso: true, isoNote: 'upgrade', notes: 'from Paris', dateAdded: '2025-05-05' });
  });

  it('reports newly held pins for adds, not for Undo restores', async () => {
    await mount();
    const added: string[][] = [];
    const off = api.onPinsAdded(ids => added.push(ids));
    await act(async () => api.setStatus('P1', 'owned'));
    await act(async () => api.setStatus('P2', 'wanted'));
    const snap = entry('P1');
    await act(async () => api.setStatus('P1', 'none'));
    await act(async () => api.restoreEntry('P1', snap));
    off();
    expect(added).toEqual([['P1']]);
  });

  it('removing sends an empty holding', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 1, forTrade: 0, iso: false }));
    await act(async () => api.setHolding('P1', null));
    expect(entry('P1')).toBeUndefined();
    await settle();
    expect(lastHoldingCall('P1')).toMatchObject({ p_total_owned_qty: 0, p_for_trade_qty: 0, p_iso: false });
  });

  it('before migration 119 it falls back to the legacy write once, then stays on it', async () => {
    mockHoldingFnMissing = true;
    await mount();
    await act(async () => api.setHolding('P1', { owned: 2, forTrade: 2, iso: false }));
    await settle();
    await act(async () => api.setHolding('P2', { owned: 0, forTrade: 0, iso: true }));
    await settle();
    const names = mockRpcCalls.map(([n]) => n);
    expect(names.filter(n => n === 'set_user_pin_holding')).toHaveLength(1);
    expect(mockRpcCalls).toContainEqual(['set_user_pin_status', { p_pinhunt_id: 'P1', p_status: 'for_trade', p_quantity: 2 }]);
    expect(mockRpcCalls).toContainEqual(['set_user_pin_status', { p_pinhunt_id: 'P2', p_status: 'wanted', p_quantity: 1 }]);
  });

  it('before migration 119, removing falls back to the legacy "none"', async () => {
    mockHoldingFnMissing = true;
    await mount();
    await act(async () => api.setHolding('P1', { owned: 1, forTrade: 0, iso: false }));
    await settle();
    await act(async () => api.setHolding('P1', null));
    await settle();
    expect(mockRpcCalls).toContainEqual(['set_user_pin_status', { p_pinhunt_id: 'P1', p_status: 'none', p_quantity: 1 }]);
  });

  it('bulk writes use the per-copy batch', async () => {
    await mount();
    await act(async () => api.setStatuses(['P1', 'P2'], 'owned'));
    await settle();
    const batch = mockRpcCalls.find(([n]) => n === 'set_user_pin_holdings');
    expect(batch?.[1].p_items).toEqual([
      { pinhunt_id: 'P1', total_owned_qty: 1, for_trade_qty: 0, iso: false, iso_note: null },
      { pinhunt_id: 'P2', total_owned_qty: 1, for_trade_qty: 0, iso: false, iso_note: null },
    ]);
  });
});

describe('persisted state from older builds', () => {
  it("first sync on this device: keeps every local pin the server doesn't return and pushes it", async () => {
    // No owner key: guest data or a new device. Nothing may be dropped.
    await AsyncStorage.setItem('@pinhunt_collection_v1', JSON.stringify({
      L1: { pinId: 'L1', status: 'owned', quantity: 2, notes: '', dateAdded: 'd' },
      L2: { pinId: 'L2', status: 'wanted', quantity: 1, notes: '', dateAdded: 'd' },
    }));
    mockPullRows = [];
    await mount();
    await settle();
    expect(Object.keys(api.collection).sort()).toEqual(['L1', 'L2']);
    const sent = JSON.stringify(mockRpcCalls);
    expect(sent).toContain('"L1"');
    expect(sent).toContain('"L2"');
  });

  it('returning user: a local pin the server no longer has and with nothing pending is removed (server wins)', async () => {
    await AsyncStorage.multiSet([
      ['@pinhunt_collection_owner_v1', MOCK_USER],
      ['@pinhunt_collection_v1', JSON.stringify({ R1: { pinId: 'R1', status: 'owned', quantity: 1, notes: '', dateAdded: 'd' } })],
    ]);
    mockPullRows = [];
    await mount();
    await settle();
    expect(entry('R1')).toBeUndefined();
  });

  it('normalises a pre-per-copy cache and old pending shapes, then flushes them as holdings', async () => {
    await AsyncStorage.multiSet([
      ['@pinhunt_collection_owner_v1', MOCK_USER],
      ['@pinhunt_collection_v1', JSON.stringify({
        P1: { pinId: 'P1', status: 'for_trade', quantity: 3, notes: '', dateAdded: 'd' },
        P2: { pinId: 'P2', status: 'owned', notes: '', dateAdded: 'd' }, // pre-quantity
        P3: { pinId: 'P3', status: 'wanted', quantity: 1, notes: '', dateAdded: 'd' },
      })],
      ['@pinhunt_collection_pending_v1', JSON.stringify({
        ownerId: MOCK_USER,
        pushes: {
          P1: { status: 'for_trade', quantity: 3 }, // {status, quantity} shape
          P3: 'wanted', // bare string shape (oldest builds)
        },
      })],
    ]);
    // The server hasn't seen the pending changes yet.
    mockPullRows = [{ status: 'owned', quantity: 1, total_owned_qty: 1, for_trade_qty: 0, iso: false, iso_note: null, notes: null, created_at: 'x', pins: { pinhunt_id: 'P2' } }];
    await mount();
    await settle();
    expect(entry('P1')).toMatchObject({ owned: 3, forTrade: 3, status: 'for_trade' });
    expect(entry('P2')).toMatchObject({ owned: 1, forTrade: 0, quantity: 1 });
    expect(entry('P3')).toMatchObject({ owned: 0, iso: true });
    // Nothing pending is lost: P1 and P3 aren't on the server yet but stay,
    // because their writes are queued.
    expect(Object.keys(api.collection).sort()).toEqual(['P1', 'P2', 'P3']);
    const sent = mockRpcCalls.filter(([n]) => n.startsWith('set_user_pin_holding')).flatMap(([n, a]) =>
      n === 'set_user_pin_holdings' ? (a.p_items as Record<string, unknown>[]) : [{ pinhunt_id: a.p_pinhunt_id, total_owned_qty: a.p_total_owned_qty, for_trade_qty: a.p_for_trade_qty, iso: a.p_iso }]);
    expect(sent).toEqual(expect.arrayContaining([
      expect.objectContaining({ pinhunt_id: 'P1', total_owned_qty: 3, for_trade_qty: 3, iso: false }),
      expect.objectContaining({ pinhunt_id: 'P3', total_owned_qty: 0, iso: true }),
    ]));
  });

  it('ignores a pending queue that belongs to another account', async () => {
    await AsyncStorage.multiSet([
      ['@pinhunt_collection_owner_v1', MOCK_USER],
      ['@pinhunt_collection_pending_v1', JSON.stringify({ ownerId: 'someone-else', pushes: { P1: { status: 'owned', quantity: 2 } } })],
    ]);
    await mount();
    await settle();
    expect(mockRpcCalls.some(([, a]) => a.p_pinhunt_id === 'P1' || JSON.stringify(a).includes('"P1"'))).toBe(false);
  });
});

describe('setIso (#1098 part 2a)', () => {
  it('puts an owned pin on the ISO and keeps its copies; refuses with For Trade copies', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 2, forTrade: 0, iso: false }));
    let ok = false;
    await act(async () => { ok = api.setIso('P1', true, 'mint'); });
    expect(ok).toBe(true);
    expect(entry('P1')).toMatchObject({ owned: 2, iso: true, isoNote: 'mint', status: 'owned' });
    expect(api.counts).toMatchObject({ owned: 1, wanted: 1, copies: 2 });
    await act(async () => { ok = api.setIso('P1', false); });
    expect(entry('P1')).toMatchObject({ owned: 2, iso: false, isoNote: null });

    await act(async () => api.setHolding('P2', { owned: 1, forTrade: 1, iso: false }));
    await act(async () => { ok = api.setIso('P2', true); });
    expect(ok).toBe(false);
    expect(entry('P2')).toMatchObject({ forTrade: 1, iso: false });
  });

  it('never writes a split row while splits are off', async () => {
    await mount();
    await act(async () => api.setHolding('P1', { owned: 3, forTrade: 1, iso: false }));
    expect(entry('P1')).toMatchObject({ owned: 3, forTrade: 3 });
    await settle();
    expect(lastHoldingCall('P1')).toMatchObject({ p_total_owned_qty: 3, p_for_trade_qty: 3 });
  });
});

describe('perCopy: whether the server stores holdings', () => {
  it('is true once the pull shows the per-copy columns', async () => {
    await mount();
    await waitFor(() => expect(api.perCopy).toBe(true));
  });

  it('is false before migration 119 (legacy columns)', async () => {
    mockColumnsMissing = true;
    await mount();
    expect(api.perCopy).toBe(false);
  });

  it('turns false when a holding write falls back to the legacy RPC', async () => {
    await mount();
    expect(api.perCopy).toBe(true);
    mockHoldingFnMissing = true;
    await act(async () => api.setHolding('P1', { owned: 1, forTrade: 0, iso: false }));
    await settle();
    expect(api.perCopy).toBe(false);
  });
});
