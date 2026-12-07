import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import AdminBoardScansScreen from '../app/admin/board-scans';
import { BOARD_UPLOAD_TIMEOUT_MS, bindBoardUploadsToUser, getBoardUploads, queueBoards, resetBoardUploadsForTests, type BoardPermission } from '@/lib/boardUploadQueue';
import { describeBoardPermission, parseBoardPermission } from '@/lib/boardPermissionMemory';

// Admin "Drop boards" (#926): up to 20 photos in one go, the last permission
// answers reused in one tap, and an upload queue that keeps sending when the
// screen is left.

jest.setTimeout(20_000);

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  useFocusEffect: (cb: () => void) => { const React = jest.requireActual('react'); React.useEffect(cb, [cb]); },
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' }, user: { id: 'admin-1' } }) }));
jest.mock('expo-image-picker', () => ({}));
jest.mock('@/components/PictureIndexCard', () => () => null);

const mockPick = jest.fn();
jest.mock('@/utils/bulkImageUpload', () => ({
  pickPhotos: (limit: number) => mockPick(limit),
  preparePhoto: async (source: string) => ({ base64: `b64:${source}`, sha256: null }),
}));

const photos = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => ({ key: `k${from + i}`, name: `board-${from + i}.jpg`, source: `file:///board-${from + i}.jpg` }));

const own: BoardPermission = { basis: 'own_photo', processing: true, publicDisplay: true, notThirdPartyCatalogue: true };

type Reply = { status?: number; body?: unknown };
let posts: Array<{ body: Record<string, unknown> }> = [];
let inFlight = 0;
let maxInFlight = 0;
let replyFor: (n: number) => Reply = (n) => ({ status: 202, body: { scan: { id: `scan-${n}` }, duplicate: false } });
/** Hold POSTs until release() when set. */
let gate: Promise<void> | null = null;
let release: () => void = () => {};

beforeEach(async () => {
  jest.clearAllMocks();
  resetBoardUploadsForTests();
  await AsyncStorage.clear();
  posts = [];
  inFlight = 0;
  maxInFlight = 0;
  gate = null;
  replyFor = (n) => ({ status: 202, body: { scan: { id: `scan-${n}` }, duplicate: false } });
  globalThis.fetch = jest.fn(async (_url: string, init?: { method?: string; body?: string }) => {
    if (init?.method !== 'POST') return { ok: true, status: 200, json: async () => ({ scans: [] }) };
    const body = JSON.parse(init.body ?? '{}');
    posts.push({ body });
    const n = posts.length;
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (gate) await gate;
    inFlight--;
    const r = replyFor(n);
    const status = r.status ?? 202;
    return { ok: status < 400, status, json: async () => r.body ?? {} };
  }) as unknown as typeof fetch;
});

const settle = () => waitFor(() => expect(getBoardUploads().every((u) => u.state !== 'waiting' && u.state !== 'sending')).toBe(true));

