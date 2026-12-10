import React from 'react';
import { Linking, Platform } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { openListingUrl } from '../utils/openListingUrl';
import { openLink } from '../components/admin/bulkMatcher';
import { EbayReviewPanel } from '../components/admin/live/EbayReviewPanel';
import { SellerPullPanel } from '../components/admin/live/SellerPullPanel';

jest.setTimeout(20_000);

// Listing links open the same way everywhere (#1068): a new tab with noopener
// on web, the system on native. Unsafe links never open.
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), setParams: jest.fn() }),
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));

const EBAY_REVIEW = 'https://www.ebay.com/itm/1';
const EBAY_PULL = 'https://www.ebay.co.uk/itm/2';
const counts = { discovered: 0, stored: 1, duplicate: 0, queued: 1, rejected: 0, removed: 0 };

const g = globalThis as unknown as { window?: { open?: unknown; addEventListener?: unknown; removeEventListener?: unknown } };
let open: jest.Mock;
let openURL: jest.SpyInstance;
const hadWindow = 'window' in globalThis;
const realOpen = g.window?.open;

function onPlatform(os: 'web' | 'ios' | 'android') {
  jest.replaceProperty(Platform, 'OS', os);
}

beforeEach(() => {
  if (!g.window) g.window = {} as never;
  open = jest.fn();
  g.window!.open = open;
  // The eBay review's Undo bar listens for the page closing on web.
  if (!g.window!.addEventListener) { g.window!.addEventListener = jest.fn(); g.window!.removeEventListener = jest.fn(); }
  openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  openURL.mockClear(); // React Native's test setup already mocks it, so calls would carry over.
  globalThis.fetch = jest.fn((url: string) => {
    const u = String(url);
    const body = u.includes('/review/summary') ? { photos: { to_review: 1, confirmed: 0, removed: 0, waiting: 0, bySeller: {} }, pins: { to_review: 0, confirmed: 0, removed: 0 }, bulkAutomationPaused: false }
      : u.includes('/review/sellers') ? { sellers: [{ seller: 'SampleSellerC', to_review: 1, confirmed: 0, removed: 0, samples: [] }] }
      : u.includes('/review/photos') ? { total: 1, nextOffset: null, photos: [{ itemId: 'r1', batchId: 'B', seller: 'SampleSellerC', pinhuntId: 'PHUK-R1', pinTitle: 'Baloo Jungle Book', pinImageUrl: null, photoUrl: null, earlierImageUrl: null, pinSet: null, pinYear: null, live: true, hasEarlierPhoto: false, publishedAt: null, listingTitle: 'Baloo LE pin', listingUrl: EBAY_REVIEW, state: 'to_review', note: null, reviewedAt: null }] }
      : u.includes('/seller-photos/sellers') ? { sellers: [{ id: 's1', name: 'SampleSellerC', username: 'd', platform: 'ebay', status: 'active', counts, total: 2 }] }
      : u.includes('/seller-photos?') ? { total: 1, offset: 0, nextOffset: null, photos: [{ id: 'p1', status: 'queued', position: 0, width: 1, height: 1, error: null, createdAt: '2026-12-01T10:00:00Z', thumbUrl: null, listing: { title: 'Stitch pin', url: EBAY_PULL, check: null, source: 'ebay_active' }, matcher: { itemId: 'i1', batchId: 'B7', status: 'published', pinhuntId: 'PHUK-1', pinTitle: 'Stitch' } }] }
      : {};
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  jest.restoreAllMocks();
  if (!hadWindow) delete g.window;
  else g.window!.open = realOpen;
});

describe('openListingUrl', () => {
  it('opens a new tab with noopener on web', () => {
    onPlatform('web');
    openListingUrl(EBAY_REVIEW);
    expect(open).toHaveBeenCalledWith(EBAY_REVIEW, '_blank', 'noopener');
    expect(openURL).not.toHaveBeenCalled();
  });

  it.each(['ios', 'android'] as const)('hands the link to the system on %s', (os) => {
    onPlatform(os);
    openListingUrl(EBAY_PULL);
    expect(openURL).toHaveBeenCalledWith(EBAY_PULL);
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['web', 'ios'] as const)('never opens an unsafe link (%s)', (os) => {
    onPlatform(os);
    for (const bad of ['javascript:alert(1)', 'http://www.ebay.com/itm/1', 'https://evil.example/itm/1', 'https://user:pw@www.ebay.com/itm/1']) {
      openListingUrl(bad);
    }
    expect(open).not.toHaveBeenCalled();
    expect(openURL).not.toHaveBeenCalled();
  });

  it('is what the bulk matcher uses too', () => {
    expect(openLink).toBe(openListingUrl);
  });
});

/** eBay review: seller list → that seller's grid → the photo large, where its listing link is (#1062). */
async function openReviewPhoto() {
  await fireEvent.press(await screen.findByTestId('seller-row-SampleSellerC'));
  await fireEvent(await screen.findByTestId('seller-grid'), 'layout', { nativeEvent: { layout: { width: 358, height: 400 } } });
  await fireEvent.press(await screen.findByTestId('seller-tile-r1'));
}
const nothing = async () => {};

describe('Live photos listing links', () => {
  it.each([
    ['eBay review', () => <EbayReviewPanel />, openReviewPhoto, 'eBay listing: Baloo LE pin', EBAY_REVIEW],
    ['seller pull', () => <SellerPullPanel />, nothing, 'Open the eBay listing', EBAY_PULL],
  ])('%s opens the listing in a new tab on web', async (_name, panel, reach, label, url) => {
    onPlatform('web');
    await render(panel());
    await reach();
    fireEvent.press(await screen.findByLabelText(label));
    expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener');
    expect(openURL).not.toHaveBeenCalled();
  });

  it.each([
    ['eBay review', () => <EbayReviewPanel />, openReviewPhoto, 'eBay listing: Baloo LE pin', EBAY_REVIEW],
    ['seller pull', () => <SellerPullPanel />, nothing, 'Open the eBay listing', EBAY_PULL],
  ])('%s opens the listing with the system on native', async (_name, panel, reach, label, url) => {
    onPlatform('ios');
    await render(panel());
    await reach();
    fireEvent.press(await screen.findByLabelText(label));
    expect(openURL).toHaveBeenCalledWith(url);
    expect(open).not.toHaveBeenCalled();
  });
});
