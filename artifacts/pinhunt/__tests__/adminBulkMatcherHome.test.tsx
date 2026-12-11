import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import BulkImagesHomeScreen from '../app/admin/bulk-images/index';
import LivePhotosScreen from '../app/admin/bulk-images/live';
import PublishedTodayRedirect from '../app/admin/bulk-images/published-today';
import ReviewRedirect from '../app/admin/bulk-images/review';
import PublishedRedirect from '../app/admin/bulk-images/published';
import SellerPhotosRedirect from '../app/admin/bulk-images/seller-photos';
import { batchProgress, liveParams, needsYou } from '../utils/bulkMatcherHome';

jest.setTimeout(20_000);

// Bulk Image Matcher home (Needs you, New batch, Your batches, Live photos)
// and the Live photos screen that replaced four screens (#1056).
const mockPush = jest.fn();
const mockSetParams = jest.fn();
const mockRedirect = jest.fn();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn(), setParams: mockSetParams }),
  useFocusEffect: () => {},
  useLocalSearchParams: () => mockParams,
  Redirect: ({ href }: { href: unknown }) => { mockRedirect(href); return null; },
  Stack: { Screen: () => null },
}));
let mockSession: { access_token: string } | null = { access_token: 'token' };
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: mockSession }) }));
jest.mock('@/utils/bulkImageUpload', () => ({ filesToUploads: () => [], pickPhotos: async () => [], uploadAll: async () => {} }));

const counts = (o: Record<string, number>) => ({
  uploaded: 0, matching: 0, suggested: 0, flagged: 0, unmatched: 0, skipped: 0,
  confirmed: 0, cleaning: 0, cleaned: 0, published: 0, failed: 0, ...o,
});
const summaryOf = (c: Record<string, number>) => {
  const k = counts(c);
  return {
    total: Object.values(k).reduce((a, b) => a + b, 0),
    counts: k,
    awaitingMatching: k.uploaded + k.matching,
    awaitingReview: k.suggested + k.unmatched + k.flagged,
    awaitingPublish: k.cleaned,
    published: k.published,
    problems: k.failed + k.skipped + k.unmatched,
  };
};
const batch = (id: string, title: string, c: Record<string, number>, extra: Record<string, unknown> = {}) => ({
  id, title, supplier_name: 'Supplier', permission_public_display: true, created_at: '2026-12-06T09:00:00Z', summary: summaryOf(c), ...extra,
});

const BUSY = batch('B1', 'December wave', { published: 486, cleaned: 31, suggested: 200, unmatched: 14, failed: 12, matching: 50, confirmed: 7 });
const SMALL = batch('B2', 'Paris', { published: 60, suggested: 3, skipped: 1 });
const DONE = batch('B3', 'Own photos', { published: 64, skipped: 2 });

