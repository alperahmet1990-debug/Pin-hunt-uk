import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// #929: a photo a collector sent from their own board scan shows in Board
// photos with their whole board, and its buttons are Contributed photos' ones
// (the pin-images routes). A collector's board is never edited from here.

jest.setTimeout(20_000);
const mockPush = jest.fn();
const mockParams: { lane?: string } = { lane: 'board_photos' };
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

import ReviewRunScreen from '../app/admin/review-run';
import { approveFor, isCollectorBoardPhoto, LANE_SPECS, rejectFor, specFor, type ReviewItem } from '../lib/adminReview';

const sent = (over: Partial<ReviewItem> = {}): ReviewItem => ({
  lane: 'board_photos', id: 'img-sent', createdAt: null, title: 'Maleficent', theirImageUrl: 'https://x/crop.jpg',
  pin: { pinhuntId: 'PHUK-2', title: 'Maleficent', imageUrl: 'https://cdn.test/2.jpg' }, confidence: 0.88, source: 'Board: @sam',
  context: { kind: 'collector_sent', boardImageUrl: 'https://x/board.jpg', boardScanId: 'cb-1', boardItemId: 'ci-1', pinHasPhoto: true },
  ...over,
});
const bench: ReviewItem = {
  lane: 'board_photos', id: 'bi-1', createdAt: null, title: 'Kuzco', theirImageUrl: 'https://x/bi.jpg',
  pin: { pinhuntId: 'PHUK-1', title: 'Kuzco', imageUrl: null }, confidence: 0.72, source: 'Board: Alicia',
  context: { boardScanId: 'bs-1', cleaned: false, publicDisplayAllowed: true },
};

let calls: Array<{ method: string; path: string; body?: unknown }>;
let laneItems: ReviewItem[];
beforeEach(() => {
  calls = [];
  laneItems = [sent(), bench];
  mockPush.mockClear();
  (globalThis as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    const path = url.replace('https://api.test/api', '');
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
    if (path === '/admin/review/summary') return json(200, { lanes: [{ key: 'board_photos', label: 'Board photos', count: laneItems.length }], total: laneItems.length });
    if (path.startsWith('/admin/review/board_photos')) return json(200, { lane: 'board_photos', label: 'Board photos', items: laneItems, total: laneItems.length, nextCursor: null });
    calls.push({ method: init.method ?? 'GET', path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    return json(200, {});
  });
});
afterEach(() => jest.useRealTimers());

describe("a collector's board photo: buttons", () => {
  const ctx = (extra: object = {}) => ({ token: 't', repo: null, ...extra });

  it('Approve and Reject use the contributed-photo routes, never the board routes', async () => {
    const item = sent();
    await approveFor(item).run!(item, ctx());
    await rejectFor(item).run!(item, ctx({ reason: 'Blurry' }));
    expect(calls).toEqual([
      { method: 'POST', path: '/admin/pin-images/img-sent/approve', body: { seenImageUrl: 'https://cdn.test/2.jpg' } },
      { method: 'POST', path: '/admin/pin-images/img-sent/reject', body: { reviewerNotes: 'Blurry' } },
    ]);
    expect(calls.some((c) => c.path.includes('board-scans'))).toBe(false);
  });

  it('the middle button opens Contributed Photos; a wrong match is rejected as "Wrong pin"', () => {
    const middle = specFor(sent()).middle;
    expect(middle.kind).toBe('open');
    if (middle.kind === 'open') expect(middle.href(sent())).toBe('/admin/contributed-images');
    expect(specFor(sent()).noun).toBe('Board photo');
    expect(rejectFor(sent()).reasons).toEqual(LANE_SPECS.contributed_photos.reject.reasons);
    expect(rejectFor(sent()).reasons).toContain('Wrong pin');
  });

  it('our own bench crops keep the board buttons', async () => {
    expect(isCollectorBoardPhoto(bench)).toBe(false);
    expect(specFor(bench)).toBe(LANE_SPECS.board_photos);
    await approveFor(bench).run!(bench, ctx());
    expect(calls).toEqual([{ method: 'PATCH', path: '/admin/board-scans/bs-1/items/bi-1', body: { action: 'set_pin', pinId: 'PHUK-1' } }]);
  });
});

describe("a collector's board photo: the card", () => {
  it('shows their crop against our pin and their whole board, without the clean-up note', async () => {
    await render(<ReviewRunScreen />);
    expect(await screen.findByText('Board photo 1 of 2')).toBeTruthy();
    expect(screen.getByText('Matched 88% · Board: @sam')).toBeTruthy();
    expect(screen.getByTestId('their-photo')).toBeTruthy();
    expect(screen.getByText('PHUK-2')).toBeTruthy();
    expect(screen.getByTestId('board-context')).toBeTruthy();
    expect(screen.getByText('Sent from their board')).toBeTruthy();
    expect(screen.getByLabelText('Their whole board')).toBeTruthy();
    expect(screen.queryByText(/isn't cleaned yet/)).toBeNull();
    expect(screen.getByLabelText('Open')).toBeTruthy();
  });

  it('offers no batch approval on a collector photo (with only collector scanning on, there is none)', async () => {
    laneItems = [sent()];
    await render(<ReviewRunScreen />);
    expect(await screen.findByText('Board photo 1 of 1')).toBeTruthy();
    expect(screen.queryByTestId('open-batch')).toBeNull();
  });

  it('says when the board has been deleted', async () => {
    laneItems = [sent({ context: { kind: 'collector_sent', boardImageUrl: null, boardScanId: null, boardItemId: null } })];
    await render(<ReviewRunScreen />);
    expect(await screen.findByText('Board photo 1 of 1')).toBeTruthy();
    expect(screen.getByText('The board has been deleted (boards are kept for 30 days).')).toBeTruthy();
  });

  it('Approve sends the contributed-photo approval after the Undo window', async () => {
    jest.useFakeTimers();
    await render(<ReviewRunScreen />);
    await screen.findByText('Board photo 1 of 2');
    await fireEvent.press(screen.getByTestId('approve'));
    await screen.findByText('Board photo 2 of 2');
    expect(calls).toEqual([]);
    await act(async () => { jest.advanceTimersByTime(5000); });
    expect(calls).toEqual([{ method: 'POST', path: '/admin/pin-images/img-sent/approve', body: { seenImageUrl: 'https://cdn.test/2.jpg' } }]);
  });

  it('our own bench crop that follows still shows the board-scan card', async () => {
    laneItems = [bench];
    await render(<ReviewRunScreen />);
    expect(await screen.findByText('Board photo 1 of 1')).toBeTruthy();
    expect(screen.queryByTestId('board-context')).toBeNull();
    expect(screen.getByText(/isn't cleaned yet/)).toBeTruthy();
    expect(screen.getByLabelText('Different pin')).toBeTruthy();
    expect(screen.getByTestId('open-batch')).toBeTruthy();
  });
});
