import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import BulkImageBatchScreen from '../app/admin/bulk-images/[batchId]';
import {
  UNDO_MS, listingReason, pictureReason, viewCounts, fitsListing,
  type Candidate, type ListingInfo,
} from '@/components/admin/bulkMatcher';
import { findPinQuery, findPinSets } from '@/components/admin/BulkFindPinSheet';

// #1055: the bulk batch screen's Check view. One switch (Check / Problems /
// All), cards with both pictures and plain reasons, one-tap fixes under each
// card, Find pin on the suggested pin's set, and Yes with Undo instead of
// confirm pop-ups.

jest.setTimeout(20_000);
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({ batchId: 'batch-1' }),
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));
jest.mock('@/utils/bulkImageUpload', () => ({ filesToUploads: () => [], pickPhotos: async () => [], uploadAll: async () => {} }));

const passUndo = () => act(async () => { jest.advanceTimersByTime(UNDO_MS); });
afterEach(() => { jest.useRealTimers(); });

const item = (id: string, title: string, extra: Record<string, unknown> = {}) => ({
  id, status: 'suggested', failed_stage: null, error: null, original_filename: `${id}.jpg`,
  originalUrl: `https://signed/${id}.jpg`, cleanedUrl: null, top_confidence: 91, match_band: 'confident', match_verified: true,
  matched_pinhunt_id: null, matchedTitle: null, topCandidate: { pinhuntId: `PHUK-${id}`, title }, pixian_calls: 0,
  published_image_url: null, ...extra,
});
const pin = (pinhuntId: string, title: string, extra: Partial<Candidate> = {}): Candidate => ({
  pinhuntId, title, collection: 'Paris 2026', brand: 'Disneyland Paris', edition: 'Limited Edition', characters: [],
  imageUrl: `https://img/${pinhuntId}.jpg`, releaseYear: 2026, limitedEditionSize: 400, ...extra,
});
const listing = (extra: Partial<ListingInfo> = {}): ListingInfo => ({
  source: 'ebay_active', externalId: 'v1|1|0', url: 'https://www.ebay.co.uk/itm/1', title: 'Disney DLP Castle Mickey LE 400 pin 2026',
  itemSpecifics: {}, photoPosition: 0, check: null, candidates: [],
  read: { pinName: 'Castle Mickey', characters: [], franchise: null, year: 2026, editionType: 'Limited Edition', editionSize: 400, location: null, series: null, set: null },
  ...extra,
});

const summary = {
  total: 6, awaitingMatching: 0, awaitingReview: 2, confirmed: 0, cleaned: 0, awaitingPublish: 0, published: 1,
  counts: { uploaded: 0, matching: 0, suggested: 2, unmatched: 1, flagged: 0, skipped: 0, confirmed: 0, cleaning: 0, cleaned: 0, published: 1, failed: 1 },
  failedByStage: {},
};
const items = [
  item('a', 'Castle Mickey'),
  item('b', 'Minnie Macaron', { match_band: 'possible', match_verified: false, top_confidence: 55 }),
  item('n', 'x', { status: 'unmatched', match_band: 'none', topCandidate: null }),
  item('f', 'x', { status: 'failed', failed_stage: 'clean', error: 'Pixian said no' }),
  item('p', 'x', { status: 'published', matched_pinhunt_id: 'PHUK-p' }),
  item('u', 'x', { status: 'cleaned', matched_pinhunt_id: 'PHUK-u' }),
];
const batch = (extra: Record<string, unknown> = {}) => ({
  batch: { id: 'batch-1', title: 'Paris haul', supplier_name: 'PinHunt team', permission_public_display: true },
  summary, running: { match: false, clean: false }, paused: {}, services: { matching: true, pixian: true }, items, ...extra,
});
const details: Record<string, unknown> = {
  a: {
    item: { ...item('a', 'Castle Mickey'), review_notes: null, candidates: [
      pin('PHUK-a', 'Castle Mickey', { confidence: 91 }),
      pin('PHUK-a2', 'Castle Mickey (Gold)', { limitedEditionSize: 300, releaseYear: 2019 }),
      pin('PHUK-a3', 'Castle Minnie'),
      pin('PHUK-a4', 'Castle Goofy'),
    ] },
    pinAndPop: {},
    listing: listing({ candidates: [pin('PHUK-a', 'Castle Mickey')] }),
  },
  b: {
    item: { ...item('b', 'Minnie Macaron', { match_band: 'possible', match_verified: false }), review_notes: null, candidates: [
      pin('PHUK-b', 'Minnie Macaron', { collection: 'Macarons' }),
      pin('PHUK-b2', 'Minnie Macaron Pink', { collection: 'Macarons' }),
    ] },
    pinAndPop: {},
    listing: listing({ title: 'Minnie macaron pin', read: { ...listing().read, editionSize: 300, year: 2019 } }),
  },
};

