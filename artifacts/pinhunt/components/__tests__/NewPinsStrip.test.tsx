import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { CatalogueBrowsePin } from '@workspace/pin-repository';

const mockPush = jest.fn();
let mockContributor = true;
const mockPage = jest.fn();
let mockRepo: unknown = { getCatalogueBrowsePage: (q: unknown) => mockPage(q) };

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: mockContributor, loading: false }) }));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({
    repository: mockRepo,
    pins: [
      { id: 'dp-001', title: 'Old pin', collection: 'Classics' },
      { id: 'dp-010', title: 'Newer pin', collection: 'Classics', imageUrl: 'https://x/newer.png' },
    ],
  }),
}));

import { NewPinsStrip } from '../NewPinsStrip';
import { resetNewestPinsCacheForTests } from '@/hooks/useNewestPins';

const pin = (id: string, title: string, imageUrl?: string): CatalogueBrowsePin => ({ id, title, setName: 'Festive 2026', imageUrl });

describe('NewPinsStrip (Home "New in the catalogue")', () => {
  beforeEach(() => {
    resetNewestPinsCacheForTests();
    mockContributor = true;
    mockRepo = { getCatalogueBrowsePage: (q: unknown) => mockPage(q) };
    mockPage.mockReset().mockResolvedValue({
      rows: [pin('PHUK-10000009', 'Stitch Snowman'), pin('PHUK-10000008', 'Mickey Wreath', 'https://x/wreath.png')],
      total: null,
    });
    mockPush.mockClear();
  });

  it('asks for the newest pins, with and without a photo', async () => {
    await render(<NewPinsStrip />);
    expect(await screen.findByText('New in the catalogue')).toBeTruthy();
    expect(mockPage).toHaveBeenCalledWith({ sort: 'newest', offset: 0, limit: 13 });
    expect(screen.getByText('Stitch Snowman')).toBeTruthy();
    expect(screen.getByText('Mickey Wreath')).toBeTruthy();
    // Only the pin without a photo carries the badge.
    expect(screen.getAllByText('Add photo')).toHaveLength(1);
    expect(screen.getByLabelText('Stitch Snowman, Festive 2026. No photo yet. Add photo')).toBeTruthy();
    expect(screen.getByLabelText('Mickey Wreath, Festive 2026.')).toBeTruthy();
  });

  it('a contributor tapping a pin without a photo goes to the photo flow; one with a photo opens the pin', async () => {
    await render(<NewPinsStrip />);
    await act(async () => { fireEvent.press(await screen.findByLabelText('Stitch Snowman, Festive 2026. No photo yet. Add photo')); });
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/contribute-image/[pinId]', params: { pinId: 'PHUK-10000009', from: 'catalogue' } });
    await act(async () => { fireEvent.press(screen.getByLabelText('Mickey Wreath, Festive 2026.')); });
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/pin/[id]', params: { id: 'PHUK-10000008' } });
  });

  it('shows to collectors who are not photo contributors too, and their taps open the pin page', async () => {
    mockContributor = false;
    await render(<NewPinsStrip />);
    expect(await screen.findByText('The latest pins added')).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByLabelText('Stitch Snowman, Festive 2026. No photo yet. Add photo')); });
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/pin/[id]', params: { id: 'PHUK-10000009' } });
  });

  it('See all opens the newest-first list', async () => {
    await render(<NewPinsStrip />);
    await act(async () => { fireEvent.press(await screen.findByLabelText('See all new pins')); });
    expect(mockPush).toHaveBeenCalledWith('/new-pins');
  });

  it('is hidden when there is nothing to show or the read fails', async () => {
    mockPage.mockResolvedValueOnce({ rows: [], total: null });
    const first = await render(<NewPinsStrip />);
    await waitFor(() => expect(mockPage).toHaveBeenCalled());
    expect(first.queryByTestId('home-new-pins')).toBeNull();
    await first.unmount();
    resetNewestPinsCacheForTests();
    mockPage.mockRejectedValueOnce(new Error('canceling statement due to statement timeout'));
    await render(<NewPinsStrip />);
    await waitFor(() => expect(mockPage).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('home-new-pins')).toBeNull();
  });

  it('without Supabase (demo mode), uses the cached pins, highest id first', async () => {
    mockRepo = null;
    await render(<NewPinsStrip />);
    expect(await screen.findByText('Newer pin')).toBeTruthy();
    const labels = screen.getAllByRole('button').map(b => b.props.accessibilityLabel).filter(Boolean);
    expect(labels.indexOf('Newer pin, Classics.')).toBeLessThan(labels.indexOf('Old pin, Classics. No photo yet. Add photo'));
  });
});
