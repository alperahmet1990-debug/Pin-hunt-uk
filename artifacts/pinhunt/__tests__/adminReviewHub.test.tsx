import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

// #927: the Review hub lane list and the one-card-at-a-time runner: counts,
// thumb buttons, a 5-second Undo before anything is sent, and a card coming
// back when sending fails.

jest.setTimeout(20_000);
const mockPush = jest.fn();
const mockParams: { lane?: string } = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => void) => { const React = jest.requireActual('react'); React.useEffect(cb, [cb]); },
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: null, userId: 'u', isConfigured: true }) }));
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(async () => {}), notificationAsync: jest.fn(async () => {}), ImpactFeedbackStyle: { Light: 'light' }, NotificationFeedbackType: { Success: 'success' } }));
jest.mock('@/lib/apiBase', () => ({ API_BASE: 'https://api.test/api' }));

import ReviewHubScreen from '../app/admin/review-hub';
import ReviewRunScreen from '../app/admin/review-run';
import { PICK_SEARCH_DELAY_MS } from '../lib/adminReview';

const summary = {
  lanes: [
    { key: 'reported_content', label: 'Reported content', count: 0 },
    { key: 'seller_matches', label: 'Seller photo matches', count: 2 },
    { key: 'contributed_photos', label: 'Contributed photos', count: 1 },
  ],
  total: 3,
};
const seller = (id: string, title: string) => ({
  lane: 'seller_matches', id, createdAt: null, title, theirImageUrl: 'https://x/their.jpg',
  pin: { pinhuntId: `PHUK-${id}`, title, imageUrl: null }, confidence: 0.94, source: 'Seller: Dream499',
  context: { batchId: 'b', suggestions: [{ pinhuntId: `PHUK-${id}`, title, imageUrl: null, confidence: 0.94 }, { pinhuntId: 'PHUK-5', title: 'Kuzco 2025', imageUrl: null, confidence: 0.61 }] },
});
const photo = { lane: 'contributed_photos', id: 'img-1', createdAt: null, title: 'Maleficent', theirImageUrl: 'https://x/m.jpg', pin: { pinhuntId: 'PHUK-2', title: 'Maleficent', imageUrl: null }, confidence: null, source: 'Collector @sam', context: {} };

let sent: Array<{ method: string; path: string; body?: unknown }>;
let failPath: string | null;
let searches: string[];
let sellerItems: unknown[];
beforeEach(() => {
  sent = [];
  searches = [];
  failPath = null;
  sellerItems = [seller('1', 'Stitch Hidden Disney 2026'), seller('3', 'Kuzco')];
  mockPush.mockClear();
  delete mockParams.lane;
  (globalThis as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.test/api', '');
    const method = init.method ?? 'GET';
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
    if (path === '/admin/review/summary') return json(200, summary);
    if (path.startsWith('/admin/review/seller_matches')) return json(200, { lane: 'seller_matches', label: 'Seller photo matches', items: sellerItems, total: sellerItems.length, nextCursor: null });
    if (path.startsWith('/admin/bulk-images/search')) {
      searches.push(path);
      if (path.includes('pinandpop')) return json(200, { results: [], pinAndPop: {}, pinAndPopLink: { id: '123', found: false, pageUrl: 'https://pinandpop.com/pins/123' } });
      return json(200, { results: [{ pinhuntId: 'PHUK-9', title: 'Kuzco Llama', collection: 'Emperor', imageUrl: null }], pinAndPop: {} });
    }
    if (path.startsWith('/admin/review/contributed_photos')) return json(200, { lane: 'contributed_photos', label: 'Contributed photos', items: [photo], total: 1, nextCursor: null });
    sent.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (path === failPath) return json(409, { error: 'Already reviewed.' });
    return json(200, {});
  });
});

