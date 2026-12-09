import {
  boardFailure,
  boardProgress,
  boardStillProcessing,
  BoardScanError,
  confidentMatch,
  getBoardScan,
  groupBoardPins,
  planBoardAdd,
  sendBoardCrop,
  sendFailureMessage,
  startBoardScan,
  type BoardCandidate,
  type BoardPin,
  type BoardView,
} from '../boardScan';

const cand = (pinId: string, confidence: number, o: Partial<BoardCandidate> = {}): BoardCandidate => ({
  pinId, title: `Pin ${pinId}`, collection: 'Set', confidence, checkedAgainstPhoto: true, imageUrl: `https://x/${pinId}.jpg`, ...o,
});
const pin = (id: string, position: number, o: Partial<BoardPin> = {}): BoardPin => ({
  id, position, cropUrl: `https://crop/${id}`, matchStatus: 'suggested', note: null, candidates: [], sent: false, ...o,
});

describe('groupBoardPins', () => {
  const pins = [
    pin('n2', 5, { matchStatus: 'unmatched', candidates: [cand('Z', 10)] }),
    pin('m1', 1, { candidates: [cand('A', 92), cand('B', 40)] }),
    pin('p1', 2, { candidates: [cand('C', 88, { imageUrl: null })] }),
    pin('u1', 3, { candidates: [cand('D', 80, { checkedAgainstPhoto: false }), cand('E', 55), cand('F', 50), cand('G', 45)] }),
    pin('w1', 4, { matchStatus: 'pending' }),
    pin('f1', 6, { matchStatus: 'failed', candidates: [cand('H', 90)] }),
  ];

  it('sorts pins into Matched, Needs a photo and Not sure, in board order', () => {
    const g = groupBoardPins(pins);
    expect(g.matched.map((m) => [m.pin.id, m.match.pinId])).toEqual([['m1', 'A']]);
    expect(g.needsPhoto.map((m) => [m.pin.id, m.match.pinId])).toEqual([['p1', 'C']]);
    expect(g.notSure.map((n) => n.pin.id)).toEqual(['u1', 'n2', 'f1']);
    expect(g.pending).toBe(1);
  });

  it('offers up to 3 guesses only for a suggested pin; unmatched and failed pins get none', () => {
    const g = groupBoardPins(pins);
    expect(g.notSure[0].guesses.map((c) => c.pinId)).toEqual(['D', 'E', 'F']);
    expect(g.notSure[1].guesses).toEqual([]);
    expect(g.notSure[2].guesses).toEqual([]);
  });

  it('a guess the collector picks moves the pin to Matched (or Needs a photo)', () => {
    const g = groupBoardPins(pins, { u1: 'E' });
    expect(g.matched.map((m) => [m.pin.id, m.match.pinId])).toEqual([['m1', 'A'], ['u1', 'E']]);
    expect(g.notSure.map((n) => n.pin.id)).toEqual(['n2', 'f1']);
  });

  it('a confident match needs the picture check and at least 70', () => {
    expect(confidentMatch(pin('a', 1, { candidates: [cand('A', 70)] }))?.pinId).toBe('A');
    expect(confidentMatch(pin('a', 1, { candidates: [cand('A', 69)] }))).toBeNull();
    expect(confidentMatch(pin('a', 1, { candidates: [cand('A', 95, { checkedAgainstPhoto: false })] }))).toBeNull();
    expect(confidentMatch(pin('a', 1, { matchStatus: 'unmatched', candidates: [cand('A', 95)] }))).toBeNull();
  });
});

describe('progress', () => {
  const view = (o: Partial<BoardView['board']>, pins: BoardPin[] = []): BoardView => ({
    board: { id: 'b', status: 'done', processing: false, error: null, createdAt: '', imageUrl: null, pinCount: pins.length, pinLimitReached: false, maxPins: 60, costLimitReached: false, deleteAfter: '', ...o },
    pins,
  });

  it('counts checked pins', () => {
    expect(boardProgress(null)).toEqual({ found: 0, checked: 0, fraction: 0 });
    expect(boardProgress(view({}, [pin('a', 1), pin('b', 2, { matchStatus: 'pending' })]))).toEqual({ found: 2, checked: 1, fraction: 0.5 });
  });

  it('keeps polling while queued, detecting or matching, or while the server says it is running', () => {
    for (const status of ['queued', 'detecting', 'matching'] as const) expect(boardStillProcessing(view({ status }))).toBe(true);
    expect(boardStillProcessing(view({ status: 'done', processing: true }))).toBe(true);
    expect(boardStillProcessing(view({ status: 'done' }))).toBe(false);
    expect(boardStillProcessing(view({ status: 'failed' }))).toBe(false);
  });
});

