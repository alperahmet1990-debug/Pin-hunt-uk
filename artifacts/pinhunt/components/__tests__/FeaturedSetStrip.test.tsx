import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

const mockPush = jest.fn();
let mockContributor = false;
let mockPins: Array<Record<string, unknown>> = [];
const mockEnsure = jest.fn((_names: string[]) => Promise.resolve());

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: mockContributor, loading: false }) }));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: mockPins, ensureCollections: (n: string[]) => mockEnsure(n) }),
}));
jest.mock('@/components/NewPinsStrip', () => {
  const { Text } = require('react-native');
  return { NewPinsStrip: () => <Text>Newest pins fallback</Text> };
});

import { FeaturedSetStrip, HOME_FEATURED_SET, setNameSpellings } from '../FeaturedSetStrip';

const SET = 'The Muppets Collection - Selfridges';
const muppet = (id: string, title: string, imageUrl?: string) => ({ id, title, collection: SET, brand: 'Disney Store', imageUrl });

describe('FeaturedSetStrip (Home featured set)', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockEnsure.mockClear();
    mockContributor = false;
    mockPins = [
      muppet('PHUK-00000101', 'Kermit', 'https://x/kermit.png'),
      { id: 'PHUK-00000999', title: 'Other pin', collection: 'Classics', imageUrl: 'https://x/o.png' },
      muppet('PHUK-00000102', 'Miss Piggy'),
    ];
  });

  it('features the Selfridges Muppets set, named as on its pin pages', () => {
    expect(HOME_FEATURED_SET).toBe(SET);
  });

  it('tries the name with each kind of dash', () => {
    expect(setNameSpellings(SET)).toEqual([
      'The Muppets Collection - Selfridges',
      'The Muppets Collection \u2013 Selfridges',
      'The Muppets Collection \u2014 Selfridges',
    ]);
    expect(setNameSpellings('Classics')).toEqual(['Classics']);
  });

  it('shows the set when the catalogue spells it with an en dash, under that spelling', async () => {
    const EN = 'The Muppets Collection \u2013 Selfridges';
    mockPins = [{ id: 'PHUK-00000301', title: 'Fozzie Bear - Yellow', collection: EN, imageUrl: 'https://x/f.png' }];
    await render(<FeaturedSetStrip />);
    expect(mockEnsure).toHaveBeenCalledWith(setNameSpellings(SET));
    expect(screen.getByText('Fozzie Bear - Yellow')).toBeTruthy();
    expect(screen.getByText(EN)).toBeTruthy();
    await act(async () => { fireEvent.press(screen.getByLabelText(`See all of ${EN}`)); });
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/set/[collection]', params: { collection: EN } });
  });

  it('loads the set and shows only its pins, under the set name', async () => {
    await render(<FeaturedSetStrip />);
    expect(mockEnsure).toHaveBeenCalledWith(setNameSpellings(SET));
    expect(screen.getByTestId('home-featured-set')).toBeTruthy();
    expect(screen.getByText(SET)).toBeTruthy();
    expect(screen.getByText('Kermit')).toBeTruthy();
    expect(screen.getByText('Miss Piggy')).toBeTruthy();
    expect(screen.queryByText('Other pin')).toBeNull();
    expect(screen.queryByText('Newest pins fallback')).toBeNull();
  });

  it('See all opens the set page', async () => {
    await render(<FeaturedSetStrip />);
    await act(async () => { fireEvent.press(screen.getByLabelText(`See all of ${SET}`)); });
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/set/[collection]', params: { collection: SET } });
  });

  it('tapping a pin opens it; a contributor tapping one without a photo goes to the photo flow', async () => {
    await render(<FeaturedSetStrip />);
    await act(async () => { fireEvent.press(screen.getByLabelText(`Kermit, ${SET}.`)); });
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/pin/[id]', params: { id: 'PHUK-00000101' } });
    mockContributor = true;
    await render(<FeaturedSetStrip />);
    await act(async () => { fireEvent.press(screen.getByLabelText(`Miss Piggy, ${SET}. No photo yet. Add photo`)); });
    expect(mockPush).toHaveBeenLastCalledWith({ pathname: '/contribute-image/[pinId]', params: { pinId: 'PHUK-00000102', from: 'catalogue' } });
  });

  it('shows at most 12 pins', async () => {
    mockPins = Array.from({ length: 15 }, (_, i) => muppet(`PHUK-0000020${i}`, `Muppet ${i}`, 'https://x/m.png'));
    await render(<FeaturedSetStrip />);
    expect(screen.getByText('Muppet 11')).toBeTruthy();
    expect(screen.queryByText('Muppet 12')).toBeNull();
  });

  it('falls back to the newest pins when the set has none', async () => {
    mockPins = [{ id: 'PHUK-00000999', title: 'Other pin', collection: 'Classics' }];
    await render(<FeaturedSetStrip />);
    expect(await screen.findByText('Newest pins fallback')).toBeTruthy();
    expect(screen.queryByTestId('home-featured-set')).toBeNull();
  });

  it('falls back too when loading the set fails', async () => {
    mockPins = [];
    mockEnsure.mockRejectedValueOnce(new Error('offline'));
    await render(<FeaturedSetStrip />);
    expect(await screen.findByText('Newest pins fallback')).toBeTruthy();
  });
});
