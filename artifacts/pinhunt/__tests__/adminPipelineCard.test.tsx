import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react-native';
import { PipelineCard, pipelineLines, type PipelineSummary } from '../components/admin/PipelineCard';

// #931: the image pipeline card on Admin home.

jest.mock('expo-router', () => ({ useFocusEffect: (cb: () => void) => { const React = require('react'); React.useEffect(cb, [cb]); } }));

const NOW = Date.parse('2026-12-07T09:00:00Z');
const full: PipelineSummary = {
  seller: { finishedAt: '2026-12-07T03:40:00Z', status: 'ok', sellers: 4, failedSellers: 0, newPhotos: 38 },
  waiting: { lanes: [{ key: 'seller_matches', label: 'Seller photos', count: 1160 }, { key: 'contributed_photos', label: 'Contributed photos', count: 2 }, { key: 'board_photos', label: 'Board photos', count: 0 }], total: 1162 },
  pinAndPop: { highestPinhuntId: 'PHUK-10130583', addedAt: '2026-12-06T02:00:00Z', health: 'ok' },
};

describe('pipelineLines', () => {
  it('a healthy night', () => {
    const [seller, waiting, pp] = pipelineLines(full, NOW);
    expect(seller).toMatchObject({ text: 'OK · 5h ago', detail: '38 new photos stored', tone: 'ok' });
    expect(waiting).toMatchObject({ text: '1,162 photos', detail: 'Seller photos 1,160 · Contributed photos 2', tone: 'warn' });
    expect(pp).toMatchObject({ text: 'Newest pin 1d ago', detail: 'PHUK-10130583', tone: 'ok' });
  });

  it('failures and quiet syncs stand out', () => {
    const [seller, waiting, pp] = pipelineLines({
      seller: { ...full.seller!, status: 'partial', failedSellers: 1 },
      waiting: { lanes: [], total: 0 },
      pinAndPop: { ...full.pinAndPop!, addedAt: '2026-11-27T09:00:00Z', health: 'quiet' },
    }, NOW);
    expect(seller).toMatchObject({ text: '1 seller failed · 5h ago', tone: 'warn' });
    expect(pipelineLines({ ...full, seller: { ...full.seller!, status: 'failed' } }, NOW)[0]).toMatchObject({ text: 'Failed · 5h ago', tone: 'bad' });
    expect(waiting).toMatchObject({ text: 'Nothing waiting', tone: 'ok' });
    expect(pp).toMatchObject({ text: 'Quiet: no new pin for 10d', tone: 'warn' });
  });

  it('nothing recorded, or the summary unreadable', () => {
    expect(pipelineLines({ seller: null, waiting: null, pinAndPop: null }, NOW).map(l => l.text))
      .toEqual(['No run recorded yet', 'Couldn’t count them', 'No Pin & Pop pins on this server']);
    expect(pipelineLines(null, NOW).map(l => l.text)).toEqual(['Couldn’t read it', 'Couldn’t count them', 'Couldn’t read it']);
  });
});

describe('PipelineCard', () => {
  it('reads the summary with the admin token and shows three rows', async () => {
    const fetchMock = jest.fn(async (_url: string) => ({ ok: true, json: async () => full }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    await render(<PipelineCard token="tok" />);
    await waitFor(() => expect(screen.getByTestId('pipeline-seller')).toBeTruthy());
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/admin\/pipeline\/summary$/);
    expect(within(screen.getByTestId('pipeline-waiting')).getByText('Waiting for review')).toBeTruthy();
    expect(screen.getByTestId('pipeline-pinAndPop')).toBeTruthy();
  });
});
