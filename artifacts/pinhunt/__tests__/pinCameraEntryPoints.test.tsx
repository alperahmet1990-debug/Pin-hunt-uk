/**
 * #989: every screen that photographs one pin opens PinHunt's full-screen pin
 * camera (FullScreenCamera, #392), not the system camera. Here: Edit
 * submission, the admin pin editor and Image backfill. Add a pin is covered in
 * suggestPinFlow.test.tsx, Contribute a photo in contributeFromScan.test.tsx.
 */
import React from 'react';
import { Platform } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import EditSubmissionScreen from '../app/edit-submission/[id]';
import AdminPinEditorScreen from '../app/admin/pin/[id]';
import ImageBackfillScreen from '../app/admin/image-backfill';
import { RIGHTS_TEXT } from '@/components/RightsCheck';
import { chooseLibraryInPinCamera, choosePhotoWithoutCamera, closePinCamera, layoutPinCamera, shootPinCamera } from './helpers/pinCamera';

jest.setTimeout(30_000);

let mockParams: Record<string, string> = {};
let mockSupabaseConfigured = false;
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ replace: jest.fn(), back: jest.fn(), push: jest.fn() }),
}));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/lib/supabase', () => ({
  get isSupabaseConfigured() { return mockSupabaseConfigured; },
  supabase: { storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: 'https://signed.test/front.jpg' } }) }) } },
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'token', user: { id: 'admin-1' } } }) }));
jest.mock('@/utils/cataloguePhoto', () => ({ uploadCataloguePhoto: jest.fn() }));
// The camera crops its shot to the frame; the screens then compress it as before.
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(() => Promise.resolve({ uri: 'file:///cropped.jpg', width: 2000, height: 2000 })),
  SaveFormat: { JPEG: 'jpeg' },
}));
const mockPick = jest.fn();
const mockCompress = jest.fn();
jest.mock('@/utils/submissionImage', () => ({
  pickSubmissionImage: (...a: unknown[]) => mockPick(...a),
  compressSubmissionImage: (...a: unknown[]) => mockCompress(...a),
}));
jest.mock('expo-image-picker', () => ({
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));

const mockSubmissionRepo = {
  getPinSubmission: jest.fn(),
  updatePinSubmission: jest.fn(async () => undefined),
  uploadSubmissionFrontImage: jest.fn(async () => undefined),
  uploadSubmissionBackImage: jest.fn(async () => undefined),
  submitPinForReview: jest.fn(async () => undefined),
};
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: mockSubmissionRepo }) }));

const mockBackfillPin = {
  id: 'PHUK-7', title: 'Lantern Rapunzel', brand: 'Disney', collection: 'Tangled',
  imageUrl: undefined, backImageUrl: undefined, needsFrontImage: true, needsBackImage: true,
};
jest.mock('@workspace/pin-repository', () => ({
  ...jest.requireActual('@workspace/pin-repository'),
  createSupabasePinRepository: () => ({ searchPins: async () => [mockBackfillPin] }),
  createSupabaseUserRepository: () => ({ getPinSubmission: async () => null }),
}));

const SHOT = { uri: 'file:///small.jpg', width: 1400, height: 1400, base64: 'c2hvdA==' };
const LIBRARY = { uri: 'file:///library.jpg', width: 800, height: 800, base64: 'bGli' };
const camera = () => jest.requireMock('expo-image-picker') as { launchCameraAsync: jest.Mock; requestCameraPermissionsAsync: jest.Mock };
const g = globalThis as { __cameraPermission?: unknown };

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockSupabaseConfigured = false;
  mockPick.mockResolvedValue(LIBRARY);
  mockCompress.mockResolvedValue(SHOT);
  mockSubmissionRepo.getPinSubmission.mockResolvedValue({
    id: 'sub-1', status: 'needs_changes', proposedName: 'Castle Fireworks', brand: 'Disney',
    characterNames: null, seriesName: null, releaseLocation: null, releaseYear: null,
    editionType: 'unknown', editionSize: null, facNumber: null, sku: null, notes: null,
    frontImagePath: 'user-1/sub-1/front.jpg', backImagePath: null, reviewerNotes: null,
  });
});
afterEach(() => { delete g.__cameraPermission; });

