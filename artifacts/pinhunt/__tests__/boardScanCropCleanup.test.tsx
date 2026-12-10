/**
 * #924: the board results screen copies a "Not sure" crop to the cache for
 * Add Pin, then deletes that copy when the screen closes.
 */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ id: 'board-1' }),
  useFocusEffect: (cb: () => void) => { const R = jest.requireActual('react'); R.useEffect(cb, [cb]); },
}));
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@/context/AuthContext', () => ({ useAuth: () => ({ session: { access_token: 'tok', user: { id: 'u1' } } }) }));
jest.mock('@/context/CollectionContext', () => ({ useCollection: () => ({ collection: {}, setStatuses: jest.fn() }) }));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: jest.fn() }) }));
jest.mock('@/lib/recentBoardScans', () => ({ forgetBoard: jest.fn() }));
jest.mock('@/hooks/useFeature', () => ({ useFeature: () => ({ enabled: true, loading: false }) }));

const mockCrop = jest.fn((..._a: unknown[]) => Promise.resolve('file:///cache/board-crop-bp-1.jpg'));
const mockDelete = jest.fn((..._a: unknown[]) => Promise.resolve());
jest.mock('@/utils/boardCrop', () => ({
  cropForAddPin: (...a: unknown[]) => mockCrop(...a),
  deleteCachedCrops: (uris: Iterable<string>) => mockDelete([...uris]),
}));

jest.mock('@/utils/boardScan', () => {
  const actual = jest.requireActual('@/utils/boardScan');
  return {
    ...actual,
    getBoardScan: () => Promise.resolve({
      board: {
        id: 'board-1', status: 'done', processing: false, error: null, createdAt: '2026-12-01T10:00:00.000Z',
        imageUrl: 'https://x/board.jpg', pinCount: 1, pinLimitReached: false, maxPins: 60, costLimitReached: false,
        deleteAfter: '2026-12-31T10:00:00.000Z',
      },
      pins: [{ id: 'bp-1', position: 1, cropUrl: 'https://x/crop.jpg?sig=1', matchStatus: 'unmatched', note: null, candidates: [], sent: false }],
    }),
  };
});

// eslint-disable-next-line import/first
import BoardScanResults from '../app/board-scan/[id]';

beforeEach(() => jest.clearAllMocks());

it('copies the crop for Add Pin, and deletes the copy when the screen closes', async () => {
  const { unmount } = await render(<BoardScanResults />);
  await fireEvent.press(await screen.findByRole('button', { name: 'None of these, suggest a missing pin' }));
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith({ pathname: '/add-pin', params: { frontUri: 'file:///cache/board-crop-bp-1.jpg' } }));
  expect(mockCrop).toHaveBeenCalledWith('https://x/crop.jpg?sig=1', 'bp-1');
  expect(mockDelete).not.toHaveBeenCalledWith(['file:///cache/board-crop-bp-1.jpg']);

  await unmount();
  expect(mockDelete).toHaveBeenCalledWith(['file:///cache/board-crop-bp-1.jpg']);
});
