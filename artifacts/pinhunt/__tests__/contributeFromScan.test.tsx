import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import ContributeImageScreen from '../app/contribute-image/[pinId]';
import { saveAiPhotoConsent } from '../utils/aiPhotoConsent';
import { clearScanPhotoForContribution, getScanPhotoForContribution, setScanPhotoForContribution } from '../utils/scanPhotoHandoff';
import { chooseLibraryInPinCamera, choosePhotoWithoutCamera, closePinCamera, layoutPinCamera, shootPinCamera } from './helpers/pinCamera';

// Scan → "Add your photo": the scan photo is the starting image, the
// collector can still take a new one, and admins are reviewed by default.
const mockBack = jest.fn();
const mockReplace = jest.fn();
let mockParams: Record<string, string> = {};
let mockIsAdmin = false;

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: mockBack, replace: mockReplace, canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
  Stack: { Screen: () => null },
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token', user: { id: 'user-1' } } }) }));
jest.mock('@/context/PinCatalogueContext', () => ({
  usePinCatalogue: () => ({ pins: [{ id: 'PHUK-2', title: 'Dumbo Blue Sky' }], ensurePins: jest.fn() }),
}));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {} }) }));
jest.mock('@/hooks/useMyAccess', () => ({ useMyAccess: () => ({ isAdmin: mockIsAdmin }) }));
jest.mock('@/hooks/useCatalogueCoverage', () => ({
  findNextContributionTarget: () => undefined,
  getCachedCoverage: () => undefined,
  markCoveragePending: jest.fn(),
  markCoveragePublished: jest.fn(),
}));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  launchCameraAsync: jest.fn(() => Promise.resolve({ canceled: false, assets: [{ base64: 'new64', mimeType: 'image/jpeg' }] })),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: false, assets: [{ base64: 'new64', mimeType: 'image/jpeg' }] })),
}));
// The pin camera crops its shot, then the screen encodes it (#989).
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn((_uri: string, _actions: unknown[], opts?: { base64?: boolean }) =>
    Promise.resolve({ uri: 'file:///cropped.jpg', width: 2000, height: 2000, ...(opts?.base64 ? { base64: 'cam64' } : {}) })),
  SaveFormat: { JPEG: 'jpeg' },
}));

