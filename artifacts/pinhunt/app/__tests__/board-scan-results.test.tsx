import React from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react-native';

const mockSetStatuses = jest.fn();
const mockToast = jest.fn();
const mockPush = jest.fn();
let mockCollection: Record<string, { status: string }> = {};

jest.mock('expo-router', () => {
  const R = jest.requireActual('react');
  return {
    useLocalSearchParams: () => ({ id: 'board-1' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
    useFocusEffect: (cb: () => void | (() => void)) => R.useEffect(cb, [cb]),
  };
});
jest.mock('expo-file-system/legacy', () => ({ cacheDirectory: null, downloadAsync: jest.fn() }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/hooks/useColors', () => ({ useColors: () => new Proxy({}, { get: () => '#000000' }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'tok', user: { id: 'u1' } } }) }));
jest.mock('@/context/CollectionContext', () => ({
  useCollection: () => ({ collection: mockCollection, setStatuses: mockSetStatuses }),
}));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: mockToast }) }));
jest.mock('@/components/ui/ScreenContainer', () => ({ ScreenContainer: ({ children }: { children: React.ReactNode }) => children }));
jest.mock('@/lib/recentBoardScans', () => ({ forgetBoard: jest.fn() }));
let mockFlag = { enabled: true, loading: false };
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => mockFlag }));
jest.mock('@/components/FeatureOffRedirect', () => {
  const { Text } = require('react-native');
  return { FeatureOffRedirect: () => <Text>feature-off</Text> };
});

import BoardScanResults from '../board-scan/[id]';

const cand = (pinId: string, title: string, confidence: number, imageUrl: string | null = `https://proj/${pinId}.jpg`) => ({
  pinId, title, collection: 'Castle Series', confidence, checkedAgainstPhoto: true, imageUrl,
});
const board = (o: Record<string, unknown> = {}) => ({
  id: 'board-1', status: 'done', processing: false, error: null, createdAt: '2026-12-08T10:00:00Z', imageUrl: null,
  pinCount: 4, pinLimitReached: false, maxPins: 60, costLimitReached: false, deleteAfter: '', ...o,
});
const DONE = {
  board: board(),
  pins: [
    { id: 'i1', position: 1, cropUrl: null, matchStatus: 'suggested', note: null, sent: false, candidates: [cand('PHUK-1', 'Castle Fireworks', 90)] },
    { id: 'i2', position: 2, cropUrl: null, matchStatus: 'suggested', note: null, sent: false, candidates: [cand('PHUK-2', 'Stitch Pirate', 85)] },
    { id: 'i3', position: 3, cropUrl: null, matchStatus: 'suggested', note: null, sent: false, candidates: [cand('PHUK-3', 'Hitchhiker', 88, null)] },
    { id: 'i4', position: 4, cropUrl: null, matchStatus: 'suggested', note: null, sent: false, candidates: [cand('PHUK-4', 'Balloon Red', 50), cand('PHUK-5', 'Balloon Blue', 45)] },
  ],
};

const realFetch = globalThis.fetch;
let answers: Array<{ status: number; body: unknown }>;
let calls: Array<{ url: string; init: RequestInit }>;

beforeEach(() => {
  jest.clearAllMocks();
  mockFlag = { enabled: true, loading: false };
  mockCollection = {};
  calls = [];
  answers = [];
  globalThis.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const a = answers.length > 1 ? answers.shift()! : answers[0];
    return { ok: a.status < 400, status: a.status, json: async () => a.body } as Response;
  }) as unknown as typeof fetch;
});
afterAll(() => { globalThis.fetch = realFetch; });