const fetchMock = jest.fn();
let autoEligible = 0;
let autoIds: string[] | undefined;
let failConfirm = false;
/** Photos the "server" won't take back (already published). */
let publishedIds: string[] = [];
/** Photos skipped, flagged or confirmed on the "server" during a test. */
const moved: Record<string, string> = {};
function serve(b = batch()) {
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
    const u = String(url);
    const m = /\/items\/(\w+)$/.exec(u);
    let body: unknown = { status: 'confirmed' };
    let ok = true;
    const st = /\/items\/(\w+)\/(skip|flag)$/.exec(u);
    if (st) moved[st[1]] = st[2] === 'skip' ? 'skipped' : 'flagged';
    const sent = JSON.parse(String(init?.body ?? '{}'));
    const yes = /\/items\/(\w+)\/confirm$/.exec(u);
    if (yes && !failConfirm) moved[yes[1]] = 'confirmed';
    if (u.endsWith('/auto-confirm') && sent.apply && Array.isArray(sent.onlyIds)) sent.onlyIds.forEach((id: string) => { moved[id] = 'confirmed'; });
    if (u.endsWith('/confirm-confident')) (sent.itemIds ?? []).forEach((id: string) => { moved[id] = 'confirmed'; });
    if (u.endsWith('/batches/batch-1')) body = { ...b, items: (b.items as { id: string }[]).map((x) => (moved[x.id] ? { ...x, status: moved[x.id] } : x)) };
    else if (m && details[m[1]]) body = details[m[1]];
    else if (u.endsWith('/auto-confirm')) body = { eligible: autoEligible, ...(autoIds ? { eligibleIds: autoIds } : {}), confirmed: autoEligible, suggested: 2, reasons: {} };
    else if (u.includes('/search?set=')) body = { results: [pin('PHUK-a', 'Castle Mickey'), pin('PHUK-s1', 'Castle Donald', { limitedEditionSize: 250 })], pinAndPop: {}, total: 12, more: true };
    else if (u.includes('/search?q=')) body = { results: [pin('PHUK-q1', 'Castle Mickey Glow')], pinAndPop: {} };
    else if (u.endsWith('/drafts')) body = { drafts: [], canDraft: 0, unmatched: 1 };
    else if (/\/confirm$/.test(u) && failConfirm) { ok = false; body = { error: 'This photo is published right now.' }; }
    else if (u.endsWith('/unconfirm')) {
      const ids: string[] = sent.itemIds ?? [];
      const back = ids.filter((id) => moved[id] === 'confirmed' && !publishedIds.includes(id));
      back.forEach((id) => { delete moved[id]; });
      body = {
        undone: back.map((id) => ({ id, status: 'suggested' })),
        unchanged: ids.filter((id) => !moved[id] && !back.includes(id) && !publishedIds.includes(id)),
        refused: ids.filter((id) => publishedIds.includes(id)).map((id) => ({ id, status: 'published' })),
      };
    }
    void init;
    return Promise.resolve({ ok, status: ok ? 200 : 409, json: () => Promise.resolve(body) });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
}
beforeEach(() => { for (const k of Object.keys(moved)) delete moved[k]; autoEligible = 0; autoIds = undefined; failConfirm = false; publishedIds = []; mockPush.mockReset(); serve(); });

const unconfirms = () => fetchMock.mock.calls
  .filter(([u, i]) => String(u).endsWith('/batches/batch-1/unconfirm') && i?.method === 'POST')
  .map(([, i]) => JSON.parse(String(i?.body)).itemIds as string[]);
