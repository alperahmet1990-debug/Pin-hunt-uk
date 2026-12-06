import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import ScanScreen from '../app/(tabs)/scan';
import { saveAiPhotoConsent } from '../utils/aiPhotoConsent';
import { getScanPhotoForContribution } from '../utils/scanPhotoHandoff';

// UX-005 (#112): from photo to "That's it" without leaving the scan screen.
// The first test pays the scan screen's cold start, which can pass 5 s on a
// busy CI runner (seen on #270); the same allowance as collectionSelectMode.
jest.setTimeout(20_000);
const mockPush = jest.fn();
let mockQuickAddPin: { id: string } | null = null;
let mockFocusEffect: (() => (() => void) | void) | undefined;
let mockOnAdded: ((pinId: string, status: string) => void) | undefined;
const mockPins = [
  { id: 'p1', title: 'Castle Fireworks', collection: 'Park Icons', imageUrl: 'https://example.test/p1.jpg' },
  { id: 'p2', title: 'Dumbo Blue Sky', collection: 'Park Icons' },
];
const mockIdentify = jest.fn();

jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockPush, back: jest.fn() }), useFocusEffect: (cb: () => (() => void) | void) => { mockFocusEffect = cb; } }));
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

beforeEach(() => {
  jest.clearAllMocks();
  mockQuickAddPin = null;
  mockIdentify.mockResolvedValue({
    matches: [
      { pinId: 'p2', confidence: 81, reasoning: 'Blue sky and ears' },
      { pinId: 'p1', confidence: 55, reasoning: 'Castle' },
    ],
    imageInsights: null,
    scanId: 'scan-1',
  });
});

async function scanToResult() {
  await render(<ScanScreen />);
  // UX-008a (#115): picking the photo starts identification, no Identify tap.
  await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
  await screen.findByRole('header', { name: 'Is this your pin?' }, { timeout: 3000 });
}