describe('the board upload queue', () => {
  it('sends ten photos one at a time with the same permission record, labels numbered', async () => {
    queueBoards('admin-1', 'token', photos(10), { title: 'Toy Story', setHint: 'Tails of Friendship', permission: own });
    await settle();
    expect(posts).toHaveLength(10);
    expect(maxInFlight).toBe(1);
    expect(posts.map((p) => p.body.title)).toEqual(Array.from({ length: 10 }, (_, i) => `Toy Story ${i + 1}`));
    expect(posts[0].body).toMatchObject({ imageBase64: 'b64:file:///board-1.jpg', setHint: 'Tails of Friendship', permission: own });
    expect(posts.every((p) => JSON.stringify(p.body.permission) === JSON.stringify(own))).toBe(true);
    expect(getBoardUploads().map((u) => [u.state, u.scanId])).toEqual(Array.from({ length: 10 }, (_, i) => ['sent', `scan-${i + 1}`]));
    expect(getBoardUploads()[1].name).toBe('2. board-2.jpg');
  });

  it('a single photo keeps its label as typed', async () => {
    queueBoards('admin-1', 'token', photos(1), { title: 'Toy Story', permission: own });
    await settle();
    expect(posts[0].body.title).toBe('Toy Story');
  });

  it('stops at the daily limit, marking the rest not sent with the reason; Try again sends one again', async () => {
    replyFor = (n) => (n >= 3 ? { status: 429, body: { error: 'Daily limit of 40 boards reached.' } } : { body: { scan: { id: `scan-${n}` } } });
    queueBoards('admin-1', 'token', photos(5), { permission: own });
    await settle();
    expect(posts).toHaveLength(3);
    expect(getBoardUploads().map((u) => u.state)).toEqual(['sent', 'sent', 'failed', 'failed', 'failed']);
    expect(getBoardUploads()[4].error).toBe('Daily limit of 40 boards reached.');

    replyFor = (n) => ({ body: { scan: { id: `scan-${n}` } } });
    const { retryBoard } = jest.requireActual('@/lib/boardUploadQueue') as typeof import('@/lib/boardUploadQueue');
    retryBoard(getBoardUploads()[2].key, 'token');
    await settle();
    expect(posts).toHaveLength(4);
    expect(getBoardUploads().map((u) => u.state)).toEqual(['sent', 'sent', 'sent', 'failed', 'failed']);
  });

  it('one bad photo does not stop the rest', async () => {
    replyFor = (n) => (n === 2 ? { status: 400, body: { error: "That file couldn't be read as a photo." } } : { body: { scan: { id: `scan-${n}` } } });
    queueBoards('admin-1', 'token', photos(3), { permission: own });
    await settle();
    expect(getBoardUploads().map((u) => u.state)).toEqual(['sent', 'failed', 'sent']);
  });

  it('stops, with the reason, when board scanning is off on the server', async () => {
    replyFor = () => ({ status: 404, body: { error: 'Not found' } });
    queueBoards('admin-1', 'token', photos(3), { permission: own });
    await settle();
    expect(posts).toHaveLength(1);
    expect(getBoardUploads().map((u) => u.state)).toEqual(['failed', 'failed', 'failed']);
    expect(getBoardUploads()[2].error).toMatch(/not switched on/);
  });

  it('a request with no answer fails after the timeout, says it may have arrived, and the queue moves on', async () => {
    jest.useFakeTimers();
    try {
      let n = 0;
      globalThis.fetch = jest.fn((_url: string, init: { signal: AbortSignal; body: string }) => {
        n++;
        posts.push({ body: JSON.parse(init.body) });
        if (n > 1) return Promise.resolve({ ok: true, status: 202, json: async () => ({ scan: { id: 'scan-2' } }) });
        return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      }) as unknown as typeof fetch;
      queueBoards('admin-1', 'token', photos(2), { permission: own });
      await act(async () => { await Promise.resolve(); await Promise.resolve(); });
      expect(getBoardUploads()[0].state).toBe('sending');
      await act(async () => { jest.advanceTimersByTime(BOARD_UPLOAD_TIMEOUT_MS); });
      for (let i = 0; i < 10; i++) await act(async () => { await Promise.resolve(); });
      expect(getBoardUploads()[0]).toMatchObject({ state: 'failed', error: expect.stringMatching(/may have arrived/) });
      expect(getBoardUploads()[1].state).toBe('sent');
    } finally {
      jest.useRealTimers();
    }
  });

  it("another account doesn't see or keep sending the last one's photos", async () => {
    gate = new Promise(() => {}); // the first upload never answers
    queueBoards('admin-1', 'token', photos(3), { permission: own });
    await waitFor(() => expect(posts).toHaveLength(1));
    bindBoardUploadsToUser('admin-2');
    expect(getBoardUploads()).toEqual([]);
    bindBoardUploadsToUser('admin-2');
    await new Promise((r) => setTimeout(r, 20));
    expect(posts).toHaveLength(1);
  });

  it('a photo the server already has is shown as already scanned, with its board', async () => {
    replyFor = () => ({ body: { scan: { id: 'old-board' }, duplicate: true } });
    queueBoards('admin-1', 'token', photos(1), { permission: own });
    await settle();
    expect(getBoardUploads()[0]).toMatchObject({ state: 'duplicate', scanId: 'old-board' });
  });
});

/** Fill in the form as a PinHunt photo, with the two required switches on. */
async function fillOwnPhoto() {
  await fireEvent.press(screen.getByText('Taken by PinHunt'));
  await fireEvent(screen.getByLabelText('Permission to crop and process'), 'valueChange', true);
  await fireEvent(screen.getByLabelText('Not taken from Pin & Pop or another catalogue/website'), 'valueChange', true);
}

