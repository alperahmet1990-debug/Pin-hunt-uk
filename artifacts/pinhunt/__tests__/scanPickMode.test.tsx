import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import ScanPickScreen from '../app/scan-pick';
import { subscribeScanPick } from '../utils/scanPickHandoff';
import { saveAiPhotoConsent } from '../utils/aiPhotoConsent';

// The scanner in pick mode (#988), opened by "Scan a pin" in the catalogue's
// search box: "That's it" hands the pin back and closes; Close changes nothing.
// The first test pays the scan screen's cold start (see scanResultFlow).
jest.setTimeout(20_000);
const mockPush = jest.fn();
const mockBack = jest.fn();
let mockQuickAddPin: { id: string } | null = null;
let mockFocusEffect: (() => (() => void) | void) | undefined;
let mockOnAdded: ((pinId: string, status: string) => void) | undefined;
const mockPins = [
  { id: 'p1', title: 'Castle Fireworks', collection: 'Park Icons', imageUrl: 'https://example.test/p1.jpg' },
  { id: 'p2', title: 'Dumbo Blue Sky', collection: 'Park Icons' },
];
const mockIdentify = jest.fn();

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush, back: mockBack }), useFocusEffect: (cb: () => (() => void) | void) => { mockFocusEffect = cb; } }));
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), notificationAsync: jest.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: false, assets: [{ uri: 'file:///photo.jpg', width: 3024, height: 3024, mimeType: 'image/heic' }] })),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
}));
// UX-050 (#114): the photo is shrunk before upload.
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(() => Promise.resolve({ uri: 'file:///small.jpg', width: 1024, height: 1024, base64: 'small' })),
  SaveFormat: { JPEG: 'jpeg' },
}));
const mockRecordOutcome = jest.fn();
jest.mock('@/utils/identifyPin', () => ({
  identifyPin: (...args: unknown[]) => mockIdentify(...args),
  recordScanOutcome: (...args: unknown[]) => mockRecordOutcome(...args),
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: null }) }));
jest.mock('@/hooks/useMyAccess', () => ({ useMyAccess: () => ({ isAdmin: false, isAppCreator: false, isContributor: false, loading: false }) }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ markViewed: jest.fn(), getEntry: () => undefined }) }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: mockPins, repository: null }) }));
jest.mock('@/components/QuickAddSheet', () => ({
  QuickAddSheet: ({ pin, onAdded }: { pin: { id: string } | null; onAdded?: (pinId: string, status: string) => void }) => {
    mockQuickAddPin = pin;
    mockOnAdded = onAdded;
    return null;
  },
}));

const picks: { id: string; title: string }[] = [];
let unsubscribe: () => void = () => {};

beforeEach(() => {
  jest.clearAllMocks();
  mockQuickAddPin = null;
  picks.length = 0;
  unsubscribe = subscribeScanPick(p => picks.push(p));
  mockIdentify.mockResolvedValue({
    matches: [
      { pinId: 'p2', confidence: 81, reasoning: 'Blue sky and ears' },
      { pinId: 'p1', confidence: 55, reasoning: 'Castle' },
    ],
    imageInsights: null,
    scanId: 'scan-1',
  });
});
afterEach(() => unsubscribe());

async function scanToResult() {
  await render(<ScanPickScreen />);
  await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
  await screen.findByRole('header', { name: 'Is this your pin?' }, { timeout: 3000 });
}

describe('Scanner in pick mode (#988)', () => {
  it('opens on the camera, titled "Scan a pin", with Close and no tab-screen search', async () => {
    await render(<ScanPickScreen />);
    expect(screen.getByRole('header', { name: 'Scan a pin' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take photo' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Search by name' })).toBeNull();
  });

  it('says "Back to search" where the Find tab says "Search by name", and goes back', async () => {
    mockIdentify.mockResolvedValueOnce({ matches: [], imageInsights: null, scanId: null, notSure: false, severalPins: true, pinCount: 6 });
    await render(<ScanPickScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    expect(await screen.findByRole('header', { name: 'This looks like several pins' }, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Search by name' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to search' }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    expect(picks).toEqual([]);
  });

  it('Close goes back and hands nothing back', async () => {
    await render(<ScanPickScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Close scanner' }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(picks).toEqual([]);
  });

  it('"That\'s it" hands the pin back and closes, instead of the add sheet', async () => {
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: "That's it" }));
    expect(picks).toEqual([{ id: 'p2', title: 'Dumbo Blue Sky' }]);
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockQuickAddPin).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
    // The match is still recorded, as on the Find tab.
    expect(mockRecordOutcome).toHaveBeenCalledWith('scan-1', 'p2', undefined);
  });

  it('Close on a result goes back without a pick (Close stands in for "Start again")', async () => {
    await scanToResult();
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Scan another pin' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Close scanner' }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(picks).toEqual([]);
  });

  it('"Search the catalogue" from "None of these" goes back to the catalogue search', async () => {
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    await act(async () => { await fireEvent.press(screen.getByRole('button', { name: 'None of these' })); });
    await fireEvent.press(await screen.findByRole('button', { name: /^Search the catalogue/ }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockPush).not.toHaveBeenCalled();
    expect(picks).toEqual([]);
  });
});

// As in scanResultFlow: these run after the AI photo permission (#501) was given.
beforeEach(() => saveAiPhotoConsent(null));
