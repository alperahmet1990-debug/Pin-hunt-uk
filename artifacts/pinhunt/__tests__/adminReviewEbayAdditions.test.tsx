import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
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
  itemId: id, batchId: 'B', seller: 'SampleSellerA', pinhuntId: `PHUK-${id}`, pinTitle: `Pin ${id}`,
  pinImageUrl: `https://cdn/${id}.jpg`, live: true, hasEarlierPhoto: false, publishedAt: '2026-12-07T10:00:00Z',
  listingTitle: `Listing ${id}`, listingUrl: `https://www.ebay.com/itm/${id}`, state: 'to_review', note: null, reviewedAt: null, ...extra,
});
const SUMMARY = {
  photos: { to_review: 2, confirmed: 1, removed: 0, waiting: 1, bySeller: { SampleSellerA: 1, SampleSellerB: 1 } },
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
      : u.includes('/review/sellers') ? { sellers: [{ seller: 'SampleSellerA', to_review: 1, confirmed: 1, removed: 0, waiting: 1, samples: [] }, { seller: 'SampleSellerB', to_review: 1, confirmed: 0, removed: 0, samples: [] }] }
      : u.includes('/review/photos?state=to_review') ? { total: 2, nextOffset: null, photos: [photo('a'), photo('b', { seller: 'SampleSellerB', hasEarlierPhoto: true })] }
      : u.includes('/review/photos?state=confirmed') ? { total: 1, nextOffset: null, photos: [photo('c', { state: 'confirmed', note: null, reviewedAt: '2026-12-09T10:00:00Z' })] }
      : u.includes('/review/waiting') ? { total: 1, photos: [{ itemId: 'w', batchId: 'B', seller: 'SampleSellerA', status: 'cleaned', pinhuntId: 'PHUK-W', pinTitle: 'Pin w', pinHasPhoto: true, listingTitle: null, listingUrl: null, confirmedAt: null, originalUrl: 'https://signed/w.jpg', cleanedUrl: 'https://signed/w-clean.jpg' }] }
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
  // Photos by seller (#1062) are covered in adminSellerPhotoReview.test.tsx.
  it('shows the counts and the pause, and opens Photos on the seller list', async () => {
    await render(<EbayReviewPanel />);
    expect(await screen.findByText('SampleSellerA')).toBeTruthy();
    expect(screen.getByText('Photos · 2')).toBeTruthy();
    expect(screen.getByText('Waiting to go live · 1')).toBeTruthy();
    expect(screen.getByText('New pins · 1')).toBeTruthy();
    expect(screen.getByTestId('review-paused')).toBeTruthy();
  });

  it("a seller's page also lists that seller's photos waiting to go live", async () => {
    await render(<EbayReviewPanel />);
    expect(await screen.findByText('1 to check · 1 kept · 0 removed · 1 waiting to go live')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('seller-row-SampleSellerA'));
    await fireEvent.press(await screen.findByText('Waiting · 1'));
    expect(await screen.findByText('Pin w')).toBeTruthy();
    expect(calls('/review/waiting?seller=SampleSellerA')).toHaveLength(1);
    // Publishing refreshes the seller rows and the counts once each.
    const sellers = calls('/review/sellers').length;
    const summary = calls('/review/summary').length;
    await fireEvent.press(screen.getByText('Publish'));
    await waitFor(() => expect(calls('/items/w/publish')).toHaveLength(1));
    await waitFor(() => expect(calls('/review/sellers')).toHaveLength(sellers + 1));
    expect(calls('/review/summary')).toHaveLength(summary + 1);
  });

  it('a seller whose photos are all waiting to go live opens on Waiting', async () => {
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: string) => (String(url).includes('/review/sellers')
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ sellers: [{ seller: 'SampleSellerA', to_review: 0, confirmed: 0, removed: 0, waiting: 1, samples: [] }] }) })
      : base(url)));
    await render(<EbayReviewPanel />);
    await fireEvent.press(await screen.findByTestId('seller-row-SampleSellerA'));
    expect(await screen.findByText('Pin w')).toBeTruthy();
    expect(screen.getByTestId('seller-state-waiting').props.accessibilityState).toMatchObject({ selected: true });
  });

  it("photos with no seller: their page asks for the waiting list with noSeller=1, not every seller's", async () => {
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url: string) => (String(url).includes('/review/sellers')
      ? Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({ sellers: [{ seller: null, to_review: 0, confirmed: 0, removed: 0, waiting: 1, samples: [] }] }) })
      : base(url)));
    await render(<EbayReviewPanel />);
    await fireEvent.press(await screen.findByTestId('seller-row-none'));
    expect(await screen.findByText('Pin w')).toBeTruthy();
    expect(calls('/review/waiting?noSeller=1')).toHaveLength(1);
  });

  it('publishes a waiting photo, asking before replacing a photo the pin already has', async () => {
    failNext = { suffix: '/items/w/publish', status: 409, body: { error: 'This pin already has a photo.', code: 'has_image' } };
    await render(<EbayReviewPanel />);
    await screen.findByText('SampleSellerA');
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

  it('a waiting photo shows the Pin & Pop picture beside it and how it was matched', async () => {
    fetchMock.mockImplementation((url: string) => {
      const u = String(url);
      const body = u.includes('/review/summary') ? SUMMARY
        : u.includes('/review/waiting') ? { total: 1, photos: [{ itemId: 'w', batchId: 'B', seller: 'SampleSellerA', status: 'cleaned', pinhuntId: 'PHUK-W', pinTitle: 'Pin w', pinHasPhoto: false, listingTitle: null, listingUrl: null, confirmedAt: null, originalUrl: 'https://signed/w.jpg', cleanedUrl: 'https://signed/w-clean.jpg',
          pinAndPop: { imageUrl: 'https://pinandpop.test/w.jpg' }, match: { confidence: 88, band: 'likely', verified: false, method: 'suggested_top', confirmedAt: null } }] }
        : { sellers: [], total: 0, nextOffset: null, photos: [], pins: [] };
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    });
    await render(<EbayReviewPanel />);
    await fireEvent.press(await screen.findByText('Waiting to go live · 1'));
    expect(await screen.findByLabelText('Pin & Pop picture of this pin')).toBeTruthy();
    expect(screen.getByText('Pin & Pop')).toBeTruthy();
    expect(screen.getByText("Matched 88% · likely · the matcher’s first pick")).toBeTruthy();
  });

  it('its own page (chips): a chip per seller with the first seller open', async () => {
    await render(<EbayReviewPanel sellerLayout="chips" />);
    expect(await screen.findByTestId('seller-chip-SampleSellerA')).toBeTruthy();
    expect(await screen.findByTestId('seller-grid')).toBeTruthy();
  });

  it('rejects a waiting photo', async () => {
    await render(<EbayReviewPanel />);
    await screen.findByText('SampleSellerA');
    await fireEvent.press(screen.getByText('Waiting to go live · 1'));
    await screen.findByText('Pin w');
    await fireEvent.press(screen.getByLabelText('More actions for Pin w'));
    await fireEvent.press(screen.getByText('Reject'));
    await waitFor(() => expect(calls('/items/w/skip')).toHaveLength(1));
  });

  it('reviews new pins: remove hides with a reason', async () => {
    await render(<EbayReviewPanel />);
    await screen.findByText('SampleSellerA');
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

});