describe('Scan result (UX-005)', () => {
  it("\"That's it\" opens the add sheet in place for the best match", async () => {
    await scanToResult();
    expect(screen.getByText('Dumbo Blue Sky')).toBeTruthy();
    expect(screen.queryByText(/81%/)).toBeNull();
    // The comparison shows the photo, so the big viewfinder steps aside…
    expect(screen.queryByText('Looking at your pin…')).toBeNull();
    expect(screen.getAllByLabelText('Your photo')).toHaveLength(1);
    // …and a new scan is one tap away.
    expect(screen.getByRole('button', { name: 'Scan another pin' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: "That's it" }));
    await waitFor(() => expect(mockQuickAddPin?.id).toBe('p2'));
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('after adding, "Scan next pin" leads and counts the pins added this session (UX-061)', async () => {
    const picker = jest.requireMock('expo-image-picker');
    await scanToResult();
    expect(screen.queryByRole('button', { name: 'Scan next pin' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: "That's it" }));
    await act(async () => { mockOnAdded?.('p2', 'owned'); });
    expect(screen.getByRole('button', { name: 'Scan next pin' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Scan another pin' })).toBeNull();
    expect(screen.getByText('1 pin added this session')).toBeTruthy();
    // Changing the same pin's list doesn't count it twice.
    await act(async () => { mockOnAdded?.('p2', 'for_trade'); });
    expect(screen.getByText('1 pin added this session')).toBeTruthy();

    // Scan next goes straight back to the live camera (UX-009, #117), whose
    // shutter starts the next scan; the new result starts with the plain
    // "Scan another pin" again.
    await fireEvent.press(screen.getByRole('button', { name: 'Scan next pin' }));
    expect(await screen.findByRole('button', { name: 'Take photo' })).toBeTruthy();
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Take photo' }));
    await screen.findByRole('header', { name: 'Is this your pin?' }, { timeout: 3000 });
    expect(screen.getByRole('button', { name: 'Scan another pin' })).toBeTruthy();

    await act(async () => { mockOnAdded?.('p1', 'wanted'); });
    expect(screen.getByText('2 pins added this session')).toBeTruthy();

    // Leaving the scan screen (blur runs the focus effect's cleanup) ends the
    // session and clears the last scan (#354).
    await act(async () => { const cleanup = mockFocusEffect?.(); if (typeof cleanup === 'function') cleanup(); });
    expect(screen.queryByText(/added this session/)).toBeNull();
    expect(screen.queryByRole('header', { name: 'Is this your pin?' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Take photo' })).toBeTruthy();
  });

  it('"Start again" clears the result and returns to the camera (#354)', async () => {
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: 'Start again' }));
    expect(screen.queryByRole('header', { name: 'Is this your pin?' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Take photo' })).toBeTruthy();
  });

  it('a quick look at Pin detail keeps the result for when you come back (#354)', async () => {
    await scanToResult();
    // The screen is focused; opening the pin then blurs it.
    let cleanup: (() => void) | void;
    await act(async () => { cleanup = mockFocusEffect?.(); });
    await fireEvent.press(screen.getByRole('button', { name: 'Dumbo Blue Sky. Open pin details' }));
    await act(async () => { if (typeof cleanup === 'function') cleanup(); });
    expect(screen.getByRole('header', { name: 'Is this your pin?' })).toBeTruthy();
  });

  it('sends the shrunk JPEG, not the original photo (UX-050)', async () => {
    await scanToResult();
    expect(mockIdentify).toHaveBeenCalledWith('small', 'image/jpeg', undefined, { checkSeveralPins: true });
  });

  it('tapping a match with no catalogue photo still opens Pin detail', async () => {
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: 'Dumbo Blue Sky. Open pin details' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/pin/[id]', params: { id: 'p2' } });
    expect(mockPush).not.toHaveBeenCalledWith(expect.objectContaining({ pathname: '/contribute-image/[pinId]' }));
  });

  // Reverses the earlier "a scan never routes into contribution" decision.
  it('"Add your photo" on a match with no catalogue photo goes straight to the photo step with the scan photo', async () => {
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: 'Add your photo' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/contribute-image/[pinId]', params: { pinId: 'p2', from: 'scan' } });
    expect(getScanPhotoForContribution('p2', undefined)).toMatchObject({ pinId: 'p2', base64: 'small', mimeType: 'image/jpeg' });
    // Choosing it confirms the match for the scan's accuracy record.
    expect(mockRecordOutcome).toHaveBeenCalledWith('scan-1', 'p2', undefined);
  });

  it('does not offer "Add your photo" when the match already has a catalogue photo', async () => {
    mockIdentify.mockResolvedValue({
      matches: [{ pinId: 'p1', confidence: 90, reasoning: 'Castle' }],
      imageInsights: null,
      scanId: 'scan-2',
    });
    await scanToResult();
    expect(screen.getByText('Castle Fireworks')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add your photo' })).toBeNull();
  });

  it('"None of these" keeps the photo and shows the recovery options', async () => {
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    await act(async () => { await fireEvent.press(screen.getByRole('button', { name: 'None of these' })); });
    expect(await screen.findByText('Not the right pin?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'None of these' })).toBeNull();
  });

  it('says "Not sure" when the server\'s picture check confirmed none of the matches', async () => {
    mockIdentify.mockResolvedValueOnce({
      matches: [{ pinId: 'p2', confidence: 60, reasoning: 'Blue sky' }, { pinId: 'p1', confidence: 50, reasoning: 'Maybe' }],
      imageInsights: null, notSure: true,
    });
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    expect(await screen.findByRole('header', { name: 'Not sure. Is it one of these?' }, { timeout: 3000 })).toBeTruthy();
  });

  it('a single match: "Not it" opens the options straight away', async () => {
    mockIdentify.mockResolvedValueOnce({ matches: [{ pinId: 'p2', confidence: 81, reasoning: 'Blue sky' }], imageInsights: null });
    await scanToResult();
    await act(async () => { await fireEvent.press(screen.getByRole('button', { name: 'Not it' })); });
    expect(await screen.findByText('Not the right pin?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add this pin' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'None of these' })).toBeNull();
  });

  it('"Add this pin" hands over the photo, characters and the scan\'s guesses (UX-011)', async () => {
    mockIdentify.mockResolvedValueOnce({
      matches: [
        { pinId: 'p2', confidence: 81, reasoning: 'Blue sky and ears' },
        { pinId: 'p1', confidence: 55, reasoning: 'Castle' },
      ],
      imageInsights: { characters: ['Dumbo'], keywords: [], textOnPin: 'Happy 30th', logos: ['Disneyland Paris'], webGuesses: [] },
    });
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    await act(async () => { await fireEvent.press(screen.getByRole('button', { name: 'None of these' })); });
    await fireEvent.press(await screen.findByRole('button', { name: /Add this pin/ }));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/add-pin',
      params: { frontUri: 'file:///photo.jpg', characters: 'Dumbo', nameHint: 'Happy 30th', brandHint: 'Disneyland Paris', setHint: 'Park Icons' },
    });
  });

  it('no match leads with "Add this pin", with search and retake as the way round', async () => {
    mockIdentify.mockResolvedValueOnce({ matches: [], imageInsights: null });
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    expect(await screen.findByRole('header', { name: 'Not in our catalogue yet' }, { timeout: 3000 })).toBeTruthy();
    // Not an error, and identifying the same photo again won't help.
    expect(screen.queryByRole('button', { name: 'Identify Pin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Search by name' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Search the catalogue' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retake the photo' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Add this pin' }));
    expect(mockPush).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/add-pin', params: expect.objectContaining({ frontUri: 'file:///photo.jpg' }) }));
  });

  it('a failed identify says what went wrong in plain words, never the raw error (UX-046)', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockIdentify.mockRejectedValueOnce(new TypeError('Network request failed'));
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    expect(await screen.findByRole('alert', { name: "You're offline. Check your connection and try again." })).toBeTruthy();
    expect(screen.queryByText(/Network request failed/)).toBeNull();
    // One Try again and one Retake: no second Identify Pin (#672).
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Retake' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Identify Pin' })).toBeNull();
    // The error's own secondary action is the only Search by name (no second one underneath).
    expect(screen.getAllByRole('button', { name: 'Search by name' })).toHaveLength(1);
    // Try again re-runs the identify with the same photo.
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('header', { name: 'Is this your pin?' });
    expect(mockIdentify).toHaveBeenCalledTimes(2);
  });
});

describe('Several pins in one photo', () => {
  const ANYWAY = "It's one pin, identify anyway, Dangles, a slider or several characters";
  const several = { matches: [], imageInsights: null, scanId: null, notSure: false, severalPins: true, pinCount: 6 };

  it('asks for one pin at a time instead of showing a match', async () => {
    mockIdentify.mockResolvedValueOnce(several);
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    expect(await screen.findByRole('header', { name: 'This looks like several pins' }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText(/We can see about 6 pins/)).toBeTruthy();
    // No match, no "Not in our catalogue", no second Identify row.
    expect(screen.queryByRole('header', { name: 'Is this your pin?' })).toBeNull();
    expect(screen.queryByRole('header', { name: 'Not in our catalogue yet' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Identify Pin' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Take a photo of one pin' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Search by name' })).toHaveLength(1);
    // The first scan asks the server to check for several pins.
    expect(mockIdentify.mock.calls[0][3]).toEqual({ checkSeveralPins: true });
  });

  it('"identify anyway" scans the same photo without the check and shows the match', async () => {
    mockIdentify.mockResolvedValueOnce(several);
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    await screen.findByRole('header', { name: 'This looks like several pins' }, { timeout: 3000 });
    await fireEvent.press(screen.getByRole('button', { name: ANYWAY }));
    expect(await screen.findByRole('header', { name: 'Is this your pin?' }, { timeout: 3000 })).toBeTruthy();
    expect(mockIdentify).toHaveBeenCalledTimes(2);
    expect(mockIdentify.mock.calls[1][0]).toBe(mockIdentify.mock.calls[0][0]);
    expect(mockIdentify.mock.calls[1][3]).toEqual({ checkSeveralPins: false });
    expect(screen.queryByRole('header', { name: 'This looks like several pins' })).toBeNull();
  });

  it('Try again after a failed "identify anyway" keeps the one-pin choice', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    mockIdentify
      .mockResolvedValueOnce(several)
      .mockRejectedValueOnce(new TypeError('Network request failed'));
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    await screen.findByRole('header', { name: 'This looks like several pins' }, { timeout: 3000 });
    await fireEvent.press(screen.getByRole('button', { name: ANYWAY }));
    await screen.findByRole('button', { name: 'Try again' }, { timeout: 3000 });
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('header', { name: 'Is this your pin?' }, { timeout: 3000 });
    expect(mockIdentify.mock.calls[2][3]).toEqual({ checkSeveralPins: false });
  });

  it('says "several pins" without a number when the server gives none', async () => {
    mockIdentify.mockResolvedValueOnce({ ...several, pinCount: null });
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    await screen.findByRole('header', { name: 'This looks like several pins' }, { timeout: 3000 });
    expect(screen.queryByText(/We can see about/)).toBeNull();
  });
});

describe('Scan limits (WP3)', () => {
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it("today's limit says so, with Search instead and no retry", async () => {
    mockIdentify.mockRejectedValueOnce(Object.assign(
      new Error("You've reached today's limit for photo identification. You can still add the pin without it."),
      { status: 429, capReached: true },
    ));
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    expect(await screen.findByRole('alert', {
      name: "You've reached today's scan limit. You've reached today's limit for photo identification. You can still add the pin without it.",
    })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Identify Pin' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retake' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Search by name' })).toBeTruthy();
  });

  it('the cooldown offers Try again only once it has passed', async () => {
    mockIdentify.mockRejectedValueOnce(Object.assign(
      new Error('One moment — please wait a few seconds between scans.'),
      { status: 429, retryAfterMs: 1500 },
    ));
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    await screen.findByRole('alert', { name: 'Ready again in a few seconds. One moment — please wait a few seconds between scans.' });
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Identify Pin' })).toBeNull();
    expect(await screen.findByRole('button', { name: 'Try again' }, { timeout: 4000 })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Identify Pin' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('header', { name: 'Is this your pin?' });
    expect(mockIdentify).toHaveBeenCalledTimes(2);
  });

  it('a photo that is too large asks for a retake, not a retry', async () => {
    mockIdentify.mockRejectedValueOnce(Object.assign(new Error('Photo is too large — please retake it.'), { status: 413 }));
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    await screen.findByRole('alert', { name: 'That photo is too large. Photo is too large — please retake it.' });
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Identify Pin' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retake' })).toBeTruthy();
  });
});

// #113: what the collector picked is recorded, without waiting on it.
describe('Scan outcome (#113)', () => {
  it('"That\'s it" records the best match', async () => {
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: "That's it" }));
    expect(mockRecordOutcome).toHaveBeenCalledTimes(1);
    expect(mockRecordOutcome).toHaveBeenCalledWith('scan-1', 'p2', undefined);
  });

  it('"None of these" records none, once', async () => {
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    await act(async () => { await fireEvent.press(screen.getByRole('button', { name: 'None of these' })); });
    expect(mockRecordOutcome).toHaveBeenCalledWith('scan-1', null, undefined);
    expect(mockRecordOutcome).toHaveBeenCalledTimes(1);
  });

  it('"Not it", then the alternative: records that pin', async () => {
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: 'Not it' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Compare Castle Fireworks' }));
    await fireEvent.press(screen.getByRole('button', { name: "That's it" }));
    expect(mockRecordOutcome).toHaveBeenCalledWith('scan-1', 'p1', undefined);
  });

  it('records nothing when the server sent no scan id', async () => {
    mockIdentify.mockResolvedValueOnce({
      matches: [{ pinId: 'p2', confidence: 81, reasoning: 'Blue sky' }],
      imageInsights: null,
      scanId: null,
    });
    await scanToResult();
    await fireEvent.press(screen.getByRole('button', { name: "That's it" }));
    expect(mockRecordOutcome).not.toHaveBeenCalled();
  });
});

describe('Auto-identify after capture (UX-008a)', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>(r => { resolve = r; });
    return { promise, resolve };
  }
  const result = {
    matches: [{ pinId: 'p2', confidence: 81, reasoning: 'Blue sky and ears' }],
    imageInsights: null,
  };

  it('identifies as soon as the photo is picked, with Retake and Cancel showing while it runs', async () => {
    const pending = deferred<typeof result>();
    mockIdentify.mockReturnValueOnce(pending.promise);
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    await waitFor(() => expect(mockIdentify).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', { name: 'Identify Pin' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retake' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    await act(async () => { pending.resolve(result); });
    await screen.findByRole('header', { name: 'Is this your pin?' });
  });

  it('Cancel keeps the photo and ignores the late result; Identify Pin runs it again', async () => {
    const pending = deferred<typeof result>();
    mockIdentify.mockReturnValueOnce(pending.promise);
    await render(<ScanScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo from your library' }));
    await waitFor(() => expect(mockIdentify).toHaveBeenCalledTimes(1));
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Identify Pin' })).toBeTruthy();
    await act(async () => { pending.resolve(result); });
    expect(screen.queryByRole('header', { name: 'Is this your pin?' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Identify Pin' }));
    // The re-run gets the default two-match result.
    await screen.findByRole('header', { name: 'Is this your pin?' });
    expect(mockIdentify).toHaveBeenCalledTimes(2);
    expect(mockIdentify).toHaveBeenLastCalledWith('small', 'image/jpeg', undefined, { checkSeveralPins: true });
  });
});

// These flows test what happens after the AI photo permission (#501) was given;
// aiPhotoConsent.test.tsx covers the question itself.
beforeEach(() => saveAiPhotoConsent(null));
