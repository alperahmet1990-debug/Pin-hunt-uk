import React from 'react';
import { Image } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { PublishedPhotosPanel } from '../components/admin/live/PublishedPhotosPanel';

jest.setTimeout(20_000);

// Admin → Bulk Image Matcher → Live photos → Needs fixing / All (was Published
// photos): fix seller photos already on pin pages (take down, crop & clean
// again, publish the new clean). Take down and Publish new photo sit behind More.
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
  id, batchId: 'B', status: 'published', state: 'live', error: null, problems: ['uncropped'],
  pinhuntId: `PHUK-${id}`, pinTitle: `Pin ${id}`, supplier: 'DisneyPinLocators23',
  imageUrl: `https://cdn/${id}.jpg`, originalUrl: `https://signed/${id}.jpg`, cleanedUrl: null,
  pixian_calls: 1, hasEarlierPhoto: false, publishedAt: '2026-12-07T10:00:00Z', ...extra,
});

const fetchMock = jest.fn();
let listBody: unknown;
beforeEach(() => {
  mockPush.mockReset();
  fetchMock.mockReset();
  listBody = {
    nextOffset: null,
    photos: [
      photo('a'),
      photo('b', { problems: [], state: 'ready', status: 'cleaned', cleanedUrl: 'https://signed/b-new.jpg', hasEarlierPhoto: true }),
    ],
  };
  fetchMock.mockImplementation((url: string, init?: { method?: string }) => {
    const body = url.includes('/published?') ? listBody
      : url.endsWith('/take-down') ? { status: 'skipped', restoredImageUrl: null }
      : url.endsWith('/publish') ? { status: 'published', publicUrl: 'https://cdn/b-new.jpg' }
      : {};
    void init;
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const calls = (suffix: string) => fetchMock.mock.calls.filter(([u]) => String(u).includes(suffix));

describe('Published photos', () => {
  it('lists flagged photos with their problem and one primary action', async () => {
    await render(<PublishedPhotosPanel filter="flagged" />);
    expect(await screen.findByText('Pin a')).toBeTruthy();
    expect(screen.getByText('Card or stand in frame')).toBeTruthy();
    expect(calls('/published?filter=flagged&offset=0')).toHaveLength(1);
    expect(screen.getByText('Fix crop')).toBeTruthy(); // flagged: Fix crop
    expect(screen.getByText('Open')).toBeTruthy(); // not flagged: Open
    expect(screen.queryByText('Take down')).toBeNull(); // one tap in
  });

  it('loads the All list', async () => {
    await render(<PublishedPhotosPanel filter="all" />);
    await waitFor(() => expect(calls('/published?filter=all&offset=0')).toHaveLength(1));
  });

  it('takes a photo down with a reason', async () => {
    await render(<PublishedPhotosPanel filter="flagged" />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByLabelText('More actions for Pin a'));
    await fireEvent.press(screen.getByText('Take down'));
    expect(screen.getByText(/The pin will have no photo until someone adds one/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Backing card or stand'));
    expect(await screen.findByText('Taken down. The pin has no photo now.')).toBeTruthy();
    const [url, init] = calls('/items/a/take-down')[0];
    expect(String(url)).toContain('/admin/bulk-images/items/a/take-down');
    expect(JSON.parse((init as { body: string }).body)).toEqual({ reason: 'Backing card or stand' });
  });

  it('shows a new clean beside the live one and publishes it', async () => {
    await render(<PublishedPhotosPanel filter="flagged" />);
    await screen.findByText('Pin b');
    expect(screen.getByText('New photo ready')).toBeTruthy();
    expect(screen.getByLabelText('New clean, not published yet')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('More actions for Pin b'));
    await fireEvent.press(screen.getByText('Publish new photo'));
    await waitFor(() => expect(calls('/items/b/publish')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('New photo ready')).toBeNull());
  });

  it('opens the crop tool on the seller photo', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(1000, 800));
    await render(<PublishedPhotosPanel filter="flagged" />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByText('Fix crop'));
    expect(await screen.findByText('Crop to the pin')).toBeTruthy();
  });

  it('says when nothing is flagged', async () => {
    listBody = { nextOffset: null, photos: [] };
    await render(<PublishedPhotosPanel filter="flagged" />);
    expect(await screen.findByText(/Nothing flagged/)).toBeTruthy();
  });
});
