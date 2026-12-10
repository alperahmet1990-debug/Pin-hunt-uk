import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import ScanScreen from '../app/(tabs)/scan';
import { saveAiPhotoConsent } from '../utils/aiPhotoConsent';

// #924: the Find tab's board entries show only when the 'collector_board_scan'
// feature flag is on for this collector. On a phone (live camera) the entry is
// the "Scan the whole board" row on the several-pins card; the web layout
// also has "Scan a whole board" under the idle buttons (scanBoardEntryFlagWeb).
jest.setTimeout(20_000);
const mockPush = jest.fn();
const mockIdentify = jest.fn();
let mockBoardScanEnabled = false;
const mockFeatureKeys: string[] = [];

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush, back: jest.fn() }), useFocusEffect: () => {} }));
jest.mock('expo-haptics', () => ({ impactAsync: jest.fn(), notificationAsync: jest.fn(), ImpactFeedbackStyle: {}, NotificationFeedbackType: {} }));
jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: false, assets: [{ uri: 'file:///photo.jpg', width: 3024, height: 3024, mimeType: 'image/heic' }] })),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
}));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(() => Promise.resolve({ uri: 'file:///small.jpg', width: 1024, height: 1024, base64: 'small' })),
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('@/utils/identifyPin', () => ({
  identifyPin: (...args: unknown[]) => mockIdentify(...args),
  recordScanOutcome: jest.fn(),
}));
jest.mock('@/hooks/useFeature', () => ({
  useFeature: (key: string) => {
    mockFeatureKeys.push(key);
    return { enabled: key === 'collector_board_scan' ? mockBoardScanEnabled : false, loading: false };
  },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: null }) }));
jest.mock('@/hooks/useMyAccess', () => ({ useMyAccess: () => ({ isAdmin: false, isAppCreator: false, isContributor: false, loading: false }) }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ markViewed: jest.fn(), getEntry: () => undefined }) }));
jest.mock('@/context/PinCatalogueContext', () => ({ usePinCatalogue: () => ({ pins: [], repository: null }) }));
jest.mock('@/components/QuickAddSheet', () => ({ QuickAddSheet: () => null }));

const SEVERAL = { matches: [], imageInsights: null, scanId: null, notSure: false, severalPins: true, pinCount: 6 };
const WHOLE_BOARD_ROW = 'Scan the whole board, Find every pin, then pick which to add';

beforeEach(async () => {
  jest.clearAllMocks();
  await saveAiPhotoConsent(null);
  mockFeatureKeys.length = 0;
  mockIdentify.mockResolvedValue(SEVERAL);
});

async function toSeveralPins() {
  await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
  await screen.findByRole('header', { name: 'This looks like several pins' }, { timeout: 3000 });
}

describe('Find tab board entries (#924)', () => {
  it('flag off: no "Scan the whole board" on the several-pins card', async () => {
    mockBoardScanEnabled = false;
    await render(<ScanScreen />);
    expect(mockFeatureKeys).toContain('collector_board_scan');
    expect(screen.queryByRole('button', { name: 'Scan a whole board' })).toBeNull();
    await toSeveralPins();
    expect(screen.queryByRole('button', { name: WHOLE_BOARD_ROW })).toBeNull();
  });

  it('flag on: "Scan the whole board" on the several-pins card opens /board-scan', async () => {
    mockBoardScanEnabled = true;
    await render(<ScanScreen />);
    await toSeveralPins();
    await fireEvent.press(screen.getByRole('button', { name: WHOLE_BOARD_ROW }));
    expect(mockPush).toHaveBeenLastCalledWith('/board-scan');
  });
});