/** An image on screen showing this local file. */
const showsImage = (uri: string) =>
  screen.container.queryAll(n => (n.props as { source?: { uri?: string } }).source?.uri === uri).length;

/** Neither the system camera nor its permission prompt was used. */
function expectNoSystemCamera() {
  expect(camera().launchCameraAsync).not.toHaveBeenCalled();
  expect(camera().requestCameraPermissionsAsync).not.toHaveBeenCalled();
  expect(mockPick).not.toHaveBeenCalledWith('camera');
}

describe('Edit submission (#989)', () => {
  beforeEach(() => { mockParams = { id: 'sub-1' }; });

  async function open() {
    await render(<EditSubmissionScreen />);
    await screen.findByDisplayValue('Castle Fireworks');
  }

  it('"Retake" opens the pin camera; the cropped front shot is compressed and uploaded', async () => {
    await open();
    await fireEvent.press(screen.getByText('Retake'));
    await layoutPinCamera();
    expect(screen.getByText('Front of the pin, fill the frame')).toBeTruthy();
    await shootPinCamera();
    await waitFor(() => expect(mockCompress).toHaveBeenCalledWith('file:///cropped.jpg', 2000, 2000));
    expect(screen.queryByTestId('full-screen-camera')).toBeNull();
    expectNoSystemCamera();
    // Same path as before: the rights tick, then the upload.
    await fireEvent.press(await screen.findByLabelText(RIGHTS_TEXT));
    await fireEvent.press(screen.getByText('Submit for Review'));
    await waitFor(() => expect(mockSubmissionRepo.uploadSubmissionFrontImage).toHaveBeenCalledWith('sub-1', SHOT.base64));
  });

  it('"Take Photo" for the back opens the pin camera with the back coach line', async () => {
    await open();
    await fireEvent.press(screen.getByText('Take Photo'));
    await layoutPinCamera();
    expect(screen.getByText('Back of the pin, fill the frame')).toBeTruthy();
    await shootPinCamera();
    await fireEvent.press(await screen.findByLabelText(RIGHTS_TEXT));
    await fireEvent.press(screen.getByText('Submit for Review'));
    await waitFor(() => expect(mockSubmissionRepo.uploadSubmissionBackImage).toHaveBeenCalledWith('sub-1', SHOT.base64));
    expectNoSystemCamera();
  });

  it('the camera\'s library button picks from the library; closing it changes nothing', async () => {
    await open();
    await fireEvent.press(screen.getByText('Retake'));
    await closePinCamera();
    expect(screen.queryByLabelText(RIGHTS_TEXT)).toBeNull();
    expect(mockPick).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByText('Retake'));
    await chooseLibraryInPinCamera();
    await waitFor(() => expect(mockPick).toHaveBeenCalledWith('library'));
    expect(await screen.findByLabelText(RIGHTS_TEXT)).toBeTruthy();
    expect(mockCompress).not.toHaveBeenCalled();
  });

  it('the Library button still opens the library directly', async () => {
    await open();
    await fireEvent.press(screen.getAllByText('Library')[0]);
    await waitFor(() => expect(mockPick).toHaveBeenCalledWith('library'));
    expect(screen.queryByTestId('full-screen-camera')).toBeNull();
  });

  it('with camera access refused, the camera still offers the library', async () => {
    g.__cameraPermission = { granted: false, canAskAgain: false };
    await open();
    await fireEvent.press(screen.getByText('Retake'));
    expect(await screen.findByRole('header', { name: 'Camera is off for PinHunt' })).toBeTruthy();
    await choosePhotoWithoutCamera();
    await waitFor(() => expect(mockPick).toHaveBeenCalledWith('library'));
    expectNoSystemCamera();
  });
});

