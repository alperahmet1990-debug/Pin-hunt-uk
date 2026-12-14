/**
 * Split counts (#1098 part 2b) against the real CollectionProvider, with
 * PER_COPY_SPLITS turned on as it will be once #1092 step 2 is applied.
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