const confirms = () => fetchMock.mock.calls.filter(([u, i]) => /\/items\/\w+\/confirm$/.test(String(u)) && i?.method === 'POST');
const yesBar = (n: number) => screen.findByText(`Yes to ${n} ticked, then show more`);
const card = (id: string) => screen.getByTestId(`check-card-${id}`);

describe('one switch: Check / Problems / All', () => {
  it('replaces the stage chips and tabs, with counts and how far the batch is', async () => {
    await render(<BulkImageBatchScreen />);
    expect(await screen.findByText('1 of 6 done')).toBeTruthy();
    expect(screen.getByText('Check 2')).toBeTruthy();
    // Problems: the failed photo and the no-match photo.
    expect(screen.getByText('Problems 2')).toBeTruthy();
    expect(screen.getByText('All 6')).toBeTruthy();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    // No stage chips or old tabs.
    for (const old of ['Review 2', 'No match 1', 'All photos 6', 'Quick review']) expect(screen.queryByText(old)).toBeNull();
    // Cleaned photos are reached from the header.
    expect(screen.getByText('Publish 1')).toBeTruthy();
    expect(screen.queryByText(/Matching \d+ more in the background/)).toBeNull();
  });

  it('shows "Matching N more in the background" while photos are matched, and new matches appear by themselves', async () => {
    jest.useFakeTimers();
    const matching = batch({
      summary: { ...summary, awaitingMatching: 2, counts: { ...summary.counts, uploaded: 1, matching: 1 } },
      running: { match: true, clean: false },
      items: [item('a', 'Castle Mickey'), item('q1', 'x', { status: 'matching' }), item('q2', 'x', { status: 'uploaded' })],
    });
    serve(matching);
    await render(<BulkImageBatchScreen />);
    expect(await screen.findByText('Matching 2 more in the background · new ones appear here')).toBeTruthy();
    expect(screen.queryByTestId('check-card-b')).toBeNull();
    // One finished: the summary changes, the batch is loaded again, the card appears.
    const done = batch({ items: [item('a', 'Castle Mickey'), item('b', 'Minnie Macaron', { match_band: 'possible', match_verified: false })] });
    fetchMock.mockImplementation((url: string) => Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve(String(url).endsWith('/summary') ? { ...done, summary: { ...summary, counts: { ...summary.counts, suggested: 2 } } }
        : String(url).endsWith('/batches/batch-1') ? done
        : details[/\/items\/(\w+)$/.exec(String(url))?.[1] ?? ''] ?? {}),
    }));
    await act(async () => { jest.advanceTimersByTime(4_000); });
    expect(await screen.findByTestId('check-card-b')).toBeTruthy();
    expect(screen.queryByText(/Matching \d+ more in the background/)).toBeNull();
  });

  it('Problems keeps failed photos and no-match photos; All keeps the list with its stage filter', async () => {
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('Problems 2'));
    expect(await screen.findByText('No match (1)')).toBeTruthy();
    expect(screen.getByText('Pixian clean-up failed (1)')).toBeTruthy();
    await fireEvent.press(screen.getByText('All 6'));
    expect(screen.getByText('Everything 6')).toBeTruthy();
    expect(screen.getByLabelText('Find a photo')).toBeTruthy();
  });
});

describe('the batch total', () => {
  it('"All" counts every photo in the batch, the same M as "N of M done", even while the Undo bar shows', async () => {
    jest.useFakeTimers();
    // A summary that lags behind the list (e.g. between polls) must not split the two numbers.
    serve(batch({ summary: { ...summary, total: 11, published: 4 } }));
    await render(<BulkImageBatchScreen />);
    expect(await screen.findByText('1 of 6 done')).toBeTruthy();
    expect(screen.getByText('All 6')).toBeTruthy();
    await fireEvent.press(await yesBar(1));
    expect(screen.getByText(/^\d of 6 done$/)).toBeTruthy();
    expect(screen.getByText('All 6')).toBeTruthy();
    expect(screen.getByText('Check 1')).toBeTruthy();
  });
});

