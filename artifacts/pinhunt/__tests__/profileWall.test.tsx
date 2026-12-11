import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import NewWallPhotoScreen from '../app/wall/new';
import WallPhotoScreen from '../app/wall/[id]';
import { ProfileWallGrid } from '../components/ProfileWallGrid';

// Profile wall (migration 119): Instagram-style photos of pinboards. No
// recognition or pin matching — just post, view and remove.

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockToast = jest.fn();
let mockParams: Record<string, string> = {};
let mockIsAdmin = false;

const mockRepo = {
  addWallPhoto: jest.fn(() => Promise.resolve({ id: 'w1', imagePath: 'me/wall/1.jpg', createdAt: '2026-12-01T10:00:00Z' })),
  getWallPhoto: jest.fn(),
  deleteWallPhoto: jest.fn(() => Promise.resolve('me/wall/1.jpg')),
};
const mockUpload = jest.fn((..._args: unknown[]) => Promise.resolve('me/wall/1.jpg'));
const mockRemoveFile = jest.fn((..._args: unknown[]) => Promise.resolve());
const mockLaunch = jest.fn();

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ push: mockPush, back: mockBack, canGoBack: () => true }),
  useFocusEffect: () => {},
  Stack: { Screen: () => null },
}));
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  launchImageLibraryAsync: (...args: unknown[]) => mockLaunch(...args),
}));
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: mockRepo, userId: 'me', isConfigured: true }) }));
jest.mock('@/context/ProfileContext', () => ({ useProfile: () => ({ profile: { id: 'me', isAdmin: mockIsAdmin } }) }));
jest.mock('@/context/BlockedUsersContext', () => ({ useBlockedUsers: () => ({ canModerate: true }) }));
jest.mock('@/components/UserSafetySheet', () => ({ UserSafetySheet: () => null }));
jest.mock('@/components/Avatar', () => ({ Avatar: () => null }));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: mockToast, hide: jest.fn() }) }));
jest.mock('@/utils/communityPhoto', () => ({
  uploadWallPhoto: (...args: unknown[]) => mockUpload(...args),
  removeWallPhotoFile: (...args: unknown[]) => mockRemoveFile(...args),
  wallPhotoUrl: (p: string) => `https://cdn.test/${p}`,
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockIsAdmin = false;
  mockLaunch.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///board.jpg' }] });
});

describe('Add to your wall', () => {
  it('needs a photo before it can post', async () => {
    await render(<NewWallPhotoScreen />);
    await fireEvent.press(screen.getByTestId('wall-post-button'));
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('uploads the photo, saves it with the caption, and goes back', async () => {
    await render(<NewWallPhotoScreen />);
    await fireEvent.press(screen.getByTestId('wall-pick-photo'));
    await fireEvent.changeText(screen.getByTestId('wall-caption'), '  My Figment board ');
    await fireEvent.press(screen.getByTestId('wall-post-button'));
    expect(mockUpload).toHaveBeenCalledWith('me', 'file:///board.jpg');
    expect(mockRepo.addWallPhoto).toHaveBeenCalledWith('me', { imagePath: 'me/wall/1.jpg', caption: 'My Figment board' });
    expect(mockToast).toHaveBeenCalledWith({ message: 'Posted to your wall' });
    expect(mockBack).toHaveBeenCalled();
  });

  it('removes the uploaded file and explains a posting limit', async () => {
    mockRepo.addWallPhoto.mockRejectedValueOnce(new Error("You've posted a lot today. Try again tomorrow."));
    await render(<NewWallPhotoScreen />);
    await fireEvent.press(screen.getByTestId('wall-pick-photo'));
    await fireEvent.press(screen.getByTestId('wall-post-button'));
    expect(mockRemoveFile).toHaveBeenCalledWith('me/wall/1.jpg');
    expect(screen.getByTestId('wall-post-error')).toHaveTextContent(/posted a lot today/);
    expect(mockBack).not.toHaveBeenCalled();
  });
});

describe('Wall photo', () => {
  const photo = {
    id: 'w1', imagePath: 'u2/wall/1.jpg', caption: 'Lanyard day', createdAt: '2026-12-01T10:00:00Z',
    userId: 'u2', ownerUsername: 'pat',
  };

  it("shows someone else's photo with a link to their profile and safety options, not Remove", async () => {
    mockParams = { id: 'w1' };
    mockRepo.getWallPhoto.mockResolvedValue(photo);
    await render(<WallPhotoScreen />);
    await screen.findByTestId('wall-photo-image').catch(() => null);
    expect(screen.getByText('@pat Lanyard day')).toBeTruthy();
    expect(screen.queryByTestId('wall-photo-delete')).toBeNull();
    expect(screen.getByTestId('wall-photo-more')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText("View @pat's profile"));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/collector/[username]', params: { username: 'pat' } });
  });

  it('lets the owner remove it after confirming, and removes the file', async () => {
    mockParams = { id: 'w1' };
    mockRepo.getWallPhoto.mockResolvedValue({ ...photo, userId: 'me', imagePath: 'me/wall/1.jpg' });
    await render(<WallPhotoScreen />);
    await screen.findByTestId('wall-photo-image').catch(() => null);
    await fireEvent.press(screen.getByTestId('wall-photo-delete'));
    await fireEvent.press(screen.getByText('Remove'));
    expect(mockRepo.deleteWallPhoto).toHaveBeenCalledWith('w1');
    expect(mockRemoveFile).toHaveBeenCalledWith('me/wall/1.jpg');
    expect(mockBack).toHaveBeenCalled();
  });

  it("lets an admin remove someone else's photo (file left for account clean-up)", async () => {
    mockIsAdmin = true;
    mockParams = { id: 'w1' };
    mockRepo.getWallPhoto.mockResolvedValue(photo);
    await render(<WallPhotoScreen />);
    await screen.findByTestId('wall-photo-image').catch(() => null);
    await fireEvent.press(screen.getByTestId('wall-photo-delete'));
    await fireEvent.press(screen.getByText('Remove'));
    expect(mockRepo.deleteWallPhoto).toHaveBeenCalledWith('w1');
    expect(mockRemoveFile).not.toHaveBeenCalled();
  });

  it('says when a photo is gone or private', async () => {
    mockParams = { id: 'w1' };
    mockRepo.getWallPhoto.mockResolvedValue(null);
    await render(<WallPhotoScreen />);
    expect(await screen.findByText('Photo not available')).toBeTruthy();
  });
});

describe('ProfileWallGrid', () => {
  const photos = [
    { id: 'a', imagePath: 'u2/wall/a.jpg', createdAt: '2026-12-02T10:00:00Z' },
    { id: 'b', imagePath: 'u2/wall/b.jpg', caption: 'Pin trading night', createdAt: '2026-12-01T10:00:00Z' },
  ];

  it('shows a tile per photo and opens the one tapped', async () => {
    const onOpen = jest.fn();
    await render(<ProfileWallGrid photos={photos} loading={false} onOpen={onOpen} />);
    expect(screen.getAllByTestId('wall-photo-tile')).toHaveLength(2);
    expect(screen.getByText('WALL (2)')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Wall photo: Pin trading night'));
    expect(onOpen).toHaveBeenCalledWith(photos[1]);
  });

  it("hides an empty wall on someone else's profile", async () => {
    await render(<ProfileWallGrid photos={[]} loading={false} onOpen={jest.fn()} />);
    expect(screen.queryByTestId('profile-wall')).toBeNull();
  });

  it('offers an Add photo tile and a hint on your own empty wall', async () => {
    const onAdd = jest.fn();
    await render(<ProfileWallGrid photos={[]} loading={false} onOpen={jest.fn()} onAdd={onAdd} emptyText="Share photos of your pinboards." />);
    await fireEvent.press(screen.getByTestId('wall-add-tile'));
    expect(onAdd).toHaveBeenCalled();
    expect(screen.getByText('Share photos of your pinboards.')).toBeTruthy();
  });
});
