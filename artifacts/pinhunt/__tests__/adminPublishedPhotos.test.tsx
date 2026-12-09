import React from 'react';
import { Image } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import PublishedPhotosScreen from '../app/admin/bulk-images/published';

jest.setTimeout(20_000);

// Admin → Bulk Image Matcher → Published photos: fix seller photos already on
// pin pages (take down, crop & clean again, publish the new clean).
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
  it('lists flagged photos with their problem, and switches to all', async () => {
    await render(<PublishedPhotosScreen />);
    expect(await screen.findByText('Pin a')).toBeTruthy();
    expect(screen.getByText('Card or stand in frame')).toBeTruthy();
    expect(calls('/published?filter=flagged&offset=0')).toHaveLength(1);
    await fireEvent.press(screen.getByText('All'));
    await waitFor(() => expect(calls('/published?filter=all&offset=0')).toHaveLength(1));
  });

  it('takes a photo down with a reason', async () => {
    await render(<PublishedPhotosScreen />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getAllByText('Take down')[0]);
    expect(screen.getByText(/The pin will have no photo until someone adds one/)).toBeTruthy();
    await fireEvent.press(screen.getByText('Backing card or stand'));
    expect(await screen.findByText('Taken down. The pin has no photo now.')).toBeTruthy();
    const [url, init] = calls('/items/a/take-down')[0];
    expect(String(url)).toContain('/admin/bulk-images/items/a/take-down');
    expect(JSON.parse((init as { body: string }).body)).toEqual({ reason: 'Backing card or stand' });
  });

  it('shows a new clean beside the live one and publishes it', async () => {
    await render(<PublishedPhotosScreen />);
    await screen.findByText('Pin b');
    expect(screen.getByText('New photo ready')).toBeTruthy();
    expect(screen.getByLabelText('New clean, not published yet')).toBeTruthy();
    await fireEvent.press(screen.getByText('Publish new photo'));
    await waitFor(() => expect(calls('/items/b/publish')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText('New photo ready')).toBeNull());
  });

  it('opens the crop tool on the seller photo', async () => {
    jest.spyOn(Image, 'getSize').mockImplementation((_uri, ok) => ok(1000, 800));
    await render(<PublishedPhotosScreen />);
    await screen.findByText('Pin a');
    await fireEvent.press(screen.getByText('Crop & clean again'));
    expect(await screen.findByText('Crop to the pin')).toBeTruthy();
  });

  it('says when nothing is flagged', async () => {
    listBody = { nextOffset: null, photos: [] };
    await render(<PublishedPhotosScreen />);
    expect(await screen.findByText(/Nothing flagged/)).toBeTruthy();
  });
});
