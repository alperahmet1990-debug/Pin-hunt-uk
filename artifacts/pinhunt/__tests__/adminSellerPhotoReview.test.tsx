import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { Image, Linking } from 'react-native';
import { SellerPhotoReview } from '../components/admin/live/SellerPhotoReview';
import { UNDO_MS } from '../components/admin/bulkMatcher';
import { gridLayout, listingLine, matchLine, recropState, sellerCounts, sellerProgress, viewerKey } from '../components/admin/live/sellerReview';

jest.setTimeout(20_000);

// Live photos → eBay, to check → Photos, by seller (#1062): a seller list, a
// grid of large photos per seller, the photo large beside the pin's earlier
// one, Keep / Remove with Undo, and Select + "Keep N".
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));

const photo = (id: string, extra: Record<string, unknown> = {}) => ({
  itemId: id, batchId: 'B', seller: 'SampleSellerA', pinhuntId: `PHUK-${id}`, pinTitle: `Pin ${id}`,
  pinImageUrl: `https://cdn.test/${id}.jpg`, photoUrl: `https://cdn.test/${id}.jpg`, live: true,
  hasEarlierPhoto: false, earlierImageUrl: null, pinSet: null, pinYear: null, publishedAt: '2026-12-07T10:00:00Z',
  listingTitle: `Listing ${id}`, listingUrl: `https://www.ebay.co.uk/itm/${id}`, state: 'to_review', note: null, reviewedAt: null, ...extra,
});
const SELLERS = [
  { seller: 'SampleSellerA', to_review: 3, confirmed: 1, removed: 1, samples: ['https://cdn.test/a.jpg', 'https://cdn.test/b.jpg'] },
  { seller: 'SampleSellerB', to_review: 0, confirmed: 2, removed: 0, samples: [] },
];
let toCheck: ReturnType<typeof photo>[] = [];
let keepAnswer: ((ids: string[]) => unknown) | null = null;
let keepRefused: { status: number; error: string } | null = null;