describe('Admin pin editor (#989)', () => {
  beforeEach(() => { mockParams = { id: 'new' }; });

  it('"Camera" for the front image opens the pin camera and shows the cropped shot', async () => {
    await render(<AdminPinEditorScreen />);
    await fireEvent.press((await screen.findAllByText('Camera'))[0]);
    await layoutPinCamera();
    expect(screen.getByText('Front of the pin, fill the frame')).toBeTruthy();
    await shootPinCamera();
    await waitFor(() => expect(showsImage(SHOT.uri)).toBe(1));
    expect(mockCompress).toHaveBeenCalledWith('file:///cropped.jpg', 2000, 2000);
    expect(screen.queryByTestId('full-screen-camera')).toBeNull();
    expectNoSystemCamera();
  });

  it('"Camera" for the back image uses the back coach line', async () => {
    await render(<AdminPinEditorScreen />);
    await fireEvent.press((await screen.findAllByText('Camera'))[1]);
    await layoutPinCamera();
    expect(screen.getByText('Back of the pin, fill the frame')).toBeTruthy();
    await shootPinCamera();
    await waitFor(() => expect(showsImage(SHOT.uri)).toBe(1));
  });

  it('library from the camera, cancel, and the Library button still work', async () => {
    await render(<AdminPinEditorScreen />);
    await fireEvent.press((await screen.findAllByText('Camera'))[0]);
    await closePinCamera();
    expect(showsImage(SHOT.uri)).toBe(0);
    expect(mockPick).not.toHaveBeenCalled();

    await fireEvent.press(screen.getAllByText('Camera')[0]);
    await chooseLibraryInPinCamera();
    await waitFor(() => expect(showsImage(LIBRARY.uri)).toBe(1));
    expect(mockPick).toHaveBeenLastCalledWith('library');

    await fireEvent.press(screen.getAllByText('Library')[1]);
    await waitFor(() => expect(showsImage(LIBRARY.uri)).toBe(2));
    expectNoSystemCamera();
  });
});

describe('Image backfill (#989)', () => {
  beforeEach(() => { mockSupabaseConfigured = true; });

  async function openPin() {
    await render(<ImageBackfillScreen />);
    await fireEvent.press(await screen.findByText('Lantern Rapunzel'));
    return screen.findAllByText('Camera');
  }

  it('"Camera" in the pin sheet opens the pin camera and shows the cropped shot', async () => {
    const [front] = await openPin();
    await fireEvent.press(front);
    await layoutPinCamera();
    expect(screen.getByText('Front of the pin, fill the frame')).toBeTruthy();
    await shootPinCamera();
    await waitFor(() => expect(showsImage(SHOT.uri)).toBe(1));
    expect(mockCompress).toHaveBeenCalledWith('file:///cropped.jpg', 2000, 2000);
    expectNoSystemCamera();
  });

  it('the back image uses the back coach line', async () => {
    const buttons = await openPin();
    await fireEvent.press(buttons[1]);
    await layoutPinCamera();
    expect(screen.getByText('Back of the pin, fill the frame')).toBeTruthy();
  });

  it('library from the camera and cancel still work', async () => {
    const [front] = await openPin();
    await fireEvent.press(front);
    await closePinCamera();
    expect(mockPick).not.toHaveBeenCalled();
    expect(showsImage(SHOT.uri)).toBe(0);

    await fireEvent.press(screen.getAllByText('Camera')[0]);
    await chooseLibraryInPinCamera();
    await waitFor(() => expect(showsImage(LIBRARY.uri)).toBe(1));
    expect(mockPick).toHaveBeenCalledWith('library');
    expectNoSystemCamera();
  });
});

describe('web keeps the photo picker (#989)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('the camera button opens the picker, with no pin camera', async () => {
    jest.replaceProperty(Platform, 'OS', 'web');
    mockParams = { id: 'new' };
    await render(<AdminPinEditorScreen />);
    await fireEvent.press((await screen.findAllByText('Choose'))[0]);
    // pickSubmissionImage opens the browser's photo picker for 'camera' on web.
    await waitFor(() => expect(mockPick).toHaveBeenCalledWith('camera'));
    expect(screen.queryByTestId('full-screen-camera')).toBeNull();
    expect(mockCompress).not.toHaveBeenCalled();
  });
});