describe('Check cards', () => {
  it('shows both pictures and two reasons in words, no percentages; confident matches start ticked', async () => {
    await render(<BulkImageBatchScreen />);
    await yesBar(1);
    const a = within(card('a'));
    expect(a.getByText("Seller's photo")).toBeTruthy();
    expect(a.getByText('Catalogue')).toBeTruthy();
    expect(a.getByText('Picture matches')).toBeTruthy();
    expect(a.getByText('Listing agrees')).toBeTruthy();
    expect(a.getByText('Paris 2026 · 2026 · LE 400')).toBeTruthy();
    const b = within(card('b'));
    expect(b.getByText('Not checked')).toBeTruthy();
    expect(b.getByText('Listing says LE 300, 2019')).toBeTruthy();
    expect(screen.queryAllByText(/\d+%/)).toHaveLength(0);
    expect(card('a').props.accessibilityState).toMatchObject({ checked: true });
    expect(card('b').props.accessibilityState).toMatchObject({ checked: false });
    expect(screen.getByText('Unticked ones stay in Check for later.')).toBeTruthy();
  });

  it('tapping a card ticks and unticks it', async () => {
    await render(<BulkImageBatchScreen />);
    await yesBar(1);
    await fireEvent.press(card('b'));
    expect(await yesBar(2)).toBeTruthy();
    expect(card('b').props.accessibilityState).toMatchObject({ checked: true });
    await fireEvent.press(card('a'));
    expect(await yesBar(1)).toBeTruthy();
    expect(card('a').props.accessibilityState).toMatchObject({ checked: false });
  });

  it('a suggestion under the card becomes the match and ticks it, without opening anything or sending', async () => {
    jest.useFakeTimers();
    await render(<BulkImageBatchScreen />);
    await yesBar(1);
    const b = within(card('b').parent!.parent!);
    await fireEvent.press(b.getByLabelText('Use Minnie Macaron Pink'));
    expect(within(card('b')).getByText('Minnie Macaron Pink')).toBeTruthy();
    expect(within(card('b')).getByText('Your pick')).toBeTruthy();
    expect(card('b').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.queryByText('Find the right pin')).toBeNull();
    expect(confirms()).toHaveLength(0);
    await fireEvent.press(await yesBar(2));
    await passUndo();
    const bodies = confirms().map(([u, i]) => [String(u).replace(/.*\/items\//, ''), JSON.parse(String(i.body))]);
    expect(bodies).toEqual(expect.arrayContaining([
      ['a/confirm', { pinhuntId: 'PHUK-a' }],
      ['b/confirm', { pinhuntId: 'PHUK-b2' }],
    ]));
  });

  it('offers the next two suggestions as pictures', async () => {
    await render(<BulkImageBatchScreen />);
    await yesBar(1);
    const a = within(card('a').parent!.parent!);
    expect(a.getByLabelText('Use Castle Mickey (Gold)')).toBeTruthy();
    expect(a.getByLabelText('Use Castle Minnie')).toBeTruthy();
    expect(a.queryByLabelText('Use Castle Goofy')).toBeNull();
  });

  it('press and hold a photo shows both large; releasing closes it', async () => {
    await render(<BulkImageBatchScreen />);
    await yesBar(1);
    const photo = screen.getByTestId('seller-photo-a');
    await fireEvent(photo, 'longPress');
    expect(screen.getByTestId('zoom-overlay')).toBeTruthy();
    expect(screen.getByLabelText('Both photos of Castle Mickey, large. Tap to close.')).toBeTruthy();
    await fireEvent(photo, 'pressOut');
    expect(screen.queryByTestId('zoom-overlay')).toBeNull();
  });
});

describe('Yes and Undo', () => {
  it('ticked cards leave and are sent at once; "N confirmed · Undo" shows for a while', async () => {
    jest.useFakeTimers();
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(card('b'));
    await fireEvent.press(await yesBar(2));
    expect(screen.queryByTestId('check-card-a')).toBeNull();
    expect(screen.queryByTestId('check-card-b')).toBeNull();
    expect(screen.getByText('2 confirmed')).toBeTruthy();
    expect(screen.getByText('Check 0')).toBeTruthy();
    // Sent straight away: closing the app now loses nothing.
    await waitFor(() => expect(confirms()).toHaveLength(2));
    await passUndo();
    expect(screen.queryByText('2 confirmed')).toBeNull();
    expect(screen.queryByTestId('check-card-a')).toBeNull();
    expect(unconfirms()).toHaveLength(0);
  });

  it('Undo takes the Yes back on the server and puts the photos back in Check, ticked', async () => {
    jest.useFakeTimers();
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await yesBar(1));
    expect(screen.queryByTestId('check-card-a')).toBeNull();
    await waitFor(() => expect(confirms()).toHaveLength(1));
    await fireEvent.press(screen.getByLabelText('Undo: put the 1 photo back'));
    expect(await screen.findByTestId('check-card-a')).toBeTruthy();
    expect(unconfirms()).toEqual([['a']]);
    expect(card('a').props.accessibilityState).toMatchObject({ checked: true });
    expect(screen.getByText('Check 2')).toBeTruthy();
  });

  it('Undo pressed before the Yes is saved waits for it, then takes it back', async () => {
    jest.useFakeTimers();
    let release: () => void = () => {};
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: string, init?: { method?: string; body?: string }) => (
      /\/items\/a\/confirm$/.test(String(url))
        ? new Promise((r) => { release = () => r(base(url, init)); })
        : base(url, init)
    ));
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await yesBar(1));
    await fireEvent.press(screen.getByLabelText('Undo: put the 1 photo back'));
    expect(unconfirms()).toHaveLength(0);
    expect(screen.queryByTestId('check-card-a')).toBeNull();
    await act(async () => { release(); });
    expect(await screen.findByTestId('check-card-a')).toBeTruthy();
    expect(unconfirms()).toEqual([['a']]);
  });

  it('says so when a photo was already published and can\'t be taken back', async () => {
    jest.useFakeTimers();
    publishedIds = ['a'];
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await yesBar(1));
    await waitFor(() => expect(confirms()).toHaveLength(1));
    await fireEvent.press(screen.getByLabelText('Undo: put the 1 photo back'));
    expect(await screen.findByText(/1 photo was already published, so it stays/)).toBeTruthy();
    expect(screen.queryByTestId('check-card-a')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Dismiss'));
    expect(screen.queryByText(/already published/)).toBeNull();
  });

  it('a Yes the server refuses comes back with the reason', async () => {
    jest.useFakeTimers();
    failConfirm = true;
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await yesBar(1));
    expect(await screen.findByText(/Couldn't save the Yes \(This photo is published right now\.\)/)).toBeTruthy();
    expect(screen.getByTestId('check-card-a')).toBeTruthy();
  });

  it('a Yes is never held back, so nothing waits for the screen to close and nothing uses keepalive', async () => {
    const { unmount } = await render(<BulkImageBatchScreen />);
    await fireEvent.press(await yesBar(1));
    await waitFor(() => expect(confirms()).toHaveLength(1));
    unmount();
    expect(confirms()).toHaveLength(1);
    expect(fetchMock.mock.calls.every(([, i]) => !i?.keepalive)).toBe(true);
  });

  it('sure matches the listing agrees with: a green banner, "Yes to all N", sent at once', async () => {
    jest.useFakeTimers();
    autoEligible = 2;
    await render(<BulkImageBatchScreen />);
    expect(await screen.findByText("2 sure matches also agree with the seller's listing")).toBeTruthy();
    await fireEvent.press(screen.getByText('Yes to all 2'));
    expect(screen.getByText('2 confirmed')).toBeTruthy();
    const applied = () => fetchMock.mock.calls.filter(([u, i]) => String(u).endsWith('/auto-confirm') && JSON.parse(String(i?.body ?? '{}')).apply === true);
    // An older server that doesn't list the photos: held for the bar, as before.
    expect(applied()).toHaveLength(0);
    await passUndo();
    expect(applied()).toHaveLength(1);
  });

  it('"Yes to all N" sends exactly the photos it counted, at once, and hides them', async () => {
    jest.useFakeTimers();
    autoEligible = 1;
    autoIds = ['a'];
    await render(<BulkImageBatchScreen />);
    expect(await screen.findByText("1 sure match also agrees with the seller's listing")).toBeTruthy();
    expect(card('a')).toBeTruthy();
    // Background matching finds more just as Yes is pressed: they are not part of this Yes.
    await fireEvent.press(screen.getByText('Yes to all 1'));
    autoIds = ['a', 'b'];
    expect(screen.queryByTestId('check-card-a')).toBeNull();
    expect(card('b')).toBeTruthy();
    const applied = () => fetchMock.mock.calls
      .map(([u, i]) => [String(u), JSON.parse(String(i?.body ?? '{}'))] as const)
      .filter(([u, b]) => u.endsWith('/auto-confirm') && b.apply === true);
    await waitFor(() => expect(applied()).toHaveLength(1));
    expect(applied()[0][1]).toEqual({ apply: true, onlyIds: ['a'] });
  });

  it('Undo on "Yes to all N" takes exactly those photos back and shows them again', async () => {
    jest.useFakeTimers();
    autoEligible = 1;
    autoIds = ['a'];
    await render(<BulkImageBatchScreen />);
    await fireEvent.press(await screen.findByText('Yes to all 1'));
    expect(screen.queryByTestId('check-card-a')).toBeNull();
    await fireEvent.press(screen.getByLabelText(/^Undo/));
    expect(await screen.findByTestId('check-card-a')).toBeTruthy();
    expect(unconfirms()).toEqual([['a']]);
  });

  it('hides the sure-matches banner while the Undo bar shows, so the same photos cannot be sent twice', async () => {
    jest.useFakeTimers();
    autoEligible = 1;
    await render(<BulkImageBatchScreen />);
    expect(await screen.findByText('Yes to all 1')).toBeTruthy();
    await fireEvent.press(await yesBar(1));
    expect(screen.queryByText('Yes to all 1')).toBeNull();
    expect(screen.getByText('Tick a card to say Yes')).toBeTruthy();
  });

  it('uses one verb: Yes', async () => {
    autoEligible = 1;
    await render(<BulkImageBatchScreen />);
    await yesBar(1);
    await screen.findByText('Yes to all 1');
    for (const old of [/^Confirm/, /^Use this pin$/, /^It's this pin$/, /^Keep$/, /^Auto-confirm/]) {
      expect(screen.queryAllByText(old)).toHaveLength(0);
    }
  });
});

describe('Find pin', () => {
  it('opens on the suggested pin\'s set, outlines the pin that fits the listing, and starts the search from the listing title', async () => {
    await render(<BulkImageBatchScreen />);
    await yesBar(1);
    await fireEvent.press(within(card('a').parent!.parent!).getByText('Find pin'));
    expect(await screen.findByText('Find the right pin')).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/search?set=Paris%202026&q=&offset=0'))).toBe(true));
    expect(await screen.findByText('Same set (12)')).toBeTruthy();
    expect(screen.getByLabelText('Use Castle Mickey, 2026 · LE 400, fits the listing')).toBeTruthy();
    expect(screen.getByText('Fits the listing')).toBeTruthy();
    expect(screen.getByText('Open on eBay ↗')).toBeTruthy();
    expect(screen.getByLabelText('Search the catalogue').props.value).toBe('Disney DLP Castle Mickey LE 400 pin 2026');
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes(`/search?q=${encodeURIComponent('Disney DLP Castle Mickey LE 400 pin 2026')}`))).toBe(true);
    expect(await screen.findByText('Search results (1)')).toBeTruthy();
    for (const action of ['Not in the catalogue: create a new pin', 'Fix crop', 'Skip photo', 'Flag']) expect(screen.getByText(action)).toBeTruthy();
  });

  it('tapping a pin uses it on the card, ticks it and closes; it is sent as a manual pick', async () => {
    jest.useFakeTimers();
    await render(<BulkImageBatchScreen />);
    await yesBar(1);
    await fireEvent.press(within(card('b').parent!.parent!).getByText('Find pin'));
    await fireEvent.press(await screen.findByLabelText(/^Use Castle Donald/));
    expect(screen.queryByText('Find the right pin')).toBeNull();
    expect(within(card('b')).getByText('Castle Donald')).toBeTruthy();
    expect(card('b').props.accessibilityState).toMatchObject({ checked: true });
    await fireEvent.press(await yesBar(2));
    await passUndo();
    const b = confirms().find(([u]) => String(u).endsWith('/items/b/confirm'));
    expect(JSON.parse(String(b![1].body))).toEqual({ pinhuntId: 'PHUK-s1', method: 'manual_search' });
  });

  it('switches to search results, and skip or create act on the photo', async () => {
    await render(<BulkImageBatchScreen />);
    await yesBar(1);
    await fireEvent.press(within(card('a').parent!.parent!).getByText('Find pin'));
    await fireEvent.press(await screen.findByText('Search results (1)'));
    expect(await screen.findByLabelText(/^Use Castle Mickey Glow/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Not in the catalogue: create a new pin'));
    expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ bulkItemId: 'a', prefillTitle: 'Castle Mickey' }) }));
    await fireEvent.press(within(card('b').parent!.parent!).getByText('Find pin'));
    await fireEvent.press(await screen.findByText('Skip photo'));
    await waitFor(() => expect(fetchMock.mock.calls.some(([u, i]) => String(u).endsWith('/items/b/skip') && i?.method === 'POST')).toBe(true));
    expect(await screen.findByText('Check 1')).toBeTruthy();
  });
});