describe('Review hub', () => {
  it('lists lanes with counts and starts reviewing', async () => {
    await render(<ReviewHubScreen />);
    expect(await screen.findByText('Seller photo matches')).toBeTruthy();
    expect(screen.getByTestId('review-total')).toHaveTextContent('3');
    expect(screen.getByLabelText('Contributed photos, 1 waiting')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('start-reviewing'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/admin/review-run', params: {} });
    await fireEvent.press(screen.getByTestId('lane-contributed_photos'));
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/admin/review-run', params: { lane: 'contributed_photos' } });
  });
});

describe('Review card', () => {
  afterEach(() => jest.useRealTimers());

  it('shows their photo against our pin, with confidence and source', async () => {
    await render(<ReviewRunScreen />);
    expect(await screen.findByText('Seller photo 1 of 2')).toBeTruthy();
    expect(screen.getByText('Stitch Hidden Disney 2026')).toBeTruthy();
    expect(screen.getByText('Matched 94% · no photo yet · Seller: Dream499')).toBeTruthy();
    expect(screen.getByText('Kuzco 2025 · 61%')).toBeTruthy();
    expect(screen.getByTestId('their-photo')).toBeTruthy();
    expect(screen.getByText('PHUK-1')).toBeTruthy();
  });

  it('Approve moves on at once and only sends after the 5-second Undo window', async () => {
    jest.useFakeTimers();
    await render(<ReviewRunScreen />);
    await screen.findByText('Seller photo 1 of 2');
    await fireEvent.press(screen.getByTestId('approve'));
    expect(await screen.findByText('Seller photo 2 of 2')).toBeTruthy();
    expect(sent).toEqual([]);
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(sent).toEqual([{ method: 'POST', path: '/admin/bulk-images/items/1/confirm', body: { pinhuntId: 'PHUK-1' } }]);
  });

  it('Undo puts the card back and sends nothing', async () => {
    jest.useFakeTimers();
    await render(<ReviewRunScreen />);
    await screen.findByText('Seller photo 1 of 2');
    await fireEvent.press(screen.getByTestId('reject'));
    await screen.findByText('Seller photo 2 of 2');
    await fireEvent.press(screen.getByTestId('undo'));
    expect(await screen.findByText('Seller photo 1 of 2')).toBeTruthy();
    await act(async () => { jest.advanceTimersByTime(6000); });
    expect(sent).toEqual([]);
  });

  it('leaving with a held decision sends it, and a failure is said, not dropped', async () => {
    const { Alert } = require('react-native');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    failPath = '/admin/bulk-images/items/1/confirm';
    const { unmount } = await render(<ReviewRunScreen />);
    await screen.findByText('Seller photo 1 of 2');
    await fireEvent.press(screen.getByTestId('approve'));
    await screen.findByText('Seller photo 2 of 2');
    unmount();
    await waitFor(() => expect(alert).toHaveBeenCalledWith('Not sent', expect.stringContaining('Already reviewed.')));
    expect(sent.map((x) => x.path)).toEqual(['/admin/bulk-images/items/1/confirm']);
    alert.mockRestore();
  });

  it('an odd id stays inside its path segment', async () => {
    sellerItems = [seller('../../x', 'Odd'), seller('3', 'Kuzco')];
    await render(<ReviewRunScreen />);
    await screen.findByText('Seller photo 1 of 2');
    await fireEvent.press(screen.getByTestId('approve'));
    await screen.findByText('Seller photo 2 of 2');
    await fireEvent.press(screen.getByTestId('reject'));
    await waitFor(() => expect(sent.map((x) => x.path)).toEqual(['/admin/bulk-images/items/..%2F..%2Fx/confirm']));
  });

  it('a second decision sends the first straight away', async () => {
    jest.useFakeTimers();
    await render(<ReviewRunScreen />);
    await screen.findByText('Seller photo 1 of 2');
    await fireEvent.press(screen.getByTestId('approve'));
    await screen.findByText('Seller photo 2 of 2');
    await fireEvent.press(screen.getByTestId('reject'));
    await waitFor(() => expect(sent.map((s) => s.path)).toEqual(['/admin/bulk-images/items/1/confirm']));
  });

  it('Different pin picks a suggestion or a search result', async () => {
    jest.useFakeTimers();
    await render(<ReviewRunScreen />);
    await screen.findByText('Seller photo 1 of 2');
    await fireEvent.press(screen.getByTestId('middle'));
    await fireEvent.changeText(screen.getByTestId('pin-search'), 'kuzco');
    await act(async () => { jest.advanceTimersByTime(PICK_SEARCH_DELAY_MS); });
    expect(searches).toEqual(['/admin/bulk-images/search?q=kuzco']);
    expect(await screen.findByText('PHUK-9 · Emperor')).toBeTruthy();
    await fireEvent.press(await screen.findByTestId('use-PHUK-9'));
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(sent).toEqual([{ method: 'POST', path: '/admin/bulk-images/items/1/confirm', body: { pinhuntId: 'PHUK-9', method: 'manual_search' } }]);
  });

  it('Different pin uses the bulk matcher search, so a Pin & Pop link is explained', async () => {
    jest.useFakeTimers();
    await render(<ReviewRunScreen />);
    await screen.findByText('Seller photo 1 of 2');
    await fireEvent.press(screen.getByTestId('middle'));
    await fireEvent.changeText(screen.getByTestId('pin-search'), 'https://pinandpop.com/pins/123');
    await act(async () => { jest.advanceTimersByTime(PICK_SEARCH_DELAY_MS); });
    expect(searches).toEqual([`/admin/bulk-images/search?q=${encodeURIComponent('https://pinandpop.com/pins/123')}`]);
    expect(await screen.findByTestId('pick-pinandpop')).toHaveTextContent(/isn't linked to any catalogue pin yet/);
    expect(sent).toEqual([]);
  });

  it('a failed send brings the card back with the reason', async () => {
    jest.useFakeTimers();
    failPath = '/admin/bulk-images/items/1/confirm';
    await render(<ReviewRunScreen />);
    await screen.findByText('Seller photo 1 of 2');
    await fireEvent.press(screen.getByTestId('approve'));
    await screen.findByText('Seller photo 2 of 2');
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(await screen.findByTestId('review-notice')).toHaveTextContent(/Couldn't approve: Already reviewed\. It's back in the queue\./);
    expect(screen.getByText('Seller photo 1 of 2')).toBeTruthy();
  });

  it('runs on to the next lane, and Reject asks for a reason where the lane has them', async () => {
    jest.useFakeTimers();
    sellerItems = [seller('1', 'Stitch')];
    await render(<ReviewRunScreen />);
    await screen.findByText('Seller photo 1 of 1');
    await fireEvent.press(screen.getByTestId('approve'));
    expect(await screen.findByText('Contributed photo 1 of 1')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('reject'));
    await fireEvent.press(screen.getByTestId('reason-Blurry'));
    expect(await screen.findByText('All done. Nothing else is waiting.')).toBeTruthy();
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(sent.map((s) => [s.path, s.body])).toEqual([
      ['/admin/bulk-images/items/1/confirm', { pinhuntId: 'PHUK-1' }],
      ['/admin/pin-images/img-1/reject', { reviewerNotes: 'Blurry' }],
    ]);
  });

  it('starts at the lane it was opened for', async () => {
    mockParams.lane = 'contributed_photos';
    await render(<ReviewRunScreen />);
    expect(await screen.findByText('Contributed photo 1 of 1')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('middle'));
    expect(mockPush).toHaveBeenCalledWith('/admin/contributed-images');
  });
});

describe("Review card: a collector's board crop (#929)", () => {
  afterEach(() => jest.useRealTimers());
  const crop = (boardImageUrl: string | null) => ({
    lane: 'board_photos', id: 'img-c1', createdAt: null, title: 'Kuzco', theirImageUrl: 'https://x/crop.jpg',
    pin: { pinhuntId: 'PHUK-1', title: 'Kuzco', imageUrl: null }, confidence: 0.88, source: 'Collector @sam · board scan',
    context: { kind: 'collector_crop', boardScanId: 'cb-1', boardImageUrl, verified: true, pinHasPhoto: false },
  });
  function withBoardLane(items: unknown[]) {
    const base = (globalThis as any).fetch;
    (globalThis as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
      if (url.endsWith('/admin/review/summary')) {
        return { ok: true, status: 200, json: async () => ({ lanes: [{ key: 'board_photos', label: 'Board photos', count: items.length }], total: items.length }) };
      }
      if (url.includes('/admin/review/board_photos')) {
        return { ok: true, status: 200, json: async () => ({ lane: 'board_photos', label: 'Board photos', items, total: items.length, nextCursor: null }) };
      }
      return base(url, init);
    });
    mockParams.lane = 'board_photos';
  }

  it('shows the crop, the board it came from and a note that it is not cleaned', async () => {
    withBoardLane([crop('https://x/board.jpg')]);
    await render(<ReviewRunScreen />);
    expect(await screen.findByText('Board photo 1 of 1')).toBeTruthy();
    expect(screen.getByText('Matched 88% · picture-checked · no photo yet · Collector @sam · board scan')).toBeTruthy();
    expect(screen.getByTestId('collector-crop-note')).toBeTruthy();
    expect(screen.getByTestId('board-context')).toBeTruthy();
    expect(screen.getByLabelText("The collector's whole board")).toBeTruthy();
    expect(screen.queryByText(/waits for clean-up/)).toBeNull();
    expect(screen.getByLabelText('Open')).toBeTruthy();
  });

  it('says so when the board has been deleted', async () => {
    withBoardLane([crop(null)]);
    await render(<ReviewRunScreen />);
    expect(await screen.findByText(/The board photo has been deleted/)).toBeTruthy();
  });

  it('Approve publishes it as a contribution after the Undo window', async () => {
    jest.useFakeTimers();
    withBoardLane([crop('https://x/board.jpg')]);
    await render(<ReviewRunScreen />);
    await screen.findByText('Board photo 1 of 1');
    await fireEvent.press(screen.getByTestId('approve'));
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(sent).toEqual([{ method: 'POST', path: '/admin/pin-images/img-c1/approve', body: { seenImageUrl: null } }]);
  });
});
