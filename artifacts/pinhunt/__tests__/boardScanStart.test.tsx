/**
 * #924: the "Scan a whole board" start screen. Nothing is sent until the
 * three ticks are on and AI photo processing is allowed; failures offer the
 * right way out; the screen leaves when the feature flag is off.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockBack = jest.fn();
let mockCanGoBack = true;
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush, back: mockBack, canGoBack: () => mockCanGoBack }),
  useFocusEffect: () => {},
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

let mockFlag = { enabled: true, loading: false };
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => mockFlag }));

const mockEnsure = jest.fn();
jest.mock('@/hooks/useAiPhotoConsent', () => ({ useAiPhotoConsent: () => ({ ensure: mockEnsure, sheet: null }) }));

jest.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ session: { access_token: 'tok', user: { id: 'u1' } } }),
}));

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  launchCameraAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(() => Promise.resolve({ canceled: false, assets: [{ uri: 'file:///board.jpg', width: 6000, height: 4500 }] })),
}));

const mockPrepare = jest.fn((..._args: unknown[]) => Promise.resolve({ base64: 'b64', mimeType: 'image/jpeg' }));
jest.mock('@/utils/scanPhoto', () => ({ prepareScanPhoto: (...a: unknown[]) => mockPrepare(...a) }));

const mockStart = jest.fn();
jest.mock('@/utils/boardScan', () => {
  const actual = jest.requireActual('@/utils/boardScan');
  return { ...actual, startBoardScan: (...a: unknown[]) => mockStart(...a) };
});

const mockRemember = jest.fn((..._args: unknown[]) => Promise.resolve());
jest.mock('@/lib/recentBoardScans', () => ({
  loadRecentBoards: () => Promise.resolve([]),
  rememberBoard: (...a: unknown[]) => mockRemember(...a),
}));

// eslint-disable-next-line import/first
import ScanBoardScreen from '../app/board-scan/index';
// eslint-disable-next-line import/first
import { BoardScanError } from '../utils/boardScan';

const TICKS = [
  'I took this photo of my own board.',
  'PinHunt can process it to find and match the pins.',
  "It isn't taken from Pin & Pop or another catalogue or website.",
];

async function tickAll() {
  for (const t of TICKS) await fireEvent.press(screen.getByRole('switch', { name: t }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFlag = { enabled: true, loading: false };
  mockCanGoBack = true;
  mockEnsure.mockResolvedValue(true);
  mockStart.mockResolvedValue({ board: { id: 'board-1', createdAt: '2026-12-01T10:00:00.000Z' } });
});

describe('board scan start screen', () => {
  it('keeps both photo buttons off until all three ticks are on', async () => {
    await render(<ScanBoardScreen />);
    const take = () => screen.getByRole('button', { name: 'Take a photo' });
    const choose = () => screen.getByRole('button', { name: 'Choose a photo' });
    expect(take()).toBeDisabled();
    expect(choose()).toBeDisabled();
    expect(screen.getByText('Tick all three to scan a board.')).toBeTruthy();

    await fireEvent.press(screen.getByRole('switch', { name: TICKS[0] }));
    await fireEvent.press(screen.getByRole('switch', { name: TICKS[1] }));
    expect(take()).toBeDisabled();
    expect(choose()).toBeDisabled();

    await fireEvent.press(screen.getByRole('switch', { name: TICKS[2] }));
    expect(take()).toBeEnabled();
    expect(choose()).toBeEnabled();
    expect(screen.queryByText('Tick all three to scan a board.')).toBeNull();
  });

  it('sends the board at 4000 px with all three confirmations, remembers it and opens the results', async () => {
    await render(<ScanBoardScreen />);
    await tickAll();
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo' }));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith({ pathname: '/board-scan/[id]', params: { id: 'board-1' } }));
    expect(mockPrepare).toHaveBeenCalledWith('file:///board.jpg', 6000, 4500, 4000);
    expect(mockStart).toHaveBeenCalledWith('b64', 'tok', { ownPhoto: true, processing: true, notThirdPartyCatalogue: true });
    expect(mockRemember).toHaveBeenCalledWith('u1', { id: 'board-1', createdAt: '2026-12-01T10:00:00.000Z' });
  });

  it('sends nothing when the collector does not allow AI photo processing', async () => {
    mockEnsure.mockResolvedValue(false);
    await render(<ScanBoardScreen />);
    await tickAll();
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo' }));
    await waitFor(() => expect(mockEnsure).toHaveBeenCalled());
    expect(mockPrepare).not.toHaveBeenCalled();
    expect(mockStart).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it.each([
    ['daily limit', new BoardScanError('cap', 429, 'daily_board_cap'), "You've used today's board scans"],
    ['busy', new BoardScanError('busy', 503, 'global_board_cap'), 'Board scanning is busy'],
    ['switched off on the server', new BoardScanError('Not found', 404), "Board scanning isn't available"],
  ])('on %s, offers a single-pin scan instead', async (_name, err, title) => {
    mockStart.mockRejectedValue(err);
    await render(<ScanBoardScreen />);
    await tickAll();
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo' }));
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Choose another photo' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Scan a single pin' }));
    expect(mockReplace).toHaveBeenCalledWith('/(tabs)/scan');
  });

  it('on a photo or server problem, offers another photo instead', async () => {
    mockStart.mockRejectedValueOnce(new BoardScanError('Photo too large', 413));
    await render(<ScanBoardScreen />);
    await tickAll();
    await fireEvent.press(screen.getByRole('button', { name: 'Choose a photo' }));
    expect(await screen.findByText("We couldn't use that photo")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Scan a single pin' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Choose another photo' }));
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith({ pathname: '/board-scan/[id]', params: { id: 'board-1' } }));
  });

  it('leaves the screen when the feature flag is off', async () => {
    mockFlag = { enabled: false, loading: false };
    await render(<ScanBoardScreen />);
    expect(screen.queryByText('Scan a whole board')).toBeNull();
    expect(mockBack).toHaveBeenCalled();
  });

  it('goes Home from a deep link when the flag is off', async () => {
    mockFlag = { enabled: false, loading: false };
    mockCanGoBack = false;
    await render(<ScanBoardScreen />);
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('waits for the flag instead of leaving while it loads', async () => {
    mockFlag = { enabled: false, loading: true };
    await render(<ScanBoardScreen />);
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
