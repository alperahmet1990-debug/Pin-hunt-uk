import { approveBatch, approveFor, CALL_TIMEOUT_MS, cardFacts, failureNote, LANE_SPECS, middleFor, rejectFor, ReviewActionError, type ReviewItem } from '@/lib/adminReview';

// #927: each lane's card buttons call the route or repository method that
// lane's own admin screen already uses. No new server actions.

jest.mock('@/lib/apiBase', () => ({ API_BASE: 'https://api.test/api' }));

const calls: Array<{ method: string; url: string; body: unknown }> = [];
let reply: { status: number; body: unknown } = { status: 200, body: {} };
beforeEach(() => {
  calls.length = 0;
  reply = { status: 200, body: {} };
  (globalThis as any).fetch = jest.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ method: init.method ?? 'GET', url: url.replace('https://api.test/api', ''), body: init.body ? JSON.parse(String(init.body)) : undefined });
    return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
  });
});

const repo = {
  dismissPostReports: jest.fn(async () => {}),
  dismissUserReport: jest.fn(async () => {}),
  deleteCommunityPost: jest.fn(async () => {}),
  deletePostComment: jest.fn(async () => {}),
  resolveTradeProblem: jest.fn(async () => {}),
  reviewPinSubmission: jest.fn(async () => ({})),
};
const ctx = (extra: object = {}) => ({ token: 't', repo: repo as any, ...extra });

const card = (lane: ReviewItem['lane'], over: Partial<ReviewItem> = {}): ReviewItem => ({
  lane, id: 'id-1', createdAt: null, title: 'Kuzco', theirImageUrl: null,
  pin: { pinhuntId: 'PHUK-1', title: 'Kuzco', imageUrl: 'https://cdn.test/1.jpg' }, confidence: 0.9, source: 'x', context: {}, ...over,
});

afterEach(() => jest.clearAllMocks());

describe('seller photo matches', () => {
  const item = card('seller_matches', { context: { batchId: 'b', suggestions: [{ pinhuntId: 'PHUK-1', title: 'Kuzco', imageUrl: null, confidence: 0.9 }, { pinhuntId: 'PHUK-2', title: 'Kuzco 2', imageUrl: null, confidence: 0.6 }] } });
  it('Approve confirms the matched pin; Reject skips', async () => {
    await approveFor(item).run!(item, ctx());
    await rejectFor(item).run!(item, ctx());
    expect(calls).toEqual([
      { method: 'POST', url: '/admin/bulk-images/items/id-1/confirm', body: { pinhuntId: 'PHUK-1' } },
      { method: 'POST', url: '/admin/bulk-images/items/id-1/skip', body: undefined },
    ]);
  });
  it('Different pin confirms the chosen one, as a manual search when it was not suggested', async () => {
    const middle = LANE_SPECS.seller_matches.middle;
    if (middle.kind !== 'different_pin') throw new Error('expected a picker');
    await middle.run(item, ctx({ pinhuntId: 'PHUK-2' }));
    await middle.run(item, ctx({ pinhuntId: 'PHUK-9' }));
    expect(calls.map((c) => c.body)).toEqual([{ pinhuntId: 'PHUK-2' }, { pinhuntId: 'PHUK-9', method: 'manual_search' }]);
  });
  it('with no match, Approve is off and points to Different pin', () => {
    expect(approveFor(card('seller_matches', { pin: null })).run).toBeUndefined();
  });
});

describe('contributed photos', () => {
  it('Approve passes the catalogue photo the card showed; Reject passes the reason', async () => {
    const item = card('contributed_photos');
    await approveFor(item).run!(item, ctx());
    await rejectFor(item).run!(item, ctx({ reason: 'Blurry' }));
    expect(calls).toEqual([
      { method: 'POST', url: '/admin/pin-images/id-1/approve', body: { seenImageUrl: 'https://cdn.test/1.jpg' } },
      { method: 'POST', url: '/admin/pin-images/id-1/reject', body: { reviewerNotes: 'Blurry' } },
    ]);
  });
  it('a server error (e.g. the pin gained a photo) is raised so the card goes back', async () => {
    reply = { status: 409, body: { error: 'This pin already has a catalogue photo.', code: 'has_image' } };
    const item = card('contributed_photos');
    await expect(approveFor(item).run!(item, ctx())).rejects.toMatchObject({ message: 'This pin already has a catalogue photo.', code: 'has_image' });
  });
  it('the middle button opens Contributed Photos', () => {
    expect(LANE_SPECS.contributed_photos.middle).toMatchObject({ kind: 'open', label: 'Open' });
  });
});