const fetchMock = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  saveAiPhotoConsent(null);
  mockParams = { pinId: 'PHUK-2', from: 'scan' };
  mockIsAdmin = false;
  setScanPhotoForContribution({ pinId: 'PHUK-2', userId: 'user-1', uri: 'file:///scan.jpg', base64: 'scan64', mimeType: 'image/jpeg' });
  fetchMock.mockImplementation((url: string) => Promise.resolve({
    ok: true,
    json: () => Promise.resolve(url.endsWith('/preview')
      ? { previewBase64: 'clean', draftPath: 'u/drafts/1.jpg' }
      : { image: { id: 'img-1' }, autoApproved: false }),
  }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => clearScanPhotoForContribution());

const bodyOf = (suffix: string) => {
  const call = fetchMock.mock.calls.find(([url]) => String(url).endsWith(suffix));
  return call ? JSON.parse(call[1].body) : null;
};

async function consent() {
  await fireEvent(screen.getByRole('switch'), 'valueChange', true);
}

describe('Add your photo from a scan', () => {
  it('offers the scan photo as the starting image', async () => {
    await render(<ContributeImageScreen />);
    expect(screen.getByText('We don’t have a photo of this pin yet')).toBeTruthy();
    expect(screen.getByLabelText('Your scan photo')).toBeTruthy();
    expect(screen.getByText('Use this photo')).toBeTruthy();
    expect(screen.getByText('New photo')).toBeTruthy();
  }, 20_000);

  it('"Use this photo" cleans the scan photo without opening the camera', async () => {
    await render(<ContributeImageScreen />);
    await consent();
    await fireEvent.press(screen.getByText('Use this photo'));
    await waitFor(() => expect(bodyOf('/contribute/preview')).toMatchObject({ pinId: 'PHUK-2', imageBase64: 'scan64', keepOriginalNoticeShown: true }));
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    await screen.findByText('Happy with this?');
  });

  it('"New photo" uses a new shot from the pin camera instead', async () => {
    await render(<ContributeImageScreen />);
    await consent();
    await fireEvent.press(screen.getByText('New photo'));
    await shootPinCamera();
    await waitFor(() => expect(bodyOf('/contribute/preview')).toMatchObject({ imageBase64: 'cam64', mimeType: 'image/jpeg' }));
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  });

  it('needs the rights consent first', async () => {
    await render(<ContributeImageScreen />);
    await fireEvent.press(screen.getByText('Use this photo'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('without a scan photo for this pin it falls back to Take Photo', async () => {
    clearScanPhotoForContribution();
    await render(<ContributeImageScreen />);
    expect(screen.queryByText('Use this photo')).toBeNull();
    expect(screen.getByText('Take photo')).toBeTruthy();
  });

  it('never offers a scan photo taken by a different signed-in user', async () => {
    setScanPhotoForContribution({ pinId: 'PHUK-2', userId: 'someone-else', uri: 'file:///theirs.jpg', base64: 'theirs64', mimeType: 'image/jpeg' });
    await render(<ContributeImageScreen />);
    expect(screen.queryByLabelText('Your scan photo')).toBeNull();
    expect(screen.queryByText('Use this photo')).toBeNull();
  });

  it('says the original is kept privately for moderators', async () => {
    await render(<ContributeImageScreen />);
    expect(screen.getByTestId('original-notice')).toBeTruthy();
    expect(screen.getByText(/We keep your original privately, without location or camera details/)).toBeTruthy();
  });

  it('forgets the scan photo once the photo is submitted', async () => {
    await render(<ContributeImageScreen />);
    await consent();
    await fireEvent.press(screen.getByText('Use this photo'));
    await fireEvent.press(await screen.findByText('Submit Photo'));
    await screen.findByText(/Your photo is being reviewed/);
    expect(getScanPhotoForContribution('PHUK-2', 'user-1')).toBeNull();
  });

  it('goes back to the scan result when done', async () => {
    await render(<ContributeImageScreen />);
    await fireEvent.press(screen.getByText('Maybe later'));
    expect(mockBack).toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe('Admin contributions are reviewed by default', () => {
  async function toConfirm() {
    await render(<ContributeImageScreen />);
    await consent();
    await fireEvent.press(screen.getByText('Use this photo'));
    await screen.findByText('Happy with this?');
  }

  it('an admin is told their photo goes to the review queue', async () => {
    mockIsAdmin = true;
    await render(<ContributeImageScreen />);
    // main's wording, word for word (#938 shortened the rest of the text, not this).
    expect(screen.getByText(
      /As an admin, your photo goes to the review queue too, so you can check it against the Pin & Pop image before it goes live\. You can choose to publish it straight away on the next step\./,
    )).toBeTruthy();
  });

  it('an admin submits for review unless they switch on Publish now', async () => {
    mockIsAdmin = true;
    await toConfirm();
    await fireEvent.press(screen.getByText('Submit Photo'));
    await waitFor(() => expect(bodyOf('/pin-images/contribute')).not.toBeNull());
    expect(bodyOf('/pin-images/contribute').publishNow).toBeUndefined();
    await screen.findByText(/Your photo is being reviewed/);
  });

  it('an admin can choose to publish now', async () => {
    mockIsAdmin = true;
    await toConfirm();
    await fireEvent(screen.getByLabelText('Publish now, skip review'), 'valueChange', true);
    await fireEvent.press(screen.getByText('Submit Photo'));
    await waitFor(() => expect(bodyOf('/pin-images/contribute')).toMatchObject({ publishNow: true }));
  });

  it('a collector never sees Publish now', async () => {
    await toConfirm();
    expect(screen.queryByTestId('publish-now-row')).toBeNull();
  });
});

describe('Take a photo or upload one (#938)', () => {
  beforeEach(() => {
    clearScanPhotoForContribution();
    (ImagePicker.launchCameraAsync as jest.Mock).mockClear();
    (ImagePicker.launchImageLibraryAsync as jest.Mock).mockClear();
  });
  afterEach(() => jest.restoreAllMocks());

  it('"Upload" (choose-photo) opens the photo library, not the camera', async () => {
    await render(<ContributeImageScreen />);
    await consent();
    await fireEvent.press(screen.getByTestId('choose-photo'));
    await waitFor(() => expect(bodyOf('/contribute/preview')).toMatchObject({ imageBase64: 'new64', keepOriginalNoticeShown: true }));
    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledTimes(1);
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  });

  it('"Take photo" (take-photo) opens the PinHunt pin camera, not the system camera or the library (#989)', async () => {
    await render(<ContributeImageScreen />);
    await consent();
    await fireEvent.press(screen.getByTestId('take-photo'));
    await layoutPinCamera();
    expect(screen.getByText('Front of the pin, fill the frame')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    await shootPinCamera();
    // The shot comes back cropped to the frame; it's only encoded, not cropped again.
    await waitFor(() => expect(bodyOf('/contribute/preview')).toMatchObject({ imageBase64: 'cam64', mimeType: 'image/jpeg' }));
    const { manipulateAsync } = jest.requireMock('expo-image-manipulator');
    expect(manipulateAsync).toHaveBeenLastCalledWith('file:///cropped.jpg', [], expect.objectContaining({ base64: true }));
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(ImagePicker.requestCameraPermissionsAsync).not.toHaveBeenCalled();
    await screen.findByText('Happy with this?');
  });

  it('the camera\'s library button opens the photo library once the camera has gone (#989)', async () => {
    await render(<ContributeImageScreen />);
    await consent();
    await fireEvent.press(screen.getByTestId('take-photo'));
    await chooseLibraryInPinCamera();
    await waitFor(() => expect(bodyOf('/contribute/preview')).toMatchObject({ imageBase64: 'new64' }));
    expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(expect.objectContaining({ allowsEditing: true, aspect: [1, 1], base64: true }));
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  });

  it('closing the camera sends nothing and keeps the photo step (#989)', async () => {
    await render(<ContributeImageScreen />);
    await consent();
    await fireEvent.press(screen.getByTestId('take-photo'));
    await closePinCamera();
    expect(screen.queryByTestId('full-screen-camera')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(screen.getByTestId('take-photo')).toBeTruthy();
  });

  it('with camera access refused, the camera explains and still offers the library (#989)', async () => {
    (globalThis as { __cameraPermission?: unknown }).__cameraPermission = { granted: false, canAskAgain: false };
    try {
      await render(<ContributeImageScreen />);
      await consent();
      await fireEvent.press(screen.getByTestId('take-photo'));
      expect(await screen.findByRole('header', { name: 'Camera is off for PinHunt' })).toBeTruthy();
      await choosePhotoWithoutCamera();
      await waitFor(() => expect(bodyOf('/contribute/preview')).toMatchObject({ imageBase64: 'new64' }));
    } finally {
      delete (globalThis as { __cameraPermission?: unknown }).__cameraPermission;
    }
  });

  it('neither opens anything before the rights consent', async () => {
    await render(<ContributeImageScreen />);
    await fireEvent.press(screen.getByTestId('choose-photo'));
    await fireEvent.press(screen.getByTestId('take-photo'));
    expect(ImagePicker.launchImageLibraryAsync).not.toHaveBeenCalled();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  });

  it('on web there is no camera button, only "Upload a photo"', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    await render(<ContributeImageScreen />);
    expect(screen.queryByTestId('take-photo')).toBeNull();
    expect(screen.getByTestId('choose-photo')).toBeTruthy();
    expect(screen.getByText('Upload a photo')).toBeTruthy();
  });

  it('shows the original-photo notice without a scan photo too', async () => {
    await render(<ContributeImageScreen />);
    expect(screen.getByTestId('original-notice')).toBeTruthy();
  });
});