describe('plain-words logic', () => {
  const c = pin('PHUK-1', 'Castle Mickey');
  it('viewCounts: Check = suggested + flagged, Problems = failed + skipped + no match, without photos waiting for Undo', () => {
    const rows = [
      { id: '1', status: 'suggested' }, { id: '2', status: 'flagged' }, { id: '3', status: 'failed' },
      { id: '4', status: 'skipped' }, { id: '5', status: 'unmatched' }, { id: '6', status: 'cleaned' },
    ] as const;
    expect(viewCounts([...rows])).toEqual({ check: 2, problems: 3, all: 6, done: 0 });
    expect(viewCounts([...rows], new Set(['1']))).toEqual({ check: 1, problems: 3, all: 6, done: 0 });
    expect(viewCounts([...rows, { id: '7', status: 'published' }]).done).toBe(1);
  });
  it('pictureReason', () => {
    expect(pictureReason({ match_band: 'confident', match_verified: true }, true).label).toBe('Picture matches');
    expect(pictureReason({ match_band: 'possible', match_verified: true }, true).label).toBe('Picture: close');
    expect(pictureReason({ match_band: 'possible', match_verified: false }, true).label).toBe('Not checked');
    expect(pictureReason({ match_band: 'confident', match_verified: true }, false).label).toBe('Your pick');
  });
  it('listingReason and fitsListing', () => {
    expect(listingReason(c, null)).toBeNull();
    expect(listingReason(c, listing({ candidates: [c] }))?.label).toBe('Listing agrees');
    // No listing match: its facts decide.
    expect(listingReason(c, listing())?.label).toBe('Listing agrees');
    expect(listingReason(c, listing({ read: { ...listing().read, editionSize: 300, year: 2019 } }))?.label).toBe('Listing says LE 300, 2019');
    // Same facts, but the listing names another pin.
    expect(listingReason(c, listing({ candidates: [pin('PHUK-2', 'Castle Minnie')] }))?.label).toBe('Listing says “Castle Mickey”');
    expect(listingReason(c, listing({ read: { ...listing().read, editionSize: null, year: null } }))).toBeNull();
    expect(fitsListing(c, listing({ candidates: [pin('PHUK-2', 'x')] }))).toBe(false);
  });
  it('Find pin starts from the suggested pin\'s set and the listing title', () => {
    const target = {
      item: item('a', 'x') as never,
      current: c,
      detail: { item: { candidates: [c, pin('PHUK-3', 'y', { collection: 'Other set' })] }, pinAndPop: {}, listing: listing() } as never,
    };
    expect(findPinSets(target)).toEqual(['Paris 2026', 'Other set']);
    expect(findPinQuery(target)).toBe('Disney DLP Castle Mickey LE 400 pin 2026');
    expect(findPinQuery({ ...target, detail: undefined })).toBe('Castle Mickey');
  });
});