describe('board photos', () => {
  it('a cleaned photo with public display is published; otherwise the match is confirmed', async () => {
    const ready = card('board_photos', { context: { boardScanId: 's-1', cleaned: true, publicDisplayAllowed: true } });
    const raw = card('board_photos', { context: { boardScanId: 's-1', cleaned: false, publicDisplayAllowed: true } });
    await approveFor(ready).run!(ready, ctx());
    await approveFor(raw).run!(raw, ctx());
    await rejectFor(raw).run!(raw, ctx());
    const middle = LANE_SPECS.board_photos.middle;
    if (middle.kind !== 'different_pin') throw new Error('expected a picker');
    await middle.run(raw, ctx({ pinhuntId: 'PHUK-7' }));
    expect(calls).toEqual([
      { method: 'POST', url: '/admin/board-scans/s-1/items/id-1/approve', body: { pinId: 'PHUK-1' } },
      { method: 'PATCH', url: '/admin/board-scans/s-1/items/id-1', body: { action: 'set_pin', pinId: 'PHUK-1' } },
      { method: 'PATCH', url: '/admin/board-scans/s-1/items/id-1', body: { action: 'exclude' } },
      { method: 'PATCH', url: '/admin/board-scans/s-1/items/id-1', body: { action: 'set_pin', pinId: 'PHUK-7' } },
    ]);
  });
});

describe('catalogue suggestions', () => {
  it('Approve and Reject record the decision', async () => {
    const item = card('catalogue_validation');
    await approveFor(item).run!(item, ctx());
    await rejectFor(item).run!(item, ctx({ reason: 'Wrong listing' }));
    expect(calls).toEqual([
      { method: 'POST', url: '/catalogue/validation/results/id-1/decision', body: { action: 'approve' } },
      { method: 'POST', url: '/catalogue/validation/results/id-1/decision', body: { action: 'reject', reason: 'Wrong listing' } },
    ]);
  });
});

describe('reported content', () => {
  it('Keep dismisses post and message reports; Remove deletes the post or comment, or removes the message', async () => {
    const post = card('reported_content', { pin: null, context: { kind: 'post', postId: 'p-1' } });
    const comment = card('reported_content', { pin: null, context: { kind: 'comment', commentId: 'c-1' } });
    const message = card('reported_content', { pin: null, context: { kind: 'message', reportId: 'r-1', messageId: 'm-1' } });
    await approveFor(post).run!(post, ctx());
    await approveFor(message).run!(message, ctx());
    await rejectFor(post).run!(post, ctx());
    await rejectFor(comment).run!(comment, ctx());
    await rejectFor(message).run!(message, ctx({ reason: 'Scam' }));
    expect(repo.dismissPostReports).toHaveBeenCalledWith('p-1');
    expect(repo.dismissUserReport).toHaveBeenCalledWith('r-1');
    expect(repo.deleteCommunityPost).toHaveBeenCalledWith('p-1');
    expect(repo.deletePostComment).toHaveBeenCalledWith('c-1');
    expect(calls).toEqual([{ method: 'POST', url: '/admin/messages/m-1/remove', body: { reason: 'Scam' } }]);
  });
  it('comment Keep and collector-report Remove send you to Community instead', () => {
    expect(approveFor(card('reported_content', { context: { kind: 'comment' } })).run).toBeUndefined();
    expect(rejectFor(card('reported_content', { context: { kind: 'user' } })).run).toBeUndefined();
  });
});

describe('trade problems', () => {
  it('Completed and Cancel trade close the report', async () => {
    const item = card('trade_problems', { pin: null });
    await approveFor(item).run!(item, ctx());
    await rejectFor(item).run!(item, ctx({ reason: 'Never sent' }));
    expect(repo.resolveTradeProblem.mock.calls).toEqual([['id-1', 'completed', undefined], ['id-1', 'cancelled', 'Never sent']]);
  });
});

describe('pin submissions', () => {
  it('Reject records the reason; approving needs the full review screen', async () => {
    const item = card('pin_submissions', { pin: null });
    await rejectFor(item).run!(item, ctx({ reason: 'Not a Disney pin' }));
    expect(repo.reviewPinSubmission).toHaveBeenCalledWith('id-1', { status: 'rejected', reviewerNotes: 'Not a Disney pin' });
    expect(approveFor(item).run).toBeUndefined();
    const middle = LANE_SPECS.pin_submissions.middle;
    expect(middle.kind === 'open' && middle.href(item)).toEqual({ pathname: '/admin/review/[id]', params: { id: 'id-1' } });
  });
});

