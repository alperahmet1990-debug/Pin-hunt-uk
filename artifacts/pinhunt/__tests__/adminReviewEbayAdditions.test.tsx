import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { EbayReviewPanel } from '../components/admin/live/EbayReviewPanel';

jest.setTimeout(20_000);

// Admin → Bulk Image Matcher → Live photos → eBay, to check (was Review eBay
// additions): keep or remove each seller photo and each pin made from a listing; publish or reject photos
// still waiting to go live.
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));
jest.mock('@/utils/bulkImageUpload', () => ({ filesToUploads: () => [], pickPhotos: async () => [], uploadAll: async () => {} }));

const photo = (id: string, extra: Record<string, unknown> = {}) => ({
  itemId: id, batchId: 'B', seller: 'DisneyPinLocators23', pinhuntId: `PHUK-${id}`, pinTitle: `Pin ${id}`,
  pinImageUrl: `https://cdn/${id}.jpg`, live: true, hasEarlierPhoto: false, publishedAt: '2026-12-07T10:00:00Z',
  listingTitle: `Listing ${id}`, listingUrl: `https://www.ebay.com/itm/${id}`, state: 'to_review', note: null, reviewedAt: null, ...extra,
});
const SUMMARY = {
  photos: { to_review: 2, confirmed: 1, removed: 0, waiting: 1, bySeller: { DisneyPinLocators23: 1, QualityPins4U: 1 } },
  pins: { to_review: 1, confirmed: 0, removed: 0 },
  bulkAutomationPaused: true,
};

