import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { approveBatch, CALL_TIMEOUT_MS, type ReviewItem } from '@/lib/adminReview';

// #928: approve the confident seller or board matches as a batch. Only what
// the server offers as confident is shown; tiles tapped out aren't sent and
// stay in the queue.

jest.setTimeout(20_000);
const mockReplace = jest.fn();
const mockParams: { lane?: string } = { lane: 'seller_matches' };
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace, back: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));
jest.mock('expo-haptics', () => ({ selectionAsync: jest.fn(async () => {}), notificationAsync: jest.fn(async () => {}), NotificationFeedbackType: { Success: 'success' } }));
jest.mock('@/lib/apiBase', () => ({ API_BASE: 'https://api.test/api' }));

import ReviewBatchScreen from '../app/admin/review-batch';

const seller = (id: string, batchId = 'b-1'): ReviewItem => ({
  lane: 'seller_matches', id, createdAt: null, title: `Pin ${id}`, theirImageUrl: null,
  pin: { pinhuntId: `PHUK-${id}`, title: `Pin ${id}`, imageUrl: null }, confidence: 0.96, source: 'Seller: SampleSellerC', context: { batchId },
});
const board = (id: string): ReviewItem => ({
  lane: 'board_photos', id, createdAt: null, title: `Crop ${id}`, theirImageUrl: null,
  pin: { pinhuntId: `PHUK-${id}`, title: `Crop ${id}`, imageUrl: null }, confidence: 0.9, source: 'Board: Alicia', context: { boardScanId: 'bs-1' },
});

let sent: Array<{ method: string; path: string; body?: unknown }>;
let offered: ReviewItem[];
let replies: Record<string, { status: number; body: unknown }>;
beforeEach(() => {
  sent = [];
  replies = {};
  offered = [seller('1'), seller('2'), seller('3', 'b-2')];
  mockParams.lane = 'seller_matches';
  mockReplace.mockClear();
  (globalThis as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.test/api', '');
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
    if (path.endsWith('/confident')) return json(200, { lane: mockParams.lane, items: offered });
    sent.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const r = replies[path];
    if (r) return json(r.status, r.body);
    if (path.includes('confirm-confident')) {
      const ids = (JSON.parse(String(init.body)).itemIds as string[]);
      return json(200, { confirmed: ids.length, left: 0 });
    }
    return json(200, {});
  });
});

describe('batch grid', () => {
  it('shows only the confident matches the server offers, all selected', async () => {
    await render(<ReviewBatchScreen />);
    expect(await screen.findByText('3 confident seller photos. Tap any that look wrong to leave them out; they stay in the queue.')).toBeTruthy();
    expect(screen.getByTestId('approve-all')).toHaveTextContent('Approve 3');
    expect(sent).toEqual([]);
  });

  it('a tapped-out tile is not sent and stays in the queue; the rest go per matcher batch', async () => {
    await render(<ReviewBatchScreen />);
    await screen.findByTestId('tile-2');
    await fireEvent.press(screen.getByTestId('tile-2'));
    expect(screen.getByTestId('approve-all')).toHaveTextContent('Approve 2');
    await fireEvent.press(screen.getByTestId('approve-all'));
    expect(await screen.findByTestId('batch-result')).toHaveTextContent(/2 approved/);
    expect(sent).toEqual([
      { method: 'POST', path: '/admin/bulk-images/batches/b-1/confirm-confident', body: { itemIds: ['1'] } },
      { method: 'POST', path: '/admin/bulk-images/batches/b-2/confirm-confident', body: { itemIds: ['3'] } },
    ]);
    await fireEvent.press(screen.getByTestId('back-to-review'));
    expect(mockReplace).toHaveBeenCalledWith({ pathname: '/admin/review-run', params: { lane: 'seller_matches' } });
  });

  it('tapping a tile again puts it back; with everything out there is nothing to approve', async () => {
    offered = [seller('1')];
    await render(<ReviewBatchScreen />);
    await screen.findByTestId('tile-1');
    await fireEvent.press(screen.getByTestId('tile-1'));
    expect(screen.getByTestId('approve-all')).toHaveTextContent('Nothing selected');
    await fireEvent.press(screen.getByTestId('tile-1'));
    expect(screen.getByTestId('approve-all')).toHaveTextContent('Approve 1');
  });

  it('board photos are published one by one; ones the server refuses are reported and left', async () => {
    mockParams.lane = 'board_photos';
    offered = [board('a'), board('b')];
    replies['/admin/board-scans/bs-1/items/b/approve'] = { status: 409, body: { error: 'Clean the photo before approving it.' } };
    await render(<ReviewBatchScreen />);
    await screen.findByTestId('tile-a');
    await fireEvent.press(screen.getByTestId('approve-all'));
    expect(await screen.findByTestId('batch-result')).toHaveTextContent(/1 approved · 1 left for one-by-one review/);
    expect(screen.getByText('Crop b: Clean the photo before approving it.')).toBeTruthy();
    expect(sent.map((s) => [s.path, s.body])).toEqual([
      ['/admin/board-scans/bs-1/items/a/approve', { pinId: 'PHUK-a' }],
      ['/admin/board-scans/bs-1/items/b/approve', { pinId: 'PHUK-b' }],
    ]);
  });

  it('other lanes have no batch approval', async () => {
    mockParams.lane = 'contributed_photos';
    await render(<ReviewBatchScreen />);
    expect(screen.getByText('Batch approval is for seller and board photos.')).toBeTruthy();
  });
});

describe('approveBatch', () => {
  it('counts what the matcher left for one-by-one review', async () => {
    replies['/admin/bulk-images/batches/b-1/confirm-confident'] = { status: 200, body: { confirmed: 1, left: 1 } };
    expect(await approveBatch('t', [seller('1'), seller('2')])).toEqual({ approved: 1, left: 1, problems: [] });
  });

  it('odd ids stay inside their path segment', async () => {
    const odd = { ...board('x/../y'), context: { boardScanId: 'bs/../1' } };
    await approveBatch('t', [seller('1', 'b/../2'), odd]);
    expect(sent.map((x) => x.path)).toEqual([
      '/admin/bulk-images/batches/b%2F..%2F2/confirm-confident',
      '/admin/board-scans/bs%2F..%2F1/items/x%2F..%2Fy/approve',
    ]);
  });

  it('a board photo with no scan or pin is left, not sent', async () => {
    const noScan = { ...board('a'), context: {} };
    expect(await approveBatch('t', [noScan])).toEqual({ approved: 0, left: 1, problems: [] });
    expect(sent).toEqual([]);
  });

  it('a timeout says it may have gone through, not that it failed', async () => {
    jest.useFakeTimers();
    try {
      (globalThis as any).fetch = jest.fn((_url: string, init: RequestInit = {}) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }));
      const pending = approveBatch('t', [seller('1')]);
      jest.advanceTimersByTime(CALL_TIMEOUT_MS);
      const r = await pending;
      expect(r.left).toBe(1);
      expect(r.problems[0]).toMatch(/may have gone through/);
    } finally {
      jest.useRealTimers();
    }
  });
});