describe('card facts', () => {
  it('reads like the mock-up', () => {
    expect(cardFacts(card('seller_matches', { confidence: 0.94, pin: { pinhuntId: 'PHUK-1', title: 'Stitch', imageUrl: null }, source: 'Seller: Dream499', context: { verified: true } })))
      .toBe('Matched 94% · picture-checked · no photo yet · Seller: Dream499');
  });
});

describe('robustness', () => {
  it('a request that never answers fails after the time limit, so the card can come back', async () => {
    jest.useFakeTimers();
    (globalThis as any).fetch = jest.fn((_url: string, init: RequestInit = {}) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const item = card('contributed_photos');
    const pending = LANE_SPECS.contributed_photos.approve.run!(item, ctx());
    const outcome = expect(pending).rejects.toThrow('The server took too long to answer.');
    jest.advanceTimersByTime(CALL_TIMEOUT_MS);
    await outcome;
    jest.useRealTimers();
  });

  it('a timeout never says the action failed, because it may have gone through', () => {
    const note = failureNote('Approve', new ReviewActionError('The server took too long to answer.', 'timeout'), "It's back in the queue.");
    expect(note).toMatch(/may have gone through/);
    expect(note).not.toMatch(/back in the queue/);
    expect(failureNote('Approve', new ReviewActionError('Already reviewed.'), "It's back in the queue.")).toBe("Couldn't approve: Already reviewed. It's back in the queue.");
  });

  it('an unknown report kind is sent to Community, never guessed', async () => {
    const item = card('reported_content', { pin: null, context: { kind: 'something-new', postId: 'p' } });
    expect(approveFor(item).run).toBeUndefined();
    expect(rejectFor(item).run).toBeUndefined();
    expect(approveFor(item).hint).toMatch(/Community/);
    await expect(LANE_SPECS.reported_content.approve.run!(item, ctx())).rejects.toThrow(/Community/);
    expect(repo.dismissPostReports).not.toHaveBeenCalled();
  });

  it('report reasons that are not a list of strings are ignored', () => {
    const item = card('reported_content', { pin: null, context: { kind: 'post', reportCount: 2, reasons: 'spam' } });
    expect(() => cardFacts(item)).not.toThrow();
    const mixed = card('reported_content', { pin: null, context: { kind: 'post', reportCount: 2, reasons: ['Spam', 3, null] } });
    expect(cardFacts(mixed)).toContain('Spam');
  });
});

describe("collectors' board crops in Board photos (#929)", () => {
  const crop = card('board_photos', { id: 'img-c1', context: { kind: 'collector_crop', boardScanId: 'cb-1', boardImageUrl: 'https://x/board.jpg' } });
  const adminCrop = card('board_photos', { id: 'bi-1', context: { boardScanId: 'bs-1', cleaned: true, publicDisplayAllowed: true } });

  it('are approved and rejected like any contribution, never through the board routes', async () => {
    await approveFor(crop).run!(crop, ctx());
    expect(rejectFor(crop).reasons).toEqual(LANE_SPECS.contributed_photos.reject.reasons);
    await rejectFor(crop).run!(crop, ctx({ reason: 'Blurry' }));
    expect(calls).toEqual([
      { method: 'POST', url: '/admin/pin-images/img-c1/approve', body: { seenImageUrl: 'https://cdn.test/1.jpg' } },
      { method: 'POST', url: '/admin/pin-images/img-c1/reject', body: { reviewerNotes: 'Blurry' } },
    ]);
  });

  it('open Contributed Photos from the middle button; an admin board crop keeps Different pin', () => {
    const m = middleFor(crop);
    expect(m.kind === 'open' && m.href(crop)).toBe('/admin/contributed-images');
    expect(middleFor(adminCrop).kind).toBe('different_pin');
  });

  it('an admin board crop still publishes through its board', async () => {
    await approveFor(adminCrop).run!(adminCrop, ctx());
    expect(calls[0].url).toBe('/admin/board-scans/bs-1/items/bi-1/approve');
  });

  it('are never sent in a batch', async () => {
    const r = await approveBatch('t', [crop]);
    expect(calls).toEqual([]);
    expect(r).toEqual({ approved: 0, left: 0, problems: [] });
  });
});
