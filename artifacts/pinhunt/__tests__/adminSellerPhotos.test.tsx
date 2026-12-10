import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SellerPullPanel, photosPath } from '../components/admin/live/SellerPullPanel';

jest.setTimeout(20_000);

// Admin → Bulk Image Matcher → Live photos → Seller pull (was Seller photos): every photo the seller pipeline
// pulled, and where each one got to. Read only.
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));

const counts = (o: Record<string, number>) => ({ discovered: 0, stored: 0, duplicate: 0, queued: 0, rejected: 0, removed: 0, ...o });
const sellers = [
  { id: 'small', name: 'Dream499', username: 'dream499pins', platform: 'ebay', status: 'active', counts: counts({ stored: 2 }), total: 2 },
  { id: 'big', name: 'DisneyPinLocators23', username: 'disneypinlocators23', platform: 'ebay', status: 'active', counts: counts({ stored: 5, queued: 3, rejected: 1 }), total: 9 },
];
const photo = (id: string, extra: Record<string, unknown> = {}) => ({
  id, status: 'stored', position: 0, width: 1600, height: 1200, error: null, createdAt: '2026-12-01T10:00:00Z',
  thumbUrl: `https://signed/${id}.jpg`,
  listing: { title: `Listing ${id}`, url: `https://www.ebay.co.uk/itm/${id}`, check: 'missing_image', source: 'ebay_active' },
  matcher: null, ...extra,
});
const page = {
  total: 3, offset: 0, nextOffset: null,
  photos: [
    photo('p1'),
    photo('p2', { status: 'queued', matcher: { itemId: 'i2', batchId: 'B7', status: 'published', pinhuntId: 'PHUK-2', pinTitle: 'Witch Minnie' } }),
    photo('p3', { status: 'rejected', position: 2, error: 'Multi-variation listing', listing: { title: 'Mystery set', url: null, check: 'ambiguous', source: 'ebay_active' } }),
  ],
};

const fetchMock = jest.fn();
beforeEach(() => {
  mockPush.mockReset();
  fetchMock.mockReset();
  fetchMock.mockImplementation((url: string) => Promise.resolve({
    ok: true, status: 200,
    json: () => Promise.resolve(url.includes('/seller-photos/sellers') ? { sellers } : page),
  }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});
const photoCalls = () => fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/seller-photos?'));

describe('Seller photos', () => {
  it('opens on the seller with the most photos and shows where each photo got to', async () => {
    await render(<SellerPullPanel />);
    expect(await screen.findByText('Matcher: Published')).toBeTruthy();
    expect(photoCalls()[0]).toContain('seller=big');
    expect(screen.getByText('DisneyPinLocators23 9')).toBeTruthy();
    expect(screen.getByText('In matcher 3')).toBeTruthy();
    expect(screen.queryByText(/^Gone/)).toBeNull(); // statuses with no photos are hidden
    expect(screen.getByText('Witch Minnie')).toBeTruthy();
    expect(screen.getByText('Downloaded')).toBeTruthy();
    expect(screen.getByText('Rejected')).toBeTruthy();
    expect(screen.getByText('Multi-variation listing')).toBeTruthy();
    expect(screen.getByText('photo 3')).toBeTruthy();
    expect(screen.getAllByText('Pin needs a photo').length).toBeGreaterThan(0);
  });

  it('opens a queued photo\'s matcher batch', async () => {
    await render(<SellerPullPanel />);
    await fireEvent.press(await screen.findByText('Open batch'));
    expect(mockPush).toHaveBeenCalledWith('/admin/bulk-images/B7');
  });

  it('filters by status, listing check, main photo and title search', async () => {
    await render(<SellerPullPanel />);
    await screen.findByText('Matcher: Published');
    await fireEvent.press(screen.getByText('Rejected 1'));
    await waitFor(() => expect(photoCalls().at(-1)).toContain('status=rejected'));
    await fireEvent.press(screen.getByText('Possible new pin'));
    await waitFor(() => expect(photoCalls().at(-1)).toContain('check=possible_new_pin'));
    await fireEvent.press(screen.getByText('Main photo only'));
    await waitFor(() => expect(photoCalls().at(-1)).toContain('main=1'));
    await fireEvent.changeText(screen.getByLabelText('Search listing titles'), 'stitch');
    await fireEvent.press(screen.getByText('Search'));
    await waitFor(() => expect(photoCalls().at(-1)).toContain('q=stitch'));
    await fireEvent.press(screen.getByText('Dream499 2'));
    await waitFor(() => expect(photoCalls().at(-1)).toContain('seller=small'));
  });
});

describe('photosPath', () => {
  it('sends only the filters that are set', () => {
    expect(photosPath('s1', { status: null, check: null, mainOnly: false, q: ' ' })).toBe('/admin/bulk-images/seller-photos?seller=s1');
    expect(photosPath('s1', { status: 'queued', check: 'has_image', mainOnly: true, q: 'mickey ears' }, 60))
      .toBe('/admin/bulk-images/seller-photos?seller=s1&status=queued&check=has_image&main=1&q=mickey+ears&offset=60');
  });
});