describe('planBoardAdd: Owned, For Trade and ISO stay separate', () => {
  const now: Record<string, string> = { owned1: 'owned', trade1: 'for_trade', iso1: 'wanted' };
  const statusOf = (id: string) => now[id] as never;

  it('adding as Owned leaves a For Trade pin For Trade', () => {
    expect(planBoardAdd(['trade1', 'new1'], 'owned', statusOf)).toEqual({
      apply: ['new1'], alreadyHeld: [], unchanged: [], keptForTrade: ['trade1'],
    });
  });

  it('ISO never takes a pin out of Owned or For Trade', () => {
    expect(planBoardAdd(['owned1', 'trade1', 'iso1', 'new1'], 'wanted', statusOf)).toEqual({
      apply: ['new1'], alreadyHeld: ['owned1', 'trade1'], unchanged: ['iso1'], keptForTrade: [],
    });
  });

  it('Owned moves an ISO pin into the collection and leaves an owned one alone', () => {
    expect(planBoardAdd(['owned1', 'iso1', 'new1'], 'owned', statusOf)).toEqual({
      apply: ['iso1', 'new1'], alreadyHeld: [], unchanged: ['owned1'], keptForTrade: [],
    });
  });

  it('For Trade is its own state, and the same pin twice is added once', () => {
    expect(planBoardAdd(['owned1', 'new1', 'new1'], 'for_trade', statusOf)).toEqual({
      apply: ['owned1', 'new1'], alreadyHeld: [], unchanged: [], keptForTrade: [],
    });
  });
});

describe('failures', () => {
  it('maps the server answers to fixed copy', () => {
    expect(boardFailure(new BoardScanError('x', 429, 'daily_board_cap')).kind).toBe('limit');
    expect(boardFailure(new BoardScanError('x', 429, 'global_board_cap')).kind).toBe('busy');
    expect(boardFailure(new BoardScanError('x', 503, 'cap_unavailable')).kind).toBe('busy');
    expect(boardFailure(new BoardScanError('x', 429, 'rate_limited'))).toMatchObject({ title: 'Too many photos at once', retry: true });
    expect(boardFailure(new BoardScanError('Not found', 404)).kind).toBe('off');
    expect(boardFailure(new BoardScanError('Board not found', 404, 'not_found')).kind).toBe('gone');
    expect(boardFailure(new BoardScanError('x', 401)).kind).toBe('auth');
    expect(boardFailure(new BoardScanError('That photo is blank. Please take it again.', 400))).toMatchObject({ kind: 'photo', message: 'That photo is blank. Please take it again.' });
    expect(boardFailure(new BoardScanError('x', 0, 'network'))).toMatchObject({ kind: 'network', retry: true });
    expect(boardFailure(new BoardScanError('stack trace here', 500))).toMatchObject({ kind: 'server', retry: true });
    expect(boardFailure(new Error('boom')).message).not.toContain('boom');
  });

  it('send failures show the server words only for its limit and duplicate answers', () => {
    expect(sendFailureMessage(new BoardScanError("You've already sent this photo.", 409))).toBe("You've already sent this photo.");
    expect(sendFailureMessage(new BoardScanError('db exploded', 500))).toBe("Your photo wasn't sent. Please try again.");
  });
});

describe('requests', () => {
  const realFetch = globalThis.fetch;
  let calls: Array<{ url: string; init: RequestInit }>;
  afterEach(() => { globalThis.fetch = realFetch; });
  const answer = (status: number, body: unknown) => {
    calls = [];
    globalThis.fetch = jest.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return { ok: status < 400, status, json: async () => body } as Response;
    }) as unknown as typeof fetch;
  };

  it('sends the photo with the three permission ticks and the session', async () => {
    answer(202, { board: { id: 'b1' }, duplicate: false });
    await startBoardScan('BASE64', 'tok', { ownPhoto: true, processing: true, notThirdPartyCatalogue: true });
    expect(calls[0].url).toMatch(/\/scan\/board$/);
    expect(calls[0].init.method).toBe('POST');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      imageBase64: 'BASE64', permission: { ownPhoto: true, processing: true, notThirdPartyCatalogue: true },
    });
  });

  it('sends a crop with the rights tick, and reads a board', async () => {
    answer(200, { sent: true, imageId: 'img1' });
    await sendBoardCrop('b 1', 'p/1', 'PHUK-1', 'tok');
    expect(calls[0].url).toMatch(/\/scan\/board\/b%201\/pins\/p%2F1\/send$/);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ pinId: 'PHUK-1', consentGranted: true });
    answer(200, { board: { id: 'b1' }, pins: [] });
    await getBoardScan('b1', 'tok');
    expect(calls[0].init.method).toBe('GET');
  });

  it('turns an error answer into a BoardScanError with its code', async () => {
    answer(429, { error: 'busy', code: 'global_board_cap' });
    await expect(startBoardScan('x', 'tok', { ownPhoto: true, processing: true, notThirdPartyCatalogue: true }))
      .rejects.toMatchObject({ status: 429, code: 'global_board_cap' });
  });

  it('a network failure never shows the raw fetch error', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch')) as unknown as typeof fetch;
    await expect(getBoardScan('b1', 'tok')).rejects.toMatchObject({ status: 0, code: 'network' });
  });
});
