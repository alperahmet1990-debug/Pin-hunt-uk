import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { saveAiPhotoConsent } from '../utils/aiPhotoConsent';

// #924, web layout (no live camera): "Scan a whole board" sits under the idle
// buttons, only when the 'collector_board_scan' flag is on. The Find tab
// reads Platform.OS when it loads, so it is loaded after switching to web.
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

const originalOS = Platform.OS;
Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ScanScreen: React.ComponentType = require('../app/(tabs)/scan').default;
afterAll(() => { Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOS }); });

describe('Find tab board entry on web (#924)', () => {
  it('flag off: no "Scan a whole board" under the idle buttons', async () => {
    mockBoardScanEnabled = false;
    await render(<ScanScreen />);
    expect(screen.getByRole('button', { name: 'Choose Photo' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Scan a whole board' })).toBeNull();
  });

  it('flag on: "Scan a whole board" opens /board-scan', async () => {
    mockBoardScanEnabled = true;
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Scan a whole board' }));
    expect(mockPush).toHaveBeenLastCalledWith('/board-scan');
  });
});
