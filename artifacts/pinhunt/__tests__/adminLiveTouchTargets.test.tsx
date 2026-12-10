import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { LiveRow, MIN_TOUCH, linkHitSlop } from '../components/admin/live/shared';
import { EbayReviewPanel } from '../components/admin/live/EbayReviewPanel';
import { SellerPullPanel } from '../components/admin/live/SellerPullPanel';

jest.setTimeout(20_000);

// Live photos (#1056): text links keep their look but reach a 44 pt target with hitSlop.
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), setParams: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));

type Slop = { top: number; bottom: number; left: number; right: number };
/** Height of a one-line link of this line height, with its hitSlop. */
const reach = (lineHeight: number, s: Slop) => lineHeight + s.top + s.bottom;

const counts = { discovered: 0, stored: 1, duplicate: 0, queued: 1, rejected: 0, removed: 0 };
beforeEach(() => {
  globalThis.fetch = jest.fn((url: string) => {
    const u = String(url);
    const body = u.includes('/review/summary') ? { photos: { to_review: 1, confirmed: 0, removed: 0, waiting: 0, bySeller: {} }, pins: { to_review: 0, confirmed: 0, removed: 0 }, bulkAutomationPaused: false }
      : u.includes('/review/sellers') ? { sellers: [{ seller: 'SampleSellerC', to_review: 1, confirmed: 0, removed: 0, samples: [] }] }
      : u.includes('/review/photos') ? { total: 1, nextOffset: null, photos: [{ itemId: 'r1', batchId: 'B', seller: 'SampleSellerC', pinhuntId: 'PHUK-R1', pinTitle: 'Baloo Jungle Book', pinImageUrl: null, live: true, hasEarlierPhoto: false, publishedAt: null, listingTitle: 'Baloo LE pin', listingUrl: 'https://www.ebay.com/itm/1', state: 'to_review', note: null, reviewedAt: null, photoUrl: null, earlierImageUrl: null, pinSet: null, pinYear: null }] }
      : u.includes('/seller-photos/sellers') ? { sellers: [{ id: 's1', name: 'SampleSellerC', username: 'd', platform: 'ebay', status: 'active', counts, total: 2 }] }
      : u.includes('/seller-photos?') ? { total: 1, offset: 0, nextOffset: null, photos: [{ id: 'p1', status: 'queued', position: 0, width: 1, height: 1, error: null, createdAt: '2026-12-01T10:00:00Z', thumbUrl: null, listing: { title: 'Stitch pin', url: 'https://www.ebay.co.uk/itm/2', check: null, source: 'ebay_active' }, matcher: { itemId: 'i1', batchId: 'B7', status: 'published', pinhuntId: 'PHUK-1', pinTitle: 'Stitch' } }] }
      : {};
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  }) as unknown as typeof fetch;
});

describe('Live photos touch targets', () => {
  it('linkHitSlop reaches 44 pt for every line height used', () => {
    for (const line of [15, 17, 19]) expect(reach(line, linkHitSlop(line))).toBeGreaterThanOrEqual(MIN_TOUCH);
  });

  it('the row\'s pin title link', async () => {
    await render(<LiveRow thumbs={[]} title="Tiana Bayou" meta="Bulk matcher" onOpen={() => {}} />);
    expect(reach(19, screen.getByLabelText('Open pin: Tiana Bayou').props.hitSlop)).toBeGreaterThanOrEqual(44);
  });

  it('the eBay listing link', async () => {
    await render(<EbayReviewPanel />);
    // Seller list → seller's grid → the photo large, where the listing link is (#1062).
    await fireEvent.press(await screen.findByTestId('seller-row-SampleSellerC'));
    const grid = await screen.findByTestId('seller-grid');
    await fireEvent(grid, 'layout', { nativeEvent: { layout: { width: 358, height: 400 } } });
    await fireEvent.press(await screen.findByTestId('seller-tile-r1'));
    const link = await screen.findByLabelText('eBay listing: Baloo LE pin');
    expect(reach(18, link.props.hitSlop)).toBeGreaterThanOrEqual(44);
    expect(reach(24, screen.getByLabelText('Open pin: Baloo Jungle Book').props.hitSlop)).toBeGreaterThanOrEqual(44);
  });

  it('the seller pull Open batch and Listing links', async () => {
    await render(<SellerPullPanel />);
    const batch = await screen.findByLabelText('Open batch');
    expect(reach(15, batch.props.hitSlop)).toBeGreaterThanOrEqual(44);
    expect(reach(15, screen.getByLabelText('Open the eBay listing').props.hitSlop)).toBeGreaterThanOrEqual(44);
  });
});
