import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// See all for Home "New in the catalogue" (#917): newest first, 30 at a time.

const mockPush = jest.fn();
const mockPage = jest.fn();
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: false, loading: false }) }));
const mockRepo = { getCatalogueBrowsePage: (q: unknown) => mockPage(q) };
const mockNoPins: unknown[] = [];
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ repository: mockRepo, pins: mockNoPins }) }));

import NewPinsScreen from '../app/new-pins';
import { resetNewestPinsCacheForTests } from '@/hooks/useNewestPins';

const rows = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({
  id: `PHUK-${String(10000100 - from - i)}`, title: `Pin ${from + i + 1}`, setName: 'New set',
}));

beforeEach(() => {
  resetNewestPinsCacheForTests();
  mockPage.mockReset().mockImplementation(async (q: { offset: number; limit: number }) => ({
    rows: rows(q.offset, Math.min(q.limit, 45 - q.offset)), total: null,
  }));
});

describe('New in the catalogue: See all', () => {
  it('lists the newest 30, then the next page when the list reaches the end', async () => {
    await render(<NewPinsScreen />);
    expect(await screen.findByText('Pin 1')).toBeTruthy();
    expect(mockPage).toHaveBeenNthCalledWith(1, { sort: 'newest', offset: 0, limit: 31 });
    const listed = () => (screen.getByTestId('new-pins-list').props.data as Array<{ title: string }>).map(p => p.title);
    expect(listed()).toHaveLength(30);
    await act(async () => { fireEvent(screen.getByTestId('new-pins-list'), 'onEndReached'); });
    expect(mockPage).toHaveBeenNthCalledWith(2, { sort: 'newest', offset: 30, limit: 31 });
    expect(listed()).toHaveLength(45);
    expect(listed()[44]).toBe('Pin 45');
    // Nothing more after the last page.
    await act(async () => { fireEvent(screen.getByTestId('new-pins-list'), 'onEndReached'); });
    expect(mockPage).toHaveBeenCalledTimes(2);
  });

  it('says when the catalogue could not be read, without showing the backend error', async () => {
    mockPage.mockRejectedValueOnce(new Error('canceling statement due to statement timeout'));
    await render(<NewPinsScreen />);
    expect(await screen.findByText('Could not load the newest pins. Pull down to try again.')).toBeTruthy();
    expect(screen.queryByText(/statement timeout/)).toBeNull();
  });

  it('keeps Home and See all first pages apart: going back to Home asks for nothing again', async () => {
    const { useNewestPins } = jest.requireActual('@/hooks/useNewestPins') as typeof import('@/hooks/useNewestPins');
    const Home = () => { useNewestPins(12); return null; };
    const home = await render(<Home />);
    await act(async () => {});
    await home.unmount();
    const all = await render(<NewPinsScreen />);
    expect(await screen.findByText('Pin 1')).toBeTruthy();
    await all.unmount();
    await render(<Home />);
    await act(async () => {});
    expect(mockPage.mock.calls.map(c => (c[0] as { limit: number }).limit)).toEqual([13, 31]);
  });
});

describe('PinHunt ids sort newest first as text', () => {
  it('eight zero-padded digits put text order and number order in step', () => {
    // 078_pinhunt_id_sequence.sql: 'PHUK-' || lpad(n, 8, '0'); Pin & Pop pins are PHUK-(10,000,000 + P&P id).
    const ids = [1, 42, 9999, 10000001, 10000010, 68048143].map(n => `PHUK-${String(n).padStart(8, '0')}`);
    const asText = [...ids].sort().reverse();
    const asNumber = [...ids].sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    expect(asText).toEqual(asNumber);
    expect(asText[0]).toBe('PHUK-68048143');
  });
});
