import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { PipelineCard, pipelineLines, readPipelineStatus, type PipelineStatus } from '../components/admin/PipelineCard';

// #931: the image pipeline card on Admin home, reading GET /admin/pipeline/status (#968).

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: (cb: () => void) => { const React = require('react'); React.useEffect(cb, [cb]); },
}));

const NOW = Date.parse('2026-12-09T09:00:00Z');
const healthy: PipelineStatus = {
  sellerNightly: { state: 'ok', lastPhotoAt: '2026-12-09T03:40:00Z', newPhotos24h: 38, failedPhotos24h: 0 },
  matchesWaiting: 1160,
  pinAndPop: { state: 'ok', pins: 12873, lastAddedAt: '2026-12-08T02:00:00Z', tokenConfigured: true },
};

describe('pipelineLines', () => {
  it('a healthy night', () => {
    const [seller, matches, pp] = pipelineLines(healthy, NOW);
    expect(seller).toMatchObject({ text: 'OK · newest photo 5h ago', detail: '38 new photos in the last day', tone: 'ok' });
    expect(matches).toMatchObject({ text: '1,160 seller photos to review', tone: 'warn' });
    expect(matches.href).toEqual({ pathname: '/admin/review-run', params: { lane: 'seller_matches' } });
    expect(pp).toMatchObject({ text: '12,873 pins', detail: 'Newest added 1d ago', tone: 'ok' });
  });

  it('failures, quiet nights and some failed photos stand out', () => {
    const s = healthy.sellerNightly!;
    expect(pipelineLines({ ...healthy, sellerNightly: { ...s, state: 'failed', newPhotos24h: 0, failedPhotos24h: 4 } }, NOW)[0])
      .toMatchObject({ text: 'Failed: no new photos stored · newest photo 5h ago', detail: '0 new photos in the last day · 4 failed', tone: 'bad' });
    expect(pipelineLines({ ...healthy, sellerNightly: { ...s, state: 'failed', lastPhotoAt: null, newPhotos24h: 0, failedPhotos24h: 2 } }, NOW)[0])
      .toMatchObject({ text: 'Failed: no new photos stored · no photo stored yet', tone: 'bad' });
    expect(pipelineLines({ ...healthy, sellerNightly: { ...s, state: 'quiet', lastPhotoAt: '2026-12-06T09:00:00Z', newPhotos24h: 0 } }, NOW)[0])
      .toMatchObject({ text: 'Quiet: newest photo 3d ago', tone: 'warn' });
    expect(pipelineLines({ ...healthy, sellerNightly: { ...s, failedPhotos24h: 2 } }, NOW)[0])
      .toMatchObject({ detail: '38 new photos in the last day · 2 failed', tone: 'warn' });
    expect(pipelineLines({ ...healthy, pinAndPop: { state: 'attention', pins: 0, lastAddedAt: null, tokenConfigured: true } }, NOW)[2])
      .toMatchObject({ text: 'Set up, but no Pin & Pop pins yet', tone: 'bad' });
  });

  it('nothing yet, not set up, nothing waiting', () => {
    const lines = pipelineLines({
      sellerNightly: { state: 'never', lastPhotoAt: null, newPhotos24h: 0, failedPhotos24h: 0 },
      matchesWaiting: 0,
      pinAndPop: { state: 'not_configured', pins: 0, lastAddedAt: null, tokenConfigured: false },
    }, NOW);
    expect(lines.map(l => [l.text, l.tone])).toEqual([
      ['No seller photos yet', 'muted'], ['Nothing waiting', 'ok'], ['Not set up on this server', 'muted'],
    ]);
    expect(lines[1].href).toBeUndefined();
  });

  it('a part that could not be read, or none of it', () => {
    expect(pipelineLines({ sellerNightly: null, matchesWaiting: null, pinAndPop: null }, NOW).map(l => l.text))
      .toEqual(['Couldn’t read it', 'Couldn’t count them', 'Couldn’t read it']);
    expect(pipelineLines(null, NOW).map(l => l.tone)).toEqual(['muted', 'muted', 'muted']);
  });
});

describe('readPipelineStatus', () => {
  it('keeps a well-formed answer as it is', () => {
    expect(readPipelineStatus(healthy)).toEqual(healthy);
  });

  it('a part in the wrong shape becomes unreadable; the others still show', () => {
    const odd = readPipelineStatus({ ...healthy, sellerNightly: { state: 'ok', lastPhotoAt: 'yesterday' }, matchesWaiting: '12' });
    expect(odd).toEqual({ sellerNightly: null, matchesWaiting: null, pinAndPop: healthy.pinAndPop });
    expect(readPipelineStatus('<html>')).toBeNull();
    expect(readPipelineStatus({})).toEqual({ sellerNightly: null, matchesWaiting: null, pinAndPop: null });
  });
});

describe('PipelineCard', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => mockPush.mockReset());
  afterEach(() => { globalThis.fetch = realFetch; });

  it('reads the status with the admin token; the waiting row opens the seller lane', async () => {
    const fetchMock = jest.fn(async (_url: string, _init?: RequestInit) => ({ ok: true, json: async () => healthy }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await render(<PipelineCard token="tok" />);
    await waitFor(() => expect(screen.getByTestId('pipeline-seller')).toBeTruthy());
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/admin\/pipeline\/status$/);
    expect((fetchMock.mock.calls[0][1]!.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(within(screen.getByTestId('pipeline-matches')).getByText('Matches waiting')).toBeTruthy();
    fireEvent.press(screen.getByTestId('pipeline-matches'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/admin/review-run', params: { lane: 'seller_matches' } });
  });

  it('an unexpected answer shows the rows as unreadable instead of breaking the screen', async () => {
    globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ sellerNightly: { state: 'ok' } }) })) as unknown as typeof fetch;
    await render(<PipelineCard token="tok" />);
    await waitFor(() => expect(screen.getAllByText('Couldn’t read it')).toHaveLength(2));
  });

  it('leaving the screen aborts the request, and its answer is ignored', async () => {
    let signal: AbortSignal | undefined;
    globalThis.fetch = jest.fn((_u: string, init?: RequestInit) => { signal = init?.signal ?? undefined; return new Promise(() => {}); }) as unknown as typeof fetch;
    const { unmount } = await render(<PipelineCard token="tok" />);
    expect(signal?.aborted).toBe(false);
    await act(async () => { await unmount(); });
    expect(signal?.aborted).toBe(true);
  });

  it('a refused or failed request shows each row as unreadable, not a blank card', async () => {
    globalThis.fetch = jest.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })) as unknown as typeof fetch;
    await render(<PipelineCard token="tok" />);
    await waitFor(() => expect(screen.getAllByText('Couldn’t read it')).toHaveLength(2));
    expect(screen.getByText('Couldn’t count them')).toBeTruthy();
  });
});