const fetchMock = jest.fn();
let batches: unknown[] = [];
let publishedTotal: number | undefined = 1474;
beforeEach(() => {
  mockPush.mockReset();
  mockSetParams.mockReset();
  mockRedirect.mockReset();
  mockParams = {};
  fetchMock.mockReset();
  batches = [BUSY, SMALL, DONE];
  publishedTotal = 1474;
  fetchMock.mockImplementation((url: string) => {
    const u = String(url);
    const body = u.endsWith('/batches') ? { batches }
      : u.includes('/published-today') ? { date: '2026-12-09', since: '', truncated: false, total: 6, counts: { matcher: 6, board_scan: 0, admin: 0, contributor: 0, other: 0 }, photos: [] }
      : u.includes('/review/summary') ? { photos: { to_review: 40, confirmed: 0, removed: 0, waiting: 3, bySeller: {} }, pins: { to_review: 2, confirmed: 0, removed: 0 }, bulkAutomationPaused: false }
      : u.includes('/review/sellers') ? { sellers: [{ seller: 'SampleSellerC', to_review: 40, confirmed: 0, removed: 0, samples: [] }] }
      : u.includes('/review/photos') ? { total: 1, nextOffset: null, photos: [{ itemId: 'r1', batchId: 'B', seller: 'SampleSellerC', pinhuntId: 'PHUK-R1', pinTitle: 'Baloo Jungle Book', pinImageUrl: null, live: true, hasEarlierPhoto: false, publishedAt: '2026-12-07T10:00:00Z', listingTitle: null, listingUrl: null, state: 'to_review', note: null, reviewedAt: null }] }
      : u.includes('/published?filter=flagged') ? { nextOffset: null, photos: [{ id: 'f1', batchId: 'B', status: 'published', state: 'live', error: null, problems: ['too_small'], pinhuntId: 'PHUK-F1', pinTitle: 'Tiana Bayou', supplier: 'SampleSellerA', imageUrl: 'https://cdn/f1.jpg', originalUrl: 'https://signed/f1.jpg', cleanedUrl: null, pixian_calls: 1, hasEarlierPhoto: false, publishedAt: '2026-12-07T10:00:00Z' }] }
      : u.includes('/published?filter=all') ? { nextOffset: null, ...(publishedTotal === undefined ? {} : { total: publishedTotal }), photos: [{ id: 'a1', batchId: 'B', status: 'published', state: 'live', error: null, problems: [], pinhuntId: 'PHUK-A1', pinTitle: 'Figment Painter', supplier: null, imageUrl: 'https://cdn/a1.jpg', originalUrl: null, cleanedUrl: null, pixian_calls: 1, hasEarlierPhoto: false, publishedAt: '2026-12-07T10:00:00Z' }] }
      : u.includes('/seller-photos/sellers') ? { sellers: [{ id: 's1', name: 'SampleSellerC', username: 'd', platform: 'ebay', status: 'active', counts: { discovered: 0, stored: 5, duplicate: 0, queued: 0, rejected: 0, removed: 0 }, total: 35500 }] }
      : u.includes('/seller-photos?') ? { total: 0, offset: 0, nextOffset: null, photos: [] }
      : {};
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

describe('batch numbers', () => {
  it('splits a batch into done / working / needs you / problems', () => {
    const p = batchProgress(BUSY.summary);
    expect(p).toMatchObject({ total: 800, toCheck: 214, problems: 12, needsYou: 226, matching: 50, readyToPublish: 31, done: 486 });
    expect(p.done + p.working + p.toCheck + p.problems).toBe(p.total);
    // Skipped photos were a decision: done, not a problem.
    expect(batchProgress(DONE.summary)).toMatchObject({ needsYou: 0, done: 66, working: 0, problems: 0 });
  });

  it('adds up what needs you across batches and picks the batch with the most', () => {
    expect(needsYou([BUSY, SMALL, DONE])).toEqual({
      photos: 229, toCheck: 217, problems: 12, batches: 2, stillMatching: 50, firstBatchId: 'B1',
    });
    expect(needsYou([DONE]).photos).toBe(0);
  });

  it('reads the Live photos view and filter from the address', () => {
    expect(liveParams({})).toEqual({ view: 'pins', filter: 'today' });
    expect(liveParams({ filter: 'fix' })).toEqual({ view: 'pins', filter: 'fix' });
    expect(liveParams({ view: 'seller' })).toEqual({ view: 'seller', filter: 'today' });
    expect(liveParams({ filter: 'nonsense' })).toEqual({ view: 'pins', filter: 'today' });
  });
});

describe('Bulk Image Matcher home', () => {
  it('shows Needs you, New batch, Your batches and Live photos, in that order, and no other link cards', async () => {
    await render(<BulkImagesHomeScreen />);
    await screen.findByTestId('needs-you');
    const order = ['NEEDS YOU', 'New batch', 'Your batches', 'December wave', 'Live photos'];
    const texts: string[] = [];
    const walk = (node: unknown): void => {
      if (typeof node === 'string') { texts.push(node); return; }
      if (Array.isArray(node)) { node.forEach(walk); return; }
      const kids = (node as { children?: unknown[] } | null)?.children;
      if (kids) kids.forEach(walk);
    };
    walk(screen.toJSON());
    const firsts = order.map((t) => texts.indexOf(t));
    expect(firsts.every((i) => i >= 0)).toBe(true);
    expect([...firsts].sort((a, b) => a - b)).toEqual(firsts);
    for (const old of ['Review eBay additions', 'Published today', 'Seller photos', 'Published photos']) {
      expect(screen.queryByText(old)).toBeNull();
    }
  });

  it('counts what needs you and starts checking at the batch with the most', async () => {
    await render(<BulkImagesHomeScreen />);
    const card = await screen.findByTestId('needs-you');
    expect(within(card).getByText('229 photos')).toBeTruthy();
    expect(within(card).getByText('217 matches to check · 12 problems · across 2 batches')).toBeTruthy();
    expect(within(card).getByText('50 more still matching. You can start now.')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('start-checking'));
    expect(mockPush).toHaveBeenCalledWith('/admin/bulk-images/B1');
  });

  it('gives each batch its own count, progress line and one legend', async () => {
    await render(<BulkImagesHomeScreen />);
    const busy = await screen.findByTestId('batch-B1');
    expect(within(busy).getByText('226 need you')).toBeTruthy();
    expect(within(busy).getByText('800 photos · 486 done · 31 ready to publish · 6 Dec')).toBeTruthy();
    expect(busy.props.accessibilityLabel).toBe('December wave. 226 need you. Progress: 486 done, 88 working, 214 need you, 12 problems. 800 photos · 486 done · 31 ready to publish · 6 Dec');
    expect(within(screen.getByTestId('batch-B3')).getByText('All done')).toBeTruthy();
    expect(screen.getAllByTestId('batch-legend')).toHaveLength(1);
    await fireEvent.press(busy);
    expect(mockPush).toHaveBeenCalledWith('/admin/bulk-images/B1');
  });

  it('hides Needs you when nothing needs you, and the matching strip when nothing is matching', async () => {
    batches = [DONE];
    await render(<BulkImagesHomeScreen />);
    await screen.findByTestId('batch-B3');
    expect(screen.queryByTestId('needs-you')).toBeNull();

    batches = [SMALL];
    await render(<BulkImagesHomeScreen />);
    expect(await screen.findByTestId('needs-you')).toBeTruthy();
    expect(screen.queryByTestId('still-matching')).toBeNull();
    expect(screen.getByText('3 matches to check · across 1 batch')).toBeTruthy();
  });

  it('opens the new-batch form from + New batch', async () => {
    await render(<BulkImagesHomeScreen />);
    await screen.findByTestId('batch-B1');
    expect(screen.queryByTestId('new-batch-form')).toBeNull();
    await fireEvent.press(screen.getByTestId('new-batch'));
    expect(screen.getByTestId('new-batch-form')).toBeTruthy();
    expect(screen.getByText('Create batch')).toBeTruthy();
    await fireEvent.press(screen.getByText('Cancel'));
    expect(screen.queryByTestId('new-batch-form')).toBeNull();
  });

  it('shows Today and To check on the Live photos card, and opens each list', async () => {
    await render(<BulkImagesHomeScreen />);
    expect(await screen.findByLabelText('Today: 6')).toBeTruthy();
    expect(await screen.findByLabelText('To check: 42')).toBeTruthy();
    expect(await screen.findByLabelText('Published: 1,474')).toBeTruthy(); // total from GET /published
    // One count-only request, no page of photos (#1066).
    const publishedCalls = fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/published?'));
    expect(publishedCalls).toEqual([expect.stringContaining('/published?filter=all&countOnly=1')]);
    await fireEvent.press(screen.getByTestId('live-tile-ebay'));
    expect(mockPush).toHaveBeenLastCalledWith('/admin/bulk-images/live?filter=ebay');
    await fireEvent.press(screen.getByLabelText('Live photos'));
    expect(mockPush).toHaveBeenLastCalledWith('/admin/bulk-images/live');
  });
});

describe('Published total on an older server (no total)', () => {
  it('shows the arrow on the home tile and plain All on the chip', async () => {
    publishedTotal = undefined;
    await render(<BulkImagesHomeScreen />);
    await screen.findByLabelText('Today: 6');
    expect(screen.getByLabelText('Published')).toBeTruthy();
    await render(<LivePhotosScreen />);
    expect(within(await screen.findByTestId('live-filters')).getByText('All')).toBeTruthy();
  });
});

describe('Live photos', () => {
  it('opens On pin pages · Today with the seller pull count, and explains the filter', async () => {
    await render(<LivePhotosScreen />);
    expect(await screen.findByText('Seller pull (35,500)')).toBeTruthy();
    expect(screen.getByText('On pin pages')).toBeTruthy();
    const filters = screen.getByTestId('live-filters');
    for (const label of ['Today', 'eBay, to check', 'Needs fixing']) expect(within(filters).getByText(label)).toBeTruthy();
    expect(await within(filters).findByText('All 1,474')).toBeTruthy();
    expect(await screen.findByTestId('published-today-counts')).toBeTruthy();
    expect(screen.getByTestId('live-hint').props.children).toMatch(/went live today/);
  });

  it('asks for the All count once, count-only, and loads a page of photos only for the All list itself (#1066)', async () => {
    const publishedCalls = () => fetchMock.mock.calls.map(([u]) => String(u)).filter((u) => u.includes('/published?'));
    // Opens on Today: one count-only request, no page of photos.
    await render(<LivePhotosScreen />);
    expect(await within(screen.getByTestId('live-filters')).findByText('All 1,474')).toBeTruthy();
    expect(publishedCalls()).toEqual([expect.stringContaining('/published?filter=all&countOnly=1')]);

    // Opens on All: the same one count request, plus the list's own first page.
    fetchMock.mockClear();
    mockParams = { filter: 'all' };
    await render(<LivePhotosScreen />);
    expect(await screen.findByText('Figment Painter')).toBeTruthy();
    await waitFor(() => expect(publishedCalls()).toHaveLength(2));
    expect(publishedCalls().filter((u) => u.includes('countOnly=1'))).toHaveLength(1);
    expect(publishedCalls().filter((u) => u.includes('offset=0'))).toHaveLength(1);
  });

  it('shows each old screen\'s content under its filter', async () => {
    await render(<LivePhotosScreen />);
    await screen.findByTestId('published-today-counts');

    await fireEvent.press(screen.getByTestId('live-filter-ebay'));
    // eBay, to check opens on the seller list (#1062).
    expect(await screen.findByText('SampleSellerC')).toBeTruthy();
    expect(screen.getByText('40 to check · 0 kept · 0 removed')).toBeTruthy();
    expect(screen.getByText('Photos · 40')).toBeTruthy();
    expect(mockSetParams).toHaveBeenLastCalledWith({ view: undefined, filter: 'ebay' });

    await fireEvent.press(screen.getByTestId('live-filter-fix'));
    expect(await screen.findByText('Tiana Bayou')).toBeTruthy();
    expect(screen.getByText('Too small, looks soft')).toBeTruthy();
    expect(screen.getByText('Fix crop')).toBeTruthy();

    await fireEvent.press(screen.getByTestId('live-filter-all'));
    expect(await screen.findByText('Figment Painter')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Tiana Bayou')).toBeNull());

    await fireEvent.press(screen.getByText('Seller pull (35,500)'));
    expect(await screen.findByText('SampleSellerC 35,500')).toBeTruthy();
    expect(screen.queryByTestId('live-filters')).toBeNull();
    expect(mockSetParams).toHaveBeenLastCalledWith({ view: 'seller', filter: 'all' });
  });

  it('asks for no counts while signed out', async () => {
    mockSession = null;
    try {
      await render(<LivePhotosScreen />);
      expect(screen.getByText('Seller pull')).toBeTruthy();
      const asked = fetchMock.mock.calls.map(([u]) => String(u));
      expect(asked.some((u) => u.includes('/seller-photos/sellers'))).toBe(false);
      expect(asked.some((u) => u.includes('/published?filter=all'))).toBe(false);
      expect(within(screen.getByTestId('live-filters')).getByText('All')).toBeTruthy();
    } finally {
      mockSession = { access_token: 'token' };
    }
  });

  it('opens on the filter in the address', async () => {
    mockParams = { filter: 'fix' };
    await render(<LivePhotosScreen />);
    expect(await screen.findByText('Tiana Bayou')).toBeTruthy();
    mockParams = { view: 'seller' };
    await render(<LivePhotosScreen />);
    expect(await screen.findByText('SampleSellerC 35,500')).toBeTruthy();
  });
});

describe('old routes', () => {
  it('redirect to Live photos on the matching filter', async () => {
    await render(<PublishedTodayRedirect />);
    await render(<ReviewRedirect />);
    await render(<PublishedRedirect />);
    await render(<SellerPhotosRedirect />);
    expect(mockRedirect.mock.calls.map(([h]) => h)).toEqual([
      '/admin/bulk-images/live?filter=today',
      '/admin/bulk-images/live?filter=ebay',
      '/admin/bulk-images/live?filter=fix',
      '/admin/bulk-images/live?view=seller',
    ]);
  });
});