const fetchMock = jest.fn();
beforeEach(() => {
  jest.useRealTimers();
  mockPush.mockReset();
  fetchMock.mockReset();
  keepAnswer = null;
  keepRefused = null;
  toCheck = [
    photo('a', { hasEarlierPhoto: true, earlierImageUrl: 'https://cdn.test/earlier-a.jpg', pinSet: 'Paris Castle Classics', pinYear: 2019 }),
    photo('b'),
    photo('c'),
  ];
  fetchMock.mockImplementation((url: string, init?: { method?: string; body?: string }) => {
    const u = String(url);
    let body: unknown = {};
    if (keepRefused && u.endsWith('/confirm-many')) {
      const { status, error } = keepRefused;
      return Promise.resolve({ ok: false, status, json: () => Promise.resolve({ error }) });
    }
    if (u.includes('/review/sellers')) body = { sellers: SELLERS };
    else if (u.includes('/review/photos?state=to_review')) body = { total: toCheck.length, nextOffset: null, photos: toCheck };
    else if (u.includes('/review/photos?state=confirmed')) body = { total: 1, nextOffset: null, photos: [photo('k', { state: 'confirmed', reviewedAt: '2026-12-09T10:00:00Z' })] };
    else if (u.includes('/review/photos?state=removed')) body = { total: 1, nextOffset: null, photos: [photo('r', { state: 'removed', live: false, note: 'Poor quality' })] };
    else if (u.endsWith('/confirm-many')) {
      const ids = JSON.parse(String(init?.body)).itemIds as string[];
      body = keepAnswer ? keepAnswer(ids) : { confirmed: ids, failed: [] };
    } else if (u.endsWith('/undo')) body = { state: 'to_review' };
    else if (u.endsWith('/remove')) body = { state: 'removed', restoredImageUrl: null };
    else if (u.endsWith('/publish')) body = { publicUrl: 'https://cdn.test/new.jpg' };
    else if (/\/admin\/bulk-images\/items\/[^/]+$/.test(u)) body = { item: { cleanedUrl: 'https://signed/B/a/cleaned-1.jpg', originalUrl: 'https://signed/B/a/cropped-5.jpg' }, erased: true, crop: { sourceUrl: 'https://signed/B/a/original.jpg', box: null, saved: false, rotate: 0 } };
    else if (u.endsWith('/crop')) body = JSON.parse(String(init?.body)).clean === false ? { status: 'cleaned', canRematch: false } : { status: 'confirmed', canRematch: false };
    else if (u.endsWith('/addback') && init?.method === 'POST') body = { status: 'cleaned', cleanedUrl: 'https://signed/B/a/addback-1.jpg', erased: true };
    else if (u.endsWith('/addback')) body = { cleanedUrl: 'https://signed/B/a/cleaned-1.jpg', behindUrl: 'https://signed/B/a/addback-behind.jpg', score: 0.9, erased: false };
    else if (u.endsWith('/keep')) body = { status: 'cleaned', cleanedUrl: 'https://signed/B/a/kept-1.jpg', erased: true };
    else if (u.endsWith('/erase')) body = { status: 'cleaned', cleanedUrl: 'https://signed/B/a/erased-1.jpg', erased: true };
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const calls = (part: string) => fetchMock.mock.calls.filter(([u]) => String(u).includes(part));
const bodies = (part: string) => calls(part).map(([, init]) => JSON.parse(String((init as { body: string }).body)));

/** Open a seller and lay the grid out at a 390 pt phone's width (358 pt inside the padding). */
async function openSeller(name = 'SampleSellerA') {
  await render(<SellerPhotoReview onChanged={jest.fn()} />);
  await fireEvent.press(await screen.findByTestId(`seller-row-${name}`));
  const grid = await screen.findByTestId('seller-grid');
  await fireEvent(grid, 'layout', { nativeEvent: { layout: { width: 358, height: 800 } } });
}
const passUndo = () => act(async () => { jest.advanceTimersByTime(UNDO_MS); });

describe('eBay seller photos, by seller', () => {
  it('opens on a seller list with counts, a progress bar and sample photos', async () => {
    await render(<SellerPhotoReview onChanged={jest.fn()} />);
    const a = await screen.findByTestId('seller-row-SampleSellerA');
    expect(within(a).getByText('SampleSellerA')).toBeTruthy();
    expect(within(a).getByText('3 to check · 1 kept · 1 removed')).toBeTruthy();
    // 2 of 5 decided.
    expect(screen.getByTestId('seller-progress-SampleSellerA').props.accessibilityValue).toEqual({ min: 0, max: 100, now: 40 });
    expect(a.props.accessibilityLabel).toBe('SampleSellerA: 3 to check · 1 kept · 1 removed');
    // In the order the server ranks them (most left to check first).
    const rows = screen.getAllByTestId(/^seller-row-/).map((r) => r.props.testID);
    expect(rows).toEqual(['seller-row-SampleSellerA', 'seller-row-SampleSellerB']);
  });

  it("a seller's photos are a grid of tiles at least 170 pt on a 390 pt phone, with To check / Kept / Removed", async () => {
    await openSeller();
    expect(await screen.findByText('Pin a')).toBeTruthy();
    expect(calls('/review/photos?state=to_review&seller=SampleSellerA&offset=0')).toHaveLength(1);
    const tile = screen.getByTestId('seller-tile-a');
    expect(tile.props.style.width).toBeGreaterThanOrEqual(170);
    expect(screen.getByText('To check · 3')).toBeTruthy();
    expect(screen.getByText('Kept · 1')).toBeTruthy();
    expect(screen.getByText('Removed · 1')).toBeTruthy();
    await fireEvent.press(screen.getByText('Kept · 1'));
    expect(await screen.findByText('Pin k')).toBeTruthy();
    expect(calls('state=confirmed&seller=SampleSellerA')).toHaveLength(1);
    await fireEvent.press(screen.getByTestId('seller-back'));
    expect(await screen.findByTestId('seller-row-SampleSellerB')).toBeTruthy();
  });

  it("opening a photo shows it large beside the pin's earlier photo, with set and year; next and previous stay in the seller", async () => {
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    expect(screen.getByLabelText("Seller's photo of Pin a")).toBeTruthy();
    expect(screen.getByLabelText("The pin's earlier photo of Pin a")).toBeTruthy();
    expect(screen.getByText('Paris Castle Classics · 2019')).toBeTruthy();
    expect(screen.getByText('SampleSellerA · 1 of 3')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('viewer-next'));
    expect(screen.getByText('SampleSellerA · 2 of 3')).toBeTruthy();
    // No earlier photo: says so.
    expect(screen.getByText('The pin had no photo before this one, so Remove leaves it with none.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('viewer-previous'));
    expect(screen.getByText('SampleSellerA · 1 of 3')).toBeTruthy();
    expect(screen.getByTestId('viewer-previous').props.accessibilityState).toEqual({ disabled: true });
  });

  it('Keep is one tap: saved at once, the next photo opens, and Undo puts it back in To check', async () => {
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-keep'));
    await waitFor(() => expect(bodies('/confirm-many')).toEqual([{ itemIds: ['a'] }]));
    // The next photo is showing, and a is out of the grid.
    expect(screen.getByLabelText("Seller's photo of Pin b")).toBeTruthy();
    expect(screen.getAllByText('1 kept').length).toBeGreaterThan(0);
    await fireEvent.press(screen.getAllByLabelText('Undo: put the 1 photo back')[0]);
    await waitFor(() => expect(calls('/review/photos/a/undo')).toHaveLength(1));
    // The list is read again, so a is back.
    await waitFor(() => expect(calls('/review/photos?state=to_review&seller=SampleSellerA&offset=0').length).toBeGreaterThanOrEqual(2));
  });

  it('Remove is one tap plus a reason; nothing is sent until the Undo bar goes', async () => {
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    jest.useFakeTimers();
    await fireEvent.press(screen.getByTestId('viewer-remove'));
    expect(screen.getByText(/The pin goes back to its earlier photo/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Remove: Poor quality'));
    // Next photo opens at once; the removal waits for the bar.
    expect(screen.getByLabelText("Seller's photo of Pin b")).toBeTruthy();
    expect(screen.getAllByText('1 removed').length).toBeGreaterThan(0);
    expect(calls('/remove')).toHaveLength(0);
    await passUndo();
    await waitFor(() => expect(bodies('/review/photos/a/remove')).toEqual([{ reason: 'Poor quality' }]));
  });

  it('Undo on a Remove never sends it: the photo stays on its pin and comes back to To check', async () => {
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    jest.useFakeTimers();
    await fireEvent.press(screen.getByTestId('viewer-remove'));
    await fireEvent.press(screen.getByLabelText('Remove: Wrong pin'));
    await fireEvent.press(screen.getAllByLabelText('Undo: put the 1 photo back')[0]);
    await passUndo();
    expect(calls('/remove')).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('viewer-close'));
    expect(screen.getByTestId('seller-tile-a')).toBeTruthy();
  });

  it('the Undo bar says "kept" for a Keep and "removed" for a held Remove, in the viewer and in the grid', async () => {
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-keep'));
    await waitFor(() => expect(bodies('/confirm-many')).toEqual([{ itemIds: ['a'] }]));
    expect(screen.getAllByText('1 kept').length).toBeGreaterThan(0);
    expect(screen.queryByText('1 removed')).toBeNull();
    await fireEvent.press(screen.getByTestId('viewer-close'));
    expect(screen.getAllByText('1 kept').length).toBeGreaterThan(0);
    expect(screen.queryByText('1 removed')).toBeNull();

    await fireEvent.press(screen.getByTestId('seller-tile-b'));
    jest.useFakeTimers();
    await fireEvent.press(screen.getByTestId('viewer-remove'));
    await fireEvent.press(screen.getByLabelText('Remove: Wrong pin'));
    // While the removal is held, the bar never calls it a keep.
    expect(screen.getAllByText('1 removed').length).toBeGreaterThan(0);
    expect(screen.queryByText('1 kept')).toBeNull();
    await fireEvent.press(screen.getByTestId('viewer-close'));
    expect(screen.getAllByText('1 removed').length).toBeGreaterThan(0);
    expect(screen.queryByText('1 kept')).toBeNull();
  });

  it.each([
    ['going back to All sellers', 'seller-back'],
    ['switching to the Kept filter', 'seller-state-confirmed'],
  ])('a held Remove is still sent after %s', async (_what, testID) => {
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    jest.useFakeTimers();
    await fireEvent.press(screen.getByTestId('viewer-remove'));
    await fireEvent.press(screen.getByLabelText('Remove: Poor quality'));
    await fireEvent.press(screen.getByTestId('viewer-close'));
    await fireEvent.press(screen.getByTestId(testID));
    expect(calls('/remove')).toHaveLength(0);
    await passUndo();
    await waitFor(() => expect(bodies('/review/photos/a/remove')).toEqual([{ reason: 'Poor quality' }]));
  });

  it('a held Remove is sent at once, with keepalive, when the whole panel goes away (tab switch or leaving the screen)', async () => {
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    jest.useFakeTimers();
    await fireEvent.press(screen.getByTestId('viewer-remove'));
    await fireEvent.press(screen.getByLabelText('Remove: Poor quality'));
    expect(calls('/remove')).toHaveLength(0);
    await act(async () => { screen.unmount(); });
    expect(bodies('/review/photos/a/remove')).toEqual([{ reason: 'Poor quality' }]);
    expect((calls('/review/photos/a/remove')[0][1] as { keepalive?: boolean }).keepalive).toBe(true);
  });

  it('Select + "Keep N" keeps several photos in one call', async () => {
    await openSeller();
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByTestId('select-mode'));
    expect(screen.getByTestId('seller-tile-a').props.accessibilityRole).toBe('checkbox');
    await fireEvent.press(screen.getByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('seller-tile-c'));
    expect(screen.getByTestId('seller-tile-c').props.accessibilityState).toEqual({ checked: true });
    await fireEvent.press(screen.getByText('Keep 2'));
    await waitFor(() => expect(bodies('/confirm-many')).toEqual([{ itemIds: ['a', 'c'] }]));
    expect(screen.getByText('2 kept')).toBeTruthy();
    expect(screen.queryByTestId('seller-tile-a')).toBeNull();
    expect(screen.getByTestId('seller-tile-b')).toBeTruthy();
  });

  it('a photo the server would not keep comes back with the reason', async () => {
    keepAnswer = (ids) => ({ confirmed: ids.filter((id) => id !== 'c'), failed: [{ itemId: 'c', error: "That isn't a seller photo." }] });
    await openSeller();
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByTestId('select-mode'));
    await fireEvent.press(screen.getByText('Tick all shown'));
    await fireEvent.press(screen.getByText('Keep 3'));
    expect(await screen.findByText(/Couldn't keep 1 \(That isn't a seller photo\.\)\. It's back in To check\./)).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('seller-tile-c')).toBeTruthy());
    expect(screen.queryByTestId('seller-tile-a')).toBeNull();
  });

  it('when the server refuses the whole Keep, the photos come back with the reason', async () => {
    keepRefused = { status: 503, error: "Reviews can't be saved yet: run migration 115." };
    await openSeller();
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByTestId('select-mode'));
    await fireEvent.press(screen.getByText('Tick all shown'));
    await fireEvent.press(screen.getByText('Keep 3'));
    expect(await screen.findByText(/Couldn't keep them \(.*run migration 115.*\)\. They're back in To check\./)).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('seller-tile-a')).toBeTruthy());
    expect(screen.getByTestId('seller-tile-c')).toBeTruthy();
  });

  it('photos with no seller have their own row, and its grid asks for them by noSeller, not by a name', async () => {
    const sellers = [...SELLERS, { seller: null, to_review: 1, confirmed: 0, removed: 0, samples: [] }];
    fetchMock.mockImplementation((url: string) => {
      const u = String(url);
      const body = u.includes('/review/sellers') ? { sellers }
        : u.includes('/review/photos?state=to_review&noSeller=1') ? { total: 1, nextOffset: null, photos: [photo('n', { seller: null })] }
        : { total: 0, nextOffset: null, photos: [] };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    });
    await render(<SellerPhotoReview onChanged={jest.fn()} />);
    const row = await screen.findByTestId('seller-row-none');
    expect(within(row).getByText('No seller')).toBeTruthy();
    expect(row.props.accessibilityLabel).toBe('No seller: 1 to check · 0 kept · 0 removed');
    await fireEvent.press(row);
    await fireEvent(await screen.findByTestId('seller-grid'), 'layout', { nativeEvent: { layout: { width: 358, height: 800 } } });
    expect(await screen.findByText('Pin n')).toBeTruthy();
    expect(calls('/review/photos?state=to_review&noSeller=1&offset=0')).toHaveLength(1);
    expect(calls('seller=')).toHaveLength(0);
    await fireEvent.press(screen.getByTestId('seller-tile-n'));
    expect(screen.getByText('No seller · 1 of 1')).toBeTruthy();
  });

  it('kept and removed photos show what was decided; a kept one can go back to To check', async () => {
    await openSeller();
    await fireEvent.press(await screen.findByText('Kept · 1'));
    await fireEvent.press(await screen.findByTestId('seller-tile-k'));
    expect(screen.queryByTestId('viewer-keep')).toBeNull();
    await fireEvent.press(screen.getByText('Back to To check'));
    await waitFor(() => expect(calls('/review/photos/k/undo')).toHaveLength(1));

    await fireEvent.press(screen.getByText('Removed · 1'));
    await fireEvent.press(await screen.findByTestId('seller-tile-r'));
    expect(screen.getByText(/Removed: Poor quality\. To put it back, reopen it in its batch/)).toBeTruthy();
  });

  it('links a safe listing only, and the title opens the pin page', async () => {
    toCheck = [photo('a'), photo('x', { listingTitle: 'Script link', listingUrl: 'javascript:alert(1)' })];
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByLabelText('eBay listing: Listing a'));
    expect(open).toHaveBeenCalledWith('https://www.ebay.co.uk/itm/a');
    await fireEvent.press(screen.getByTestId('viewer-next'));
    expect(screen.getByText('Script link')).toBeTruthy();
    expect(screen.queryByLabelText('eBay listing: Script link')).toBeNull();
    open.mockRestore();
    await fireEvent.press(screen.getByLabelText('Open pin: Pin x'));
    expect(mockPush).toHaveBeenCalledWith('/pin/PHUK-x');
  });
});

describe('checking a photo against Pin & Pop, and fixing it', () => {
  const PP = { externalId: '12345', pageUrl: 'https://pinandpop.com/pins/12345', imageUrl: 'https://pinandpop.test/12345.jpg' };

  it('the large view shows the Pin & Pop picture beside the seller photo, how it was matched and what the listing said', async () => {
    toCheck = [photo('a', {
      pinSet: 'Paris Castle Classics', pinYear: 2019, pinEdition: 'Limited Edition 500', pinAndPop: PP,
      match: { confidence: 96, band: 'confident', verified: true, method: 'suggested_top', confirmedAt: null },
      listing: { pinName: 'Castle spinner', year: 2019, edition: 'LE 500' },
    }), photo('b')];
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await openSeller();
    // A small Pin & Pop picture on the tile too.
    expect(await screen.findByTestId('seller-tile-pp-a', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId('seller-tile-pp-b', { includeHiddenElements: true })).toBeNull();
    await fireEvent.press(screen.getByTestId('seller-tile-a'));
    expect(screen.getByLabelText('Pin & Pop picture of Pin a').props.source).toEqual({ uri: PP.imageUrl });
    expect(screen.getByText('Pin & Pop: what the pin should look like')).toBeTruthy();
    expect(screen.getByText('Paris Castle Classics · 2019 · Limited Edition 500')).toBeTruthy();
    expect(screen.getByTestId('viewer-match').props.children).toBe("Matched 96% · confident · checked against a picture · the matcher’s first pick");
    expect(screen.getByTestId('viewer-listing-says').props.children).toBe('Listing says: Castle spinner · 2019 · LE 500');
    await fireEvent.press(screen.getByTestId('viewer-pinandpop-link'));
    expect(open).toHaveBeenCalledWith(PP.pageUrl);
    open.mockRestore();
    // The next photo has no Pin & Pop picture: says so rather than leaving a gap.
    await fireEvent.press(screen.getByTestId('viewer-next'));
    expect(screen.getByText('No Pin & Pop picture for this pin')).toBeTruthy();
    expect(screen.queryByTestId('viewer-pinandpop-link')).toBeNull();
  });

  it('the seller page says what to do, and Crop / straighten opens the crop editor with Straighten', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(1000, 800));
    await openSeller();
    expect(await screen.findByTestId('how-to-check')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-crop'));
    expect(await screen.findByTestId('straighten')).toBeTruthy();
    // Turn it 1° and save the whole photo: the turn goes with the crop, on the first upload.
    await fireEvent.press(screen.getByText('+1°'));
    await fireEvent.press(screen.getByText('Whole photo'));
    await fireEvent.press(screen.getByText('Crop & clean'));
    await waitFor(() => expect(calls('/items/a/crop')).toHaveLength(1));
    expect(bodies('/items/a/crop')).toEqual([{ box: [0, 0, 1, 1], on: 'source', rotate: 1 }]);
    expect(await screen.findByText(/Crop saved\. It is being cleaned now/)).toBeTruthy();
    jest.restoreAllMocks();
  });

  it('Oval in the crop editor is sent with the crop', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(1000, 800));
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-crop'));
    await screen.findByTestId('crop-shape');
    await fireEvent.press(screen.getByText('Whole photo'));
    await fireEvent.press(screen.getByText('Oval'));
    expect(screen.getByTestId('crop-oval')).toBeTruthy();
    await fireEvent.press(screen.getByText('Crop & clean'));
    await waitFor(() => expect(calls('/items/a/crop')).toHaveLength(1));
    expect(bodies('/items/a/crop')).toEqual([{ box: [0, 0, 1, 1], on: 'source', shape: 'oval' }]);
    jest.restoreAllMocks();
  });

  it('Crop & watermark sends the crop with no clean-up, and the Pin & Pop picture sits beside the photo', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(1000, 800));
    toCheck = [photo('a', { pinAndPop: { externalId: '1', pageUrl: 'https://pinandpop.com/pins/1', imageUrl: 'https://pinandpop.test/1.jpg' } })];
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-crop'));
    await screen.findByTestId('crop-shape');
    expect(screen.getByLabelText('Pin & Pop picture of this pin').props.source).toEqual({ uri: 'https://pinandpop.test/1.jpg' });
    await fireEvent.press(screen.getByText('Whole photo'));
    await fireEvent.press(screen.getByTestId('crop-no-clean'));
    await waitFor(() => expect(calls('/items/a/crop')).toHaveLength(1));
    expect(bodies('/items/a/crop')).toEqual([{ box: [0, 0, 1, 1], on: 'source', clean: false }]);
    expect(await screen.findByText(/Cropped, no clean-up\. Check the new crop, then Publish new crop/)).toBeTruthy();
    jest.restoreAllMocks();
  });

  it('the eraser and keep brush show the Pin & Pop picture too', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(400, 400));
    toCheck = [photo('a', { pinAndPop: { externalId: '1', pageUrl: 'https://pinandpop.com/pins/1', imageUrl: 'https://pinandpop.test/1.jpg' } })];
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-erase'));
    await screen.findByTestId('erase-photo');
    expect(screen.getByTestId('reference-pane')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Cancel'));
    await fireEvent.press(screen.getByTestId('viewer-keep-brush'));
    await screen.findByTestId('keep-photo');
    expect(screen.getByTestId('reference-pane')).toBeTruthy();
    jest.restoreAllMocks();
  });

  it('Erase leftovers: paint over the cleaned photo, Save sends the strokes, and says to publish', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(400, 400));
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-erase'));
    expect(await screen.findByTestId('erase-photo')).toBeTruthy();
    const surface = screen.getByTestId('erase-surface');
    const at = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y } });
    await fireEvent(surface, 'responderGrant', at(0, 0));
    await fireEvent(surface, 'responderMove', at(1, 0));
    expect(screen.getByLabelText('Save').props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent(surface, 'responderMove', at(100, 0));
    await fireEvent(surface, 'responderRelease', at(100, 0));
    await fireEvent.press(screen.getByLabelText('Large'));
    await fireEvent(surface, 'responderGrant', at(50, 50));
    await fireEvent(surface, 'responderRelease', at(50, 50));
    await fireEvent.press(screen.getByLabelText('Save'));
    await waitFor(() => expect(calls('/items/a/erase')).toHaveLength(1));
    const [{ strokes }] = bodies('/items/a/erase');
    expect(strokes).toHaveLength(2);
    expect(strokes[0].r).toBe(0.025);
    expect(strokes[0].points[0]).toEqual([0, 0]);
    expect(strokes[0].points).toHaveLength(2); // the 1px move was too small to keep
    expect(strokes[1]).toEqual({ r: 0.05, points: [[expect.any(Number), expect.any(Number)]] });
    expect(await screen.findByText(/Erased\. Check the new photo, then Publish new crop/)).toBeTruthy();
    jest.restoreAllMocks();
  });

  it('Erase leftovers with a shape: drag a rectangle round the pin and whiten everything outside it', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(400, 400));
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-erase'));
    await screen.findByTestId('erase-photo');
    await fireEvent.press(screen.getByLabelText('Shape'));
    expect(screen.getByLabelText('Rectangle').props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByLabelText('Outside'));
    const surface = screen.getByTestId('erase-surface');
    const at = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y } });
    await fireEvent(surface, 'responderGrant', at(100, 50));
    await fireEvent(surface, 'responderMove', at(300, 350));
    await fireEvent(surface, 'responderRelease', at(300, 350));
    await fireEvent.press(screen.getByLabelText('Inside'));
    await fireEvent(surface, 'responderGrant', at(120, 300));
    await fireEvent(surface, 'responderMove', at(200, 340));
    await fireEvent(surface, 'responderRelease', at(200, 340));
    await fireEvent.press(screen.getByLabelText('Save'));
    await waitFor(() => expect(calls('/items/a/erase')).toHaveLength(1));
    const [{ strokes }] = bodies('/items/a/erase');
    expect(strokes).toHaveLength(2);
    expect(strokes[0]).toMatchObject({ r: 0.004, fill: true, outside: true });
    expect(strokes[1]).toMatchObject({ r: 0.004, fill: true });
    expect(strokes[1].outside).toBeUndefined();
    // A rectangle: four corners, closed, as wide and tall as the drag (2 : 3 here).
    const [p0, p1, p2] = strokes[0].points;
    expect(strokes[0].points).toHaveLength(5);
    expect((p1[0] - p0[0]) / (p2[1] - p1[1])).toBeCloseTo(2 / 3, 2);
    jest.restoreAllMocks();
  });

  it('Paint what to keep: outline the pin on the photo before clean-up, Save sends the strokes', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(400, 400));
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-keep-brush'));
    const img = await screen.findByTestId('keep-photo');
    expect(img.props.source).toEqual({ uri: 'https://signed/B/a/cropped-5.jpg' });
    const surface = screen.getByTestId('keep-surface');
    const at = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y } });
    await fireEvent.press(screen.getByLabelText('Outline'));
    // A tap with Outline keeps nothing.
    await fireEvent(surface, 'responderGrant', at(10, 10));
    await fireEvent(surface, 'responderRelease', at(10, 10));
    expect(screen.getByLabelText('Save').props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent(surface, 'responderGrant', at(100, 100));
    await fireEvent(surface, 'responderMove', at(300, 100));
    await fireEvent(surface, 'responderMove', at(300, 300));
    await fireEvent(surface, 'responderRelease', at(300, 300));
    await fireEvent.press(screen.getByLabelText('Unpaint'));
    await fireEvent.press(screen.getByLabelText('Large'));
    await fireEvent(surface, 'responderGrant', at(200, 200));
    await fireEvent(surface, 'responderRelease', at(200, 200));
    await fireEvent.press(screen.getByLabelText('Save'));
    await waitFor(() => expect(calls('/items/a/keep')).toHaveLength(1));
    const [{ strokes }] = bodies('/items/a/keep');
    expect(strokes).toEqual([
      { r: 0.004, fill: true, points: expect.any(Array) },
      { r: 0.05, cut: true, points: [[expect.any(Number), expect.any(Number)]] },
    ]);
    // A closed shape round the pin: right, then down, at the photo's scale.
    const [a, b, c] = strokes[0].points;
    expect(strokes[0].points).toHaveLength(3);
    expect(b[0] / a[0]).toBeCloseTo(3, 1);
    expect(c[1] / b[1]).toBeCloseTo(3, 1);
    expect(strokes[1].points[0][0]).toBeCloseTo(2 * a[0], 2);
    expect(await screen.findByText(/Saved what you painted\. Check the new photo, then Publish new crop/)).toBeTruthy();
    jest.restoreAllMocks();
  });

  it('Paint what to keep starts with a shape: drag a circle, then paint inside it', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(400, 400));
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-keep-brush'));
    await screen.findByTestId('keep-photo');
    expect(screen.getByLabelText('Oval').props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(screen.getByLabelText('Circle'));
    const surface = screen.getByTestId('keep-surface');
    const at = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y } });
    await fireEvent(surface, 'responderGrant', at(100, 100));
    await fireEvent(surface, 'responderMove', at(300, 250));
    await fireEvent(surface, 'responderRelease', at(300, 250));
    await fireEvent.press(screen.getByLabelText('Paint'));
    await fireEvent(surface, 'responderGrant', at(200, 200));
    await fireEvent(surface, 'responderRelease', at(200, 200));
    await fireEvent.press(screen.getByLabelText('Save'));
    await waitFor(() => expect(calls('/items/a/keep')).toHaveLength(1));
    const [{ strokes }] = bodies('/items/a/keep');
    expect(strokes).toHaveLength(2);
    expect(strokes[0]).toMatchObject({ r: 0.004, fill: true });
    const xs = strokes[0].points.map((q: number[]) => q[0]);
    const ys = strokes[0].points.map((q: number[]) => q[1]);
    // Dragged 200 across and 150 down: a circle as wide as it is tall.
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(Math.max(...ys) - Math.min(...ys), 2);
    expect(strokes[1]).toEqual({ r: 0.025, points: [[expect.any(Number), expect.any(Number)]] });
    jest.restoreAllMocks();
  });

  it('Add back what was cut: paints on the clean-up with the photo behind it, Save sends the strokes', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(400, 400));
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-add-back'));
    const img = await screen.findByTestId('addback-cleaned');
    expect(img.props.source).toEqual({ uri: 'https://signed/B/a/cleaned-1.jpg' });
    expect(screen.queryByLabelText("Back to Pixian's clean-up")).toBeNull();
    expect(screen.getByLabelText('Save').props.accessibilityState).toMatchObject({ disabled: true });
    const surface = screen.getByTestId('addback-surface');
    const at = (x: number, y: number) => ({ nativeEvent: { locationX: x, locationY: y } });
    await fireEvent(surface, 'responderGrant', at(100, 60));
    await fireEvent(surface, 'responderMove', at(160, 60));
    await fireEvent(surface, 'responderRelease', at(160, 60));
    await fireEvent.press(screen.getByLabelText('Remove leftovers'));
    await fireEvent(surface, 'responderGrant', at(380, 380));
    await fireEvent(surface, 'responderRelease', at(380, 380));
    await fireEvent.press(screen.getByLabelText('Save'));
    await waitFor(() => expect(calls('/items/a/addback').filter(([, i]) => i?.method === 'POST')).toHaveLength(1));
    const { strokes } = JSON.parse(calls('/items/a/addback').find(([, i]) => i?.method === 'POST')![1].body);
    expect(strokes).toEqual([
      { r: 0.025, points: [[expect.any(Number), expect.any(Number)], [expect.any(Number), expect.any(Number)]] },
      { r: 0.025, cut: true, points: [[expect.any(Number), expect.any(Number)]] },
    ]);
    // Added back along the top, removed near the far corner, at the clean-up's scale.
    const [[x0, y0], [x1]] = strokes[0].points;
    expect(x1 / x0).toBeCloseTo(1.6, 1);
    expect(strokes[1].points[0][0] / x0).toBeCloseTo(3.8, 1);
    expect(strokes[1].points[0][1] / y0).toBeCloseTo(380 / 60, 1);
    expect(await screen.findByText(/Added back what you painted\. Check the new photo, then Publish new crop/)).toBeTruthy();
    jest.restoreAllMocks();
  });

  it("Paint what to keep can go back to Pixian's clean-up", async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(400, 400));
    await openSeller();
    await fireEvent.press(await screen.findByTestId('seller-tile-a'));
    await fireEvent.press(screen.getByTestId('viewer-keep-brush'));
    await fireEvent.press(await screen.findByLabelText("Back to Pixian's clean-up"));
    await waitFor(() => expect(calls('/items/a/erase')).toHaveLength(1));
    expect(bodies('/items/a/erase')).toEqual([{ restore: true }]);
    expect(await screen.findByText(/Back to Pixian's clean-up\. Publish new crop/)).toBeTruthy();
    jest.restoreAllMocks();
  });

  it('a removed photo cannot be cropped from here', async () => {
    await openSeller();
    await fireEvent.press(await screen.findByText('Removed · 1'));
    await fireEvent.press(await screen.findByTestId('seller-tile-r'));
    expect(screen.queryByTestId('viewer-crop')).toBeNull();
    expect(screen.queryByTestId('viewer-erase')).toBeNull();
    expect(screen.queryByTestId('viewer-keep-brush')).toBeNull();
    expect(screen.queryByTestId('viewer-add-back')).toBeNull();
  });

  it('a new crop being cleaned says so; once ready, Publish new crop puts it on the pin', async () => {
    toCheck = [
      photo('a', { status: 'confirmed', newCleanUrl: null }),
      photo('b', { status: 'cleaned', newCleanUrl: 'https://signed/B/b/cleaned-2.png' }),
    ];
    await openSeller();
    expect(screen.getByText('Cleaning new crop')).toBeTruthy();
    expect(screen.getByText('New crop ready')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('seller-tile-a'));
    expect(screen.getByTestId('viewer-recrop-cleaning')).toBeTruthy();
    expect(screen.queryByTestId('viewer-crop')).toBeNull();
    const before = calls('/review/photos?state=to_review').length;
    await fireEvent.press(screen.getByTestId('viewer-check-again'));
    await waitFor(() => expect(calls('/review/photos?state=to_review').length).toBe(before + 1));

    await fireEvent.press(screen.getByTestId('viewer-next'));
    expect(screen.getByLabelText('New crop of Pin b').props.source).toEqual({ uri: 'https://signed/B/b/cleaned-2.png' });
    await fireEvent.press(screen.getByTestId('viewer-publish-new'));
    await waitFor(() => expect(calls('/admin/bulk-images/items/b/publish')).toHaveLength(1));
    expect(bodies('/admin/bulk-images/items/b/publish')).toEqual([{}]);
  });

  it('chips layout (its own page): a chip per seller, the first seller open, no seller list to go back to', async () => {
    await render(<SellerPhotoReview onChanged={jest.fn()} layout="chips" />);
    expect(await screen.findByTestId('seller-chip-SampleSellerA')).toBeTruthy();
    expect(screen.getByTestId('seller-chip-SampleSellerB')).toBeTruthy();
    expect(await screen.findByTestId('seller-grid')).toBeTruthy();
    expect(screen.queryByTestId('seller-back')).toBeNull();
    expect(screen.queryByTestId('seller-row-SampleSellerA')).toBeNull();
    await fireEvent.press(screen.getByTestId('seller-chip-SampleSellerB'));
    expect(await screen.findByText('Kept · 2')).toBeTruthy();
  });
});