const fetchMock = jest.fn();
let failNext: { suffix: string; status: number; body: unknown } | null = null;
beforeEach(() => {
  mockPush.mockReset();
  fetchMock.mockReset();
  failNext = null;
  fetchMock.mockImplementation((url: string) => {
    const u = String(url);
    if (failNext && u.includes(failNext.suffix)) {
      const f = failNext;
      failNext = null;
      return Promise.resolve({ ok: false, status: f.status, json: () => Promise.resolve(f.body) });
    }
    const body = u.includes('/review/summary') ? SUMMARY
      : u.includes('/review/photos?state=to_review') ? { total: 2, nextOffset: null, photos: [photo('a'), photo('b', { seller: 'QualityPins4U', hasEarlierPhoto: true })] }
      : u.includes('/review/photos?state=confirmed') ? { total: 1, nextOffset: null, photos: [photo('c', { state: 'confirmed', note: null, reviewedAt: '2026-12-09T10:00:00Z' })] }
      : u.includes('/review/waiting') ? { total: 1, photos: [{ itemId: 'w', batchId: 'B', seller: 'DisneyPinLocators23', status: 'cleaned', pinhuntId: 'PHUK-W', pinTitle: 'Pin w', pinHasPhoto: true, listingTitle: null, listingUrl: null, confirmedAt: null, originalUrl: 'https://signed/w.jpg', cleanedUrl: 'https://signed/w-clean.jpg' }] }
      : u.includes('/review/pins?state=to_review') ? { total: 1, nextOffset: null, pins: [{ pinId: 'n1', pinhuntId: 'PHUK-N1', title: 'Witch Minnie', imageUrl: null, collection: 'Halloween', releaseYear: 2025, createdAt: '2026-12-05T10:00:00Z', listingUrl: 'https://www.ebay.com/itm/9', listingTitle: 'Witch Minnie LE 2000', hidden: false, state: 'to_review', note: null, reviewedAt: null }] }
      : u.includes('/review/pins?state=') ? { total: 0, nextOffset: null, pins: [] }
      : u.includes('/review/photos?state=') ? { total: 0, nextOffset: null, photos: [] }
      : {};
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const calls = (part: string) => fetchMock.mock.calls.filter(([u]) => String(u).includes(part));
const bodyOf = (part: string) => JSON.parse(String((calls(part)[0][1] as { body: string }).body));

describe('Live photos · eBay, to check', () => {
  it('shows counts, the pause, and the photos to review with seller and listing', async () => {
    await render(<EbayReviewPanel />);
    expect(await screen.findByText('Pin a')).toBeTruthy();
    expect(screen.getByText('Photos · 2')).toBeTruthy();
    expect(screen.getByText('Waiting to go live · 1')).toBeTruthy();
    expect(screen.getByText('New pins · 1')).toBeTruthy();
    expect(screen.getByTestId('review-paused')).toBeTruthy();
    expect(screen.getByText('Listing a')).toBeTruthy();
    expect(screen.getByText('Replaced an earlier photo')).toBeTruthy();
    expect(screen.getByText('To review · 2')).toBeTruthy();
  });

  it('filters by seller and by state', async () => {
    await render(<EbayReviewPanel />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByText('QualityPins4U · 1'));
    await waitFor(() => expect(calls('seller=QualityPins4U')).toHaveLength(1));
    await fireEvent.press(screen.getByText('Kept · 1'));
    expect(await screen.findByText('Pin c')).toBeTruthy();
    expect(screen.getByText('Undo')).toBeTruthy();
  });

  it('confirm takes a photo out of the list and refreshes the counts', async () => {
    await render(<EbayReviewPanel />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getAllByText('Keep')[0]);
    await waitFor(() => expect(screen.queryByText('Pin a')).toBeNull());
    expect(calls('/review/photos/a/confirm')).toHaveLength(1);
    expect(calls('/review/summary').length).toBeGreaterThanOrEqual(2);
  });

  it('remove asks why, then sends the reason', async () => {
    await render(<EbayReviewPanel />);
    await screen.findByText('Pin b');
    await fireEvent.press(screen.getByLabelText('More actions for Pin b'));
    await fireEvent.press(screen.getByText('Remove'));
    expect(screen.getByText(/The pin goes back to its earlier photo/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Wrong pin'));
    await waitFor(() => expect(screen.queryByText('Pin b')).toBeNull());
    expect(bodyOf('/review/photos/b/remove')).toEqual({ reason: 'Wrong pin' });
  });

  it('keeps the card and shows the error when the server refuses', async () => {
    failNext = { suffix: '/review/photos/a/confirm', status: 503, body: { error: "Reviews can't be saved yet: run migration 115." } };
    await render(<EbayReviewPanel />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getAllByText('Keep')[0]);
    expect(await screen.findByText(/run migration 115/)).toBeTruthy();
    expect(screen.getByText('Pin a')).toBeTruthy();
  });

  it('publishes a waiting photo, asking before replacing a photo the pin already has', async () => {
    failNext = { suffix: '/items/w/publish', status: 409, body: { error: 'This pin already has a photo.', code: 'has_image' } };
    await render(<EbayReviewPanel />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByText('Waiting to go live · 1'));
    expect(await screen.findByText('Pin w')).toBeTruthy();
    expect(screen.getByText('Pin already has a photo')).toBeTruthy();
    await fireEvent.press(screen.getByText('Publish'));
    expect(await screen.findByText("Replace the pin's photo")).toBeTruthy();
    await fireEvent.press(screen.getByText("Replace the pin's photo"));
    await waitFor(() => expect(screen.queryByText('Pin w')).toBeNull());
    const publishes = calls('/items/w/publish').map(([, init]) => JSON.parse(String((init as { body: string }).body)));
    expect(publishes).toEqual([{ replaceExisting: false }, { replaceExisting: true }]);
  });

  it('rejects a waiting photo', async () => {
    await render(<EbayReviewPanel />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByText('Waiting to go live · 1'));
    await screen.findByText('Pin w');
    await fireEvent.press(screen.getByLabelText('More actions for Pin w'));
    await fireEvent.press(screen.getByText('Reject'));
    await waitFor(() => expect(calls('/items/w/skip')).toHaveLength(1));
  });

  it('reviews new pins: remove hides with a reason', async () => {
    await render(<EbayReviewPanel />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByText('New pins · 1'));
    expect(await screen.findByText('Witch Minnie')).toBeTruthy();
    expect(screen.getByText('Witch Minnie LE 2000')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('More actions for Witch Minnie'));
    await fireEvent.press(screen.getByText('Remove'));
    expect(screen.getByText(/hidden, not deleted/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Not a real release'));
    await waitFor(() => expect(screen.queryByText('Witch Minnie')).toBeNull());
    expect(bodyOf('/review/pins/n1/remove')).toEqual({ reason: 'Not a real release' });
  });

  it('links a safe listing and shows an unsafe or missing link as plain text', async () => {
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: string, init?: unknown) => (String(url).includes('/review/photos?state=to_review')
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ total: 4, nextOffset: null, photos: [
        photo('a'),
        photo('x', { listingTitle: 'Script link', listingUrl: 'javascript:alert(1)' }),
        photo('h', { listingTitle: 'Plain http', listingUrl: 'http://www.ebay.com/itm/1' }),
        photo('n', { listingTitle: 'No link', listingUrl: null }),
      ] }) })
      : base(url, init)));
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    await render(<EbayReviewPanel />);
    // Safe: a link that opens the listing.
    const link = await screen.findByLabelText('eBay listing: Listing a');
    await fireEvent.press(link);
    expect(open).toHaveBeenCalledWith('https://www.ebay.com/itm/a');
    // Unsafe or missing: the title still shows, but nothing opens it.
    for (const title of ['Script link', 'Plain http', 'No link']) {
      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.queryByLabelText(`eBay listing: ${title}`)).toBeNull();
    }
    open.mockClear();
    await fireEvent.press(screen.getByText('Script link'));
    expect(open).not.toHaveBeenCalled();
    open.mockRestore();
  });

  it('opens the pin page', async () => {
    await render(<EbayReviewPanel />);
    await fireEvent.press(await screen.findByText('Pin a'));
    expect(mockPush).toHaveBeenCalledWith('/pin/PHUK-a');
  });
});