describe('Admin → Board Scans: dropping boards', () => {
  it('takes up to 20 photos and scans ten in one go', async () => {
    mockPick.mockResolvedValueOnce(photos(10));
    await render(<AdminBoardScansScreen />);
    await screen.findByText('No boards yet.');
    await fireEvent.press(screen.getByText('Choose photos'));
    expect(mockPick).toHaveBeenCalledWith(20);
    expect(await screen.findByText('10 photos chosen, room for 10 more.')).toBeTruthy();
    expect(screen.getByText('Whose photos are these?')).toBeTruthy();

    await fillOwnPhoto();
    await fireEvent.press(screen.getByText('Scan 10 boards'));
    expect(await screen.findByText('10 of 10 sent.')).toBeTruthy();
    expect(posts).toHaveLength(10);
    expect(maxInFlight).toBe(1);
    expect(mockPush).not.toHaveBeenCalled(); // a drop of several stays on this screen
  });

  it('asks the picker only for the room left, and stops offering more at 20', async () => {
    mockPick.mockResolvedValueOnce(photos(15)).mockResolvedValueOnce(photos(5, 16));
    await render(<AdminBoardScansScreen />);
    await screen.findByText('No boards yet.');
    await fireEvent.press(screen.getByText('Choose photos'));
    await screen.findByText('15 photos chosen, room for 5 more.');
    await fireEvent.press(screen.getByText('Add photos'));
    expect(mockPick).toHaveBeenLastCalledWith(5);
    expect(await screen.findByText('20 photos chosen (the most at a time).')).toBeTruthy();
    expect(screen.queryByText('Add photos')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Remove photo 1'));
    expect(await screen.findByText('19 photos chosen, room for 1 more.')).toBeTruthy();
  });

  it('remembers the permission answers and reuses them in one tap', async () => {
    mockPick.mockResolvedValueOnce(photos(2));
    const first = await render(<AdminBoardScansScreen />);
    await screen.findByText('No boards yet.');
    expect(screen.queryByText('Same permission as last time')).toBeNull();
    await fireEvent.press(screen.getByText('Choose photos'));
    await screen.findByText('2 photos chosen, room for 18 more.');
    await fillOwnPhoto();
    await fireEvent.press(screen.getByText('Scan 2 boards'));
    await screen.findByText('2 of 2 sent.');
    await waitFor(async () => expect(await AsyncStorage.getItem('@pinhunt_board_permission_v1:admin-1')).toBeTruthy());
    await first.unmount();

    // Next time: the form starts empty, and one tap brings the answers back.
    mockPick.mockResolvedValueOnce(photos(3, 10));
    await render(<AdminBoardScansScreen />);
    expect(await screen.findByText('Same permission as last time')).toBeTruthy();
    expect(screen.getByText('Taken by PinHunt · matching only, not shown publicly')).toBeTruthy();
    await fireEvent.press(screen.getByText('Choose photos'));
    await screen.findByText('3 photos chosen, room for 17 more.');
    await fireEvent.press(screen.getByText('Scan 3 boards'));
    expect(posts).toHaveLength(2); // not yet: no permission answers
    await fireEvent.press(screen.getByText('Use'));
    await fireEvent.press(screen.getByText('Scan 3 boards'));
    await waitFor(() => expect(posts).toHaveLength(5));
    expect(posts[4].body.permission).toEqual({ ...own, publicDisplay: false, contributorName: undefined, contributorHandle: undefined, evidence: undefined });
  });

  it('keeps sending after the screen is left, and shows the progress on return', async () => {
    let open: () => void = () => {};
    gate = new Promise((r) => { open = r; });
    release = open;
    mockPick.mockResolvedValueOnce(photos(3));
    const first = await render(<AdminBoardScansScreen />);
    await screen.findByText('No boards yet.');
    await fireEvent.press(screen.getByText('Choose photos'));
    await screen.findByText('3 photos chosen, room for 17 more.');
    await fillOwnPhoto();
    await fireEvent.press(screen.getByText('Scan 3 boards'));
    expect(await screen.findByText('Sending boards')).toBeTruthy();
    expect(screen.getByText('0 of 3 sent. You can leave this screen: sending carries on.')).toBeTruthy();

    await first.unmount();
    await act(async () => { release(); });
    await settle();
    expect(posts).toHaveLength(3);

    await render(<AdminBoardScansScreen />);
    expect(await screen.findByText('Boards sent')).toBeTruthy();
    expect(screen.getByText('3 of 3 sent.')).toBeTruthy();
    await fireEvent.press(screen.getByText('2. board-2.jpg'));
    expect(mockPush).toHaveBeenCalledWith('/admin/board-scan/scan-2');
    await fireEvent.press(screen.getByText('Clear'));
    expect(screen.queryByText('Boards sent')).toBeNull();
  });

  it('a single photo opens its board once sent, as before', async () => {
    mockPick.mockResolvedValueOnce(photos(1));
    await render(<AdminBoardScansScreen />);
    await screen.findByText('No boards yet.');
    await fireEvent.press(screen.getByText('Choose photos'));
    await screen.findByText('1 photo chosen, room for 19 more.');
    await fillOwnPhoto();
    await fireEvent.press(screen.getByText('Scan board'));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/admin/board-scan/scan-1'));
  });
});

describe('remembered permission answers', () => {
  it('reads back only a well-formed record', () => {
    expect(parseBoardPermission(null)).toBeNull();
    expect(parseBoardPermission('not json')).toBeNull();
    expect(parseBoardPermission(JSON.stringify({ basis: 'found_online', processing: true }))).toBeNull();
    expect(parseBoardPermission(JSON.stringify({ basis: 'contributor_permission', contributorName: ' Sam ', evidence: 'DM 1 Dec', processing: true, publicDisplay: 'yes' })))
      .toEqual({ basis: 'contributor_permission', contributorName: 'Sam', contributorHandle: undefined, evidence: 'DM 1 Dec', processing: true, publicDisplay: false, notThirdPartyCatalogue: false });
  });

  it('keeps nothing without an account', async () => {
    const { saveBoardPermission, loadBoardPermission } = jest.requireActual('@/lib/boardPermissionMemory') as typeof import('@/lib/boardPermissionMemory');
    await saveBoardPermission(undefined, { ...own, basis: 'contributor_permission', contributorName: 'Sam' });
    expect(await AsyncStorage.getAllKeys()).toEqual([]);
    expect(await loadBoardPermission(undefined)).toBeNull();
  });

  it('describes the answers in one line', () => {
    expect(describeBoardPermission({ ...own, basis: 'contributor_permission', contributorName: 'Sam', publicDisplay: false }))
      .toBe('From Sam · matching only, not shown publicly');
  });
});