describe('seller review helpers', () => {
  it('says how a photo was matched and what its listing said, or nothing', () => {
    expect(matchLine(null)).toBeNull();
    expect(matchLine({ confidence: null, band: null, verified: false, method: null, confirmedAt: null })).toBeNull();
    expect(matchLine({ confidence: null, band: null, verified: false, method: 'manual_search', confirmedAt: null })).toBe('Match: picked by hand (search)');
    expect(listingLine({ pinName: null, year: null, edition: null })).toBeNull();
    expect(listingLine({ pinName: 'Stitch', year: null, edition: null })).toBe('Listing says: Stitch');
  });

  it('a re-cropped live photo is cleaning, then ready; anything else is neither', () => {
    expect(recropState({ live: true })).toBeNull();
    expect(recropState({ live: true, status: 'published' })).toBeNull();
    expect(recropState({ live: true, status: 'confirmed' })).toBe('cleaning');
    expect(recropState({ live: true, status: 'cleaning' })).toBe('cleaning');
    expect(recropState({ live: true, status: 'cleaned', newCleanUrl: 'https://x' })).toBe('ready');
    expect(recropState({ live: false, status: 'confirmed' })).toBeNull();
  });

  it('fits as many tiles of at least 170 pt as the width allows, never fewer than 2', () => {
    expect(gridLayout(358)).toEqual({ columns: 2, tile: 173 });
    expect(gridLayout(288)).toEqual({ columns: 2, tile: 138 });
    expect(gridLayout(736).columns).toBe(4);
    expect(gridLayout(1068).tile).toBeGreaterThanOrEqual(170);
  });

  it('counts and progress for a seller row', () => {
    expect(sellerCounts({ to_review: 1506, confirmed: 2, removed: 0 })).toBe('1,506 to check · 2 kept · 0 removed');
    expect(sellerCounts({ to_review: 0, confirmed: 2, removed: 0, waiting: 3 })).toBe('0 to check · 2 kept · 0 removed · 3 waiting to go live');
    // Waiting photos still need a decision.
    expect(sellerProgress({ to_review: 0, confirmed: 1, removed: 0, waiting: 1 })).toBe(0.5);
    expect(sellerProgress({ to_review: 3, confirmed: 1, removed: 1 })).toBeCloseTo(0.4);
    expect(sellerProgress({ to_review: 0, confirmed: 0, removed: 0 })).toBe(1);
  });

  it('keys in the large view: K, R then 1–4, U, arrows, Esc', () => {
    expect(viewerKey('k', false, 4)).toEqual({ do: 'keep' });
    expect(viewerKey('K', false, 4)).toEqual({ do: 'keep' });
    expect(viewerKey('r', false, 4)).toEqual({ do: 'remove' });
    expect(viewerKey('2', true, 4)).toEqual({ do: 'reason', index: 1 });
    expect(viewerKey('2', false, 4)).toBeNull();
    expect(viewerKey('5', true, 4)).toBeNull();
    expect(viewerKey('u', false, 4)).toEqual({ do: 'undo' });
    expect(viewerKey('ArrowRight', false, 4)).toEqual({ do: 'next' });
    expect(viewerKey('ArrowLeft', false, 4)).toEqual({ do: 'previous' });
    expect(viewerKey('Escape', false, 4)).toEqual({ do: 'close' });
    expect(viewerKey('x', false, 4)).toBeNull();
  });
});