describe('board scan results (#924)', () => {
  it('a link to a board leaves, and fetches nothing, with the feature off', async () => {
    mockFlag = { enabled: false, loading: false };
    answers = [{ status: 200, body: DONE }];
    const screen = await render(<BoardScanResults />);
    expect(screen.getByText('feature-off')).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('shows progress while the board is processing', async () => {
    answers = [{ status: 200, body: { board: board({ status: 'matching', processing: true }), pins: [{ ...DONE.pins[0], matchStatus: 'pending' }, DONE.pins[1]] } }];
    const screen = await render(<BoardScanResults />);
    await waitFor(() => expect(screen.getByText('Looking at your board…')).toBeTruthy());
    expect(screen.getByText(/Found 2 pins, checked 1/)).toBeTruthy();
  });

  it('shows the three groups and ticks the matched pins', async () => {
    answers = [{ status: 200, body: DONE }];
    const screen = await render(<BoardScanResults />);
    await waitFor(() => expect(screen.getByText('We found 4 pins on your board')).toBeTruthy());
    expect(screen.getByText('Matched (2)')).toBeTruthy();
    expect(screen.getByText('Matched, needs a photo (1)')).toBeTruthy();
    expect(screen.getByText('Not sure (1)')).toBeTruthy();
    expect(screen.getByText('Add 3 to collection')).toBeTruthy();
  });

  it('adds the ticked pins as the chosen state', async () => {
    answers = [{ status: 200, body: DONE }];
    const screen = await render(<BoardScanResults />);
    await waitFor(() => expect(screen.getByText('Add 3 to collection')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Stitch Pirate, Castle Series'));
    await fireEvent.press(screen.getByText('For Trade'));
    await fireEvent.press(screen.getByText('Add 2 to collection'));
    expect(mockSetStatuses).toHaveBeenCalledWith(['PHUK-1', 'PHUK-3'], 'for_trade');
    expect(mockToast).toHaveBeenCalledWith({ message: 'Added 2 as For Trade.' });
  });

  it('ISO leaves a pin that is already owned in Owned', async () => {
    mockCollection = { 'PHUK-1': { status: 'owned' } };
    answers = [{ status: 200, body: DONE }];
    const screen = await render(<BoardScanResults />);
    // An owned pin isn't ticked to start with; tick it on purpose.
    await waitFor(() => expect(screen.getByText('Add 2 to collection')).toBeTruthy());
    await fireEvent.press(screen.getByLabelText('Castle Fireworks, Castle Series, in your collection as Owned'));
    await fireEvent.press(screen.getByText('ISO'));
    await fireEvent.press(screen.getByText('Add 3 to collection'));
    expect(mockSetStatuses).toHaveBeenCalledWith(['PHUK-2', 'PHUK-3'], 'wanted');
    expect(mockToast.mock.calls[0][0].message).toContain('1 already in your collection, so not added to ISO.');
  });

  it('picking a guess moves a Not sure pin into Matched and ticks it', async () => {
    answers = [{ status: 200, body: DONE }];
    const screen = await render(<BoardScanResults />);
    await waitFor(() => expect(screen.getByText('Not sure (1)')).toBeTruthy());
    await fireEvent.press(screen.getByText('Balloon Blue · Castle Series'));
    expect(screen.getByText('Matched (3)')).toBeTruthy();
    expect(screen.queryByText(/Not sure/)).toBeNull();
    expect(screen.getByText('Add 4 to collection')).toBeTruthy();
  });

  it('sends a crop only after the rights tick, as a pending contribution', async () => {
    answers = [{ status: 200, body: DONE }];
    const screen = await render(<BoardScanResults />);
    await waitFor(() => expect(screen.getByText('Send this photo')).toBeTruthy());
    await fireEvent.press(screen.getByText('Send this photo'));
    expect(calls.some((c) => c.url.endsWith('/send'))).toBe(false);
    answers = [{ status: 200, body: { sent: true, imageId: 'img1' } }, { status: 200, body: DONE }];
    await act(async () => { fireEvent.press(screen.getByText('Send photo')); });
    const send = calls.find((c) => c.url.endsWith('/scan/board/board-1/pins/i3/send'));
    expect(send).toBeTruthy();
    expect(JSON.parse(String(send!.init.body))).toEqual({ pinId: 'PHUK-3', consentGranted: true });
    expect(mockToast).toHaveBeenCalledWith({ message: 'Sent for review. Thank you!' });
  });

  it('shows the pin limit and cost limit notes', async () => {
    answers = [{ status: 200, body: { ...DONE, board: board({ pinLimitReached: true, costLimitReached: true }) } }];
    const screen = await render(<BoardScanResults />);
    await waitFor(() => expect(screen.getByText(/We looked at the first 60 pins/)).toBeTruthy());
    expect(screen.getByText(/reached its scanning limit/)).toBeTruthy();
  });

  it("another collector's board, or one deleted after 30 days, is gone and leaves the recent list", async () => {
    answers = [{ status: 404, body: { error: 'Board not found', code: 'not_found' } }];
    const screen = await render(<BoardScanResults />);
    await waitFor(() => expect(screen.getByText("This board isn't here any more")).toBeTruthy());
    expect(jest.requireMock('@/lib/recentBoardScans').forgetBoard).toHaveBeenCalledWith('u1', 'board-1');
  });
});
