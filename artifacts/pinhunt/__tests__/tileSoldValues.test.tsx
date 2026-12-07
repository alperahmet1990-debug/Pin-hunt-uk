import React from 'react';
import { Text } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { PinTile, pinTileLabel } from '../components/ui/PinTile';
import { resetTileSoldValuesForTests, soldTileLabel, SOLD_VALUES_CHUNK, SOLD_VALUES_TIMEOUT_MS, useTileSoldValues } from '../hooks/useTileSoldValues';
import { resetPriceCurrencyForTests } from '../hooks/usePriceCurrency';
import { setFormatMarket } from '../utils/format';

// #915: "UK sold ~£N" on pin tiles, one batched request per list.

let mockUserId = 'u1';
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'tok', user: { id: mockUserId } } }) }));

let mockStatus = 200;
let mockValues: Record<string, unknown> = {};
const fetchMock = jest.fn((_url: string, init: { body: string }) => {
  const { pinIds } = JSON.parse(init.body) as { pinIds: string[] };
  const values = Object.fromEntries(pinIds.filter(id => mockValues[id]).map(id => [id, mockValues[id]]));
  return Promise.resolve({ ok: mockStatus < 300, status: mockStatus, json: () => Promise.resolve({ values }) });
});

function List({ ids }: { ids: string[] }) {
  const labelFor = useTileSoldValues(ids);
  return <>{ids.map(id => <Text key={id} testID={`t-${id}`}>{labelFor(id) ?? '-'}</Text>)}</>;
}

beforeEach(() => {
  resetTileSoldValuesForTests();
  resetPriceCurrencyForTests();
  mockStatus = 200;
  mockValues = {};
  mockUserId = 'u1';
  fetchMock.mockClear();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const sentBodies = () => fetchMock.mock.calls.map(c => JSON.parse((c[1] as { body: string }).body));

describe('tile sold values (#915)', () => {
  it('asks once for the whole list, for the home market, and labels only pins with a value', async () => {
    mockValues = { a: { currency: 'GBP', fair: 12.4, soldCount: 6 } };
    await render(<List ids={['a', 'b', 'c']} />);
    await waitFor(() => expect(screen.getByTestId('t-a')).toHaveTextContent('UK sold ~£12'));
    expect(screen.getByTestId('t-b')).toHaveTextContent('-');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/pins\/sold-values$/);
    expect(sentBodies()).toEqual([{ pinIds: ['a', 'b', 'c'], market: 'UK' }]);
  });

  it('uses the US for a US collector', async () => {
    setFormatMarket('US');
    mockValues = { a: { currency: 'USD', fair: 34, soldCount: 3 } };
    await render(<List ids={['a']} />);
    await waitFor(() => expect(screen.getByTestId('t-a')).toHaveTextContent('US sold ~$34'));
    expect(sentBodies()[0].market).toBe('US');
  });

  it('splits a long list into chunks, still no per-tile calls', async () => {
    const ids = Array.from({ length: SOLD_VALUES_CHUNK + 20 }, (_, i) => `p${i}`);
    await render(<List ids={ids} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(sentBodies().map(b => b.pinIds.length)).toEqual([SOLD_VALUES_CHUNK, 20]);
  });

  it('remembers answers: the same list again makes no new request', async () => {
    mockValues = { a: { currency: 'GBP', fair: 9, soldCount: 2 } };
    const first = await render(<List ids={['a', 'b']} />);
    await waitFor(() => expect(screen.getByTestId('t-a')).toHaveTextContent('UK sold ~£9'));
    await first.unmount();
    await render(<List ids={['a', 'b']} />);
    expect(screen.getByTestId('t-a')).toHaveTextContent('UK sold ~£9');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a list request that never answers is dropped after the time limit, and asked again next visit', async () => {
    jest.useFakeTimers();
    try {
      fetchMock.mockImplementationOnce(((_url: string, init: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      })) as never);
      const first = await render(<List ids={['a']} />);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(async () => { jest.advanceTimersByTime(SOLD_VALUES_TIMEOUT_MS); });
      expect(screen.getByTestId('t-a')).toHaveTextContent('-');
      await first.unmount();
      mockValues = { a: { currency: 'GBP', fair: 7, soldCount: 2 } };
      await render(<List ids={['a']} />);
      await act(async () => { await Promise.resolve(); });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops asking when the server has sold values off', async () => {
    mockStatus = 404;
    const first = await render(<List ids={['a']} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await first.unmount();
    await render(<List ids={['z']} />);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('t-z')).toHaveTextContent('-');
  });
});

describe('tile sold values across accounts (#915)', () => {
  it('another account starts afresh: switched-off is checked again', async () => {
    mockStatus = 404;
    const first = await render(<List ids={['a']} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await first.unmount();
    mockUserId = 'u2';
    mockStatus = 200;
    mockValues = { a: { currency: 'GBP', fair: 5, soldCount: 1 } };
    await render(<List ids={['a']} />);
    await waitFor(() => expect(screen.getByTestId('t-a')).toHaveTextContent('UK sold ~£5'));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('PinTile sold line', () => {
  it('shows the label under the name, and reads it out', async () => {
    await render(<PinTile title="Dumbo" size={100} onPress={() => {}} soldLabel="UK sold ~£12" />);
    expect(screen.getByTestId('pin-tile-sold')).toHaveTextContent('UK sold ~£12');
    expect(pinTileLabel({ title: 'Dumbo', soldLabel: 'UK sold ~£12' })).toBe('Dumbo, UK sold ~£12');
  });

  it('shows nothing at all without one', async () => {
    await render(<PinTile title="Dumbo" size={100} onPress={() => {}} />);
    expect(screen.queryByTestId('pin-tile-sold')).toBeNull();
  });

  it('formats whole pounds and dollars', () => {
    expect(soldTileLabel('UK', { currency: 'GBP', fair: 24.6, soldCount: 7 })).toBe('UK sold ~£25');
    expect(soldTileLabel('US', { currency: 'USD', fair: 34, soldCount: 3 })).toBe('US sold ~$34');
  });
});
