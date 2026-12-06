import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';

let mockState = 'results';
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({ state: mockState }) }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/lib/demoMode', () => ({ isDemoMode: true }));
jest.mock('@/components/FeatureOffRedirect', () => ({ FeatureOffRedirect: () => null }));

import BoardScanPreview from '../board-scan-preview';

describe('board scan mock-ups', () => {
  it('shows the three groups and updates the Add count', async () => {
    mockState = 'results';
    const { getByText, getByLabelText } = await render(<BoardScanPreview />);
    expect(getByText('Matched (4)')).toBeTruthy();
    expect(getByText('Matched, needs a photo (2)')).toBeTruthy();
    expect(getByText('Not sure (1)')).toBeTruthy();
    expect(getByText('Add 4 to collection')).toBeTruthy();
    await fireEvent.press(getByLabelText('Stitch Pirate, Stitch Crashes'));
    expect(getByText('Add 3 to collection')).toBeTruthy();
    expect(getByText('None of these')).toBeTruthy();
  });

  it('renders progress, error and limit states', async () => {
    mockState = 'progress';
    expect((await render(<BoardScanPreview />)).getByText('Looking at your board…')).toBeTruthy();
    mockState = 'error';
    expect((await render(<BoardScanPreview />)).getByText("Couldn't read your board")).toBeTruthy();
    mockState = 'limit';
    expect((await render(<BoardScanPreview />)).getByText("You've used today's board scans")).toBeTruthy();
  });
});
