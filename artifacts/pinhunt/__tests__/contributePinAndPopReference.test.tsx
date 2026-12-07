import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import ContributeImageScreen from '../app/contribute-image/[pinId]';
import { saveAiPhotoConsent } from '../utils/aiPhotoConsent';
import { shootPinCamera } from './helpers/pinCamera';

// An admin (the App Creator included) adding a photo sees the pin's Pin & Pop
// image, next to the pin and next to their cleaned photo. Collectors never do.
const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockParams: Record<string, string> = {};
let mockPins: Array<{ id: string; title: string; imageUrl?: string }> = [];
let mockIsAdmin = false;

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockBack, replace: mockReplace, canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token' } }) }));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: mockPins, ensurePins: jest.fn() }),
}));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {} }) }));
jest.mock('@/hooks/useMyAccess', () => ({ useMyAccess: () => ({ isAdmin: mockIsAdmin }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({
  findNextContributionTarget: () => undefined,
  getCachedCoverage: () => undefined,
  markCoveragePending: jest.fn(),
  markCoveragePublished: jest.fn(),
}));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(() => Promise.resolve({ uri: 'file:///cropped.jpg', width: 2000, height: 2000, base64: 'cam64' })),
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  launchCameraAsync: jest.fn(() => Promise.resolve({ canceled: false, assets: [{ base64: 'new64', mimeType: 'image/jpeg' }] })),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: false, assets: [{ base64: 'new64', mimeType: 'image/jpeg' }] })),
}));

const fetchMock = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  mockParams = { pinId: 'PHUK-1' };
  mockPins = [{ id: 'PHUK-1', title: 'Star Badge', imageUrl: 'https://img.test/current.jpg' }];
  mockIsAdmin = false;
  fetchMock.mockImplementation((url: string) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(url.endsWith('/pin-and-pop')
      ? { pinAndPop: { externalId: '123', imageUrl: 'https://pinandpop.test/123.jpg', pageUrl: 'https://pinandpop.com/pins/123' } }
      : url.endsWith('/preview')
      ? { previewBase64: 'clean', draftPath: 'u/drafts/1.jpg' }
      : { image: { id: 'img-1' } }),
  }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

const pinAndPopCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/pin-and-pop'));

describe('Pin & Pop reference on Add a Photo', () => {
  it('shows an admin the Pin & Pop image before they take a photo', async () => {
    mockIsAdmin = true;
    await render(<ContributeImageScreen />);
    await waitFor(() => expect(screen.getByTestId('pin-and-pop-reference')).toBeTruthy());
    expect(String(pinAndPopCalls()[0][0])).toMatch(/\/admin\/pins\/PHUK-1\/pin-and-pop$/);
    expect(screen.getByText(/Pin & Pop #123/)).toBeTruthy();
  });

  it('puts it next to the cleaned photo on the confirm step', async () => {
    mockIsAdmin = true;
    await render(<ContributeImageScreen />);
    await waitFor(() => expect(screen.getByTestId('pin-and-pop-reference')).toBeTruthy());
    await fireEvent(screen.getAllByRole('switch')[0], 'valueChange', true);
    await fireEvent.press(screen.getByText('Take photo'));
    await shootPinCamera();
    await waitFor(() => expect(screen.getByTestId('pin-and-pop-compare')).toBeTruthy());
    expect(screen.getByText('Your photo')).toBeTruthy();
  });

  it('never asks for it, or shows it, for a collector', async () => {
    await render(<ContributeImageScreen />);
    expect(pinAndPopCalls()).toHaveLength(0);
    expect(screen.queryByTestId('pin-and-pop-reference')).toBeNull();
  });

  it('carries on without it when the pin has no Pin & Pop link', async () => {
    mockIsAdmin = true;
    fetchMock.mockImplementation((url: string) => Promise.resolve({
      ok: true,
      json: () => Promise.resolve(url.endsWith('/pin-and-pop') ? { pinAndPop: null } : {}),
    }));
    await render(<ContributeImageScreen />);
    await waitFor(() => expect(pinAndPopCalls()).toHaveLength(1));
    expect(screen.queryByTestId('pin-and-pop-reference')).toBeNull();
    expect(screen.getByText('Take photo')).toBeTruthy();
  });
});

beforeEach(() => saveAiPhotoConsent(null));
