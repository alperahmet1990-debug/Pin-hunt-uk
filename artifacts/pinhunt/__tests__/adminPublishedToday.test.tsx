import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import PublishedTodayScreen, { dayLabel, ukTime } from '../app/admin/bulk-images/published-today';
import BulkImagesIndexScreen from '../app/admin/bulk-images/index';

jest.setTimeout(20_000);

// Admin → Bulk Image Matcher → Published today: every pin photo that went
// live today (UK time), whatever route it came through. Read only.
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: jest.fn() }),
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
  Stack: { Screen: () => null },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));

const photo = (key: string, extra: Record<string, unknown> = {}) => ({
  key, source: 'matcher', sourceId: null, publishedAt: '2026-12-09T14:05:00Z', thumbUrl: `https://cdn/${key}.jpg`,
  pinhuntId: `PHUK-${key}`, pinTitle: `Pin ${key}`, publishedBy: 'alper', batchId: null, ...extra,
});
const body = {
  date: '2026-12-09', since: '2026-12-09T00:00:00.000Z', truncated: false, total: 4,
  counts: { matcher: 2, board_scan: 1, admin: 0, contributor: 1, other: 0 },
  photos: [
    photo('1', { batchId: 'B7', pinTitle: 'Stitch Surfing' }),
    photo('2', { source: 'board_scan', publishedAt: '2026-12-09T12:30:00Z', pinTitle: 'Witch Minnie' }),
    photo('3', { publishedAt: '2026-12-09T11:00:00Z', publishedBy: null }),
    photo('4', { source: 'contributor', publishedAt: '2026-12-09T09:15:00Z', pinTitle: 'Figment' }),
  ],
};

const fetchMock = jest.fn();
const respond = (json: unknown, status = 200) => fetchMock.mockImplementation(() => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(json) }));
beforeEach(() => {
  mockPush.mockReset();
  fetchMock.mockReset();
  respond(body);
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

describe('Published today', () => {
  it('shows the counts per route and every photo with its pin, route, time and publisher', async () => {
    await render(<PublishedTodayScreen />);
    expect(await screen.findByText('Stitch Surfing')).toBeTruthy();
    expect(String(fetchMock.mock.calls[0][0])).toContain('/admin/bulk-images/published-today');
    expect(fetchMock.mock.calls[0][1]).toEqual({ headers: { Authorization: 'Bearer token' } });

    const counts = screen.getByTestId('published-today-counts');
    expect(counts).toBeTruthy();
    expect(screen.getByText('4')).toBeTruthy();
    expect(screen.getByText('Wednesday 9 December')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.queryByText('Other')).toBeNull(); // no other-source photos today

    expect(screen.getByText('PHUK-1')).toBeTruthy();
    expect(screen.getByText('Bulk matcher · 14:05 · by alper')).toBeTruthy();
    expect(screen.getByText('Board scan · 12:30 · by alper')).toBeTruthy();
    expect(screen.getByText('Bulk matcher · 11:00')).toBeTruthy();
    expect(screen.getByText('Contributor photo · 09:15 · by alper')).toBeTruthy();
    expect(screen.getByLabelText('Photo of Witch Minnie')).toBeTruthy();
  });

  it('opens the pin and the matcher batch', async () => {
    await render(<PublishedTodayScreen />);
    await fireEvent.press(await screen.findByText('Witch Minnie'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/pin/[id]', params: { id: 'PHUK-2' } });
    await fireEvent.press(screen.getAllByText('Open pin')[0]);
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/pin/[id]', params: { id: 'PHUK-1' } });
    await fireEvent.press(screen.getByText('Open batch'));
    expect(mockPush).toHaveBeenLastCalledWith('/admin/bulk-images/B7');
  });

  it('filters by route and refreshes', async () => {
    await render(<PublishedTodayScreen />);
    await screen.findByText('Stitch Surfing');
    await fireEvent.press(screen.getAllByText('Board scan').at(-1)!); // the chip, after the count box
    await waitFor(() => expect(screen.queryByText('Stitch Surfing')).toBeNull());
    expect(screen.getByText('Witch Minnie')).toBeTruthy();
    await fireEvent.press(screen.getByText('All'));
    expect(await screen.findByText('Stitch Surfing')).toBeTruthy();
    await fireEvent.press(screen.getByText('Refresh'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it('says when nothing was published, and when the matcher is off', async () => {
    respond({ ...body, total: 0, counts: { matcher: 0, board_scan: 0, admin: 0, contributor: 0, other: 0 }, photos: [] });
    await render(<PublishedTodayScreen />);
    expect(await screen.findByText('Nothing published yet today.')).toBeTruthy();

    respond({ error: 'Not found' }, 404);
    await render(<PublishedTodayScreen />);
    expect(await screen.findByText('The bulk image matcher is not switched on for this server.')).toBeTruthy();
  });

  it('shows UK times and day names', () => {
    expect(ukTime('2026-07-01T13:05:00Z')).toBe('14:05'); // BST
    expect(ukTime('2026-12-09T13:05:00Z')).toBe('13:05'); // GMT
    expect(dayLabel('2026-12-09')).toBe('Wednesday 9 December');
  });
});

describe('Bulk Image Matcher home', () => {
  it('links to Published today', async () => {
    respond({ batches: [] });
    await render(<BulkImagesIndexScreen />);
    await fireEvent.press(await screen.findByTestId('published-today-link'));
    expect(mockPush).toHaveBeenCalledWith('/admin/bulk-images/published-today');
  });
});
