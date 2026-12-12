import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import NewWallPhotoScreen from '../app/wall/new';
import WallPhotoScreen from '../app/wall/[id]';
import { ProfileWallGrid } from '../components/ProfileWallGrid';
import { WallReportsSection } from '../components/admin/WallReportsSection';

// Profile wall (migration 123): Instagram-style photos of pinboards. No
// recognition or pin matching — just post, view and remove. Migration 124
// adds likes, comments and reports.

const mockPush = jest.fn();
const mockBack = jest.fn();
const mockToast = jest.fn();
let mockParams: Record<string, string> = {};
let mockIsAdmin = false;

const mockRepo = {
  addWallPhoto: jest.fn(() => Promise.resolve({ id: 'w1', imagePath: 'me/wall/1.jpg', createdAt: '2026-12-01T10:00:00Z' })),
  getWallPhoto: jest.fn(),
  deleteWallPhoto: jest.fn(() => Promise.resolve('me/wall/1.jpg')),
  getWallPhotoSocial: jest.fn(),
  setWallPhotoLike: jest.fn(),
  getWallPhotoComments: jest.fn(),
  addWallPhotoComment: jest.fn(),
  deleteWallPhotoComment: jest.fn(() => Promise.resolve()),
  reportWallContent: jest.fn(() => Promise.resolve()),
  getReportedWallContent: jest.fn(),
  dismissWallReports: jest.fn(() => Promise.resolve()),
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
  useWallPhotoUrl: (p: string) => `https://cdn.test/${p}`,
  PhotoPrepareError: class PhotoPrepareError extends Error {
    constructor(cause: unknown) { super(String((cause as Error)?.message ?? cause)); this.name = 'PhotoPrepareError'; }
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockParams = {};
  mockIsAdmin = false;
  mockLaunch.mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///board.jpg' }] });
  mockRepo.getWallPhotoSocial.mockResolvedValue({ likeCount: 0, commentCount: 0, likedByMe: false });
  mockRepo.getWallPhotoComments.mockResolvedValue([]);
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

  it("says when the upload fails, and the server's reason", async () => {
    mockUpload.mockRejectedValueOnce(Object.assign(new Error('Bucket not found'), { status: 400 }));
    await render(<NewWallPhotoScreen />);
    await fireEvent.press(screen.getByTestId('wall-pick-photo'));
    await fireEvent.press(screen.getByTestId('wall-post-button'));
    expect(screen.getByTestId('wall-post-error')).toHaveTextContent(
      "Couldn't upload the photo: photo storage isn't set up on the server. Details: Bucket not found",
    );
    expect(mockRepo.addWallPhoto).not.toHaveBeenCalled();
    expect(mockRemoveFile).not.toHaveBeenCalled();
  });

  it("says when saving to the wall fails after the upload, and the server's reason", async () => {
    mockRepo.addWallPhoto.mockRejectedValueOnce(Object.assign(
      new Error('new row violates row-level security policy for table "wall_photos"'), { code: '42501' },
    ));
    await render(<NewWallPhotoScreen />);
    await fireEvent.press(screen.getByTestId('wall-pick-photo'));
    await fireEvent.press(screen.getByTestId('wall-post-button'));
    expect(screen.getByTestId('wall-post-error')).toHaveTextContent(
      /^Couldn't save the photo to your wall: the server refused it\. Details: new row violates row-level security policy/,
    );
    expect(mockRemoveFile).toHaveBeenCalledWith('me/wall/1.jpg');
  });

  it("says when the phone couldn't read the photo", async () => {
    const { PhotoPrepareError } = jest.requireMock('@/utils/communityPhoto') as { PhotoPrepareError: new (c: unknown) => Error };
    mockUpload.mockRejectedValueOnce(new PhotoPrepareError(new Error('Could not decode image')));
    await render(<NewWallPhotoScreen />);
    await fireEvent.press(screen.getByTestId('wall-pick-photo'));
    await fireEvent.press(screen.getByTestId('wall-post-button'));
    expect(screen.getByTestId('wall-post-error')).toHaveTextContent(
      "Couldn't read that photo on your phone. Try another photo. Details: Could not decode image",
    );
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

  it("lets an admin remove someone else's photo, file included", async () => {
    mockIsAdmin = true;
    mockParams = { id: 'w1' };
    mockRepo.getWallPhoto.mockResolvedValue(photo);
    await render(<WallPhotoScreen />);
    await screen.findByTestId('wall-photo-image').catch(() => null);
    await fireEvent.press(screen.getByTestId('wall-photo-delete'));
    await fireEvent.press(screen.getByText('Remove'));
    expect(mockRepo.deleteWallPhoto).toHaveBeenCalledWith('w1');
    expect(mockRemoveFile).toHaveBeenCalledWith('me/wall/1.jpg');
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

describe('Likes and comments (124)', () => {
  const photo = {
    id: 'w1', imagePath: 'u2/wall/1.jpg', caption: 'Lanyard day', createdAt: '2026-12-01T10:00:00Z',
    userId: 'u2', ownerUsername: 'pat',
  };
  const comment = (id: string, authorId: string, body: string) => ({
    id, authorId, authorUsername: authorId === 'me' ? 'me' : 'pat', body, createdAt: '2026-12-01T11:00:00Z',
  });

  beforeEach(() => {
    mockParams = { id: 'w1' };
    mockRepo.getWallPhoto.mockResolvedValue(photo);
  });

  it('likes with the heart, showing the change straight away', async () => {
    mockRepo.getWallPhotoSocial.mockResolvedValue({ likeCount: 4, commentCount: 0, likedByMe: false });
    mockRepo.setWallPhotoLike.mockResolvedValue({ likeCount: 5, commentCount: 0, likedByMe: true });
    await render(<WallPhotoScreen />);
    expect(await screen.findByText('4 likes')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Like photo' }));
    expect(mockRepo.setWallPhotoLike).toHaveBeenCalledWith('w1', true);
    expect(screen.getByText('5 likes')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Unlike photo' })).toBeTruthy();
  });

  it('puts the like back if the server refuses', async () => {
    mockRepo.getWallPhotoSocial.mockResolvedValue({ likeCount: 1, commentCount: 0, likedByMe: false });
    mockRepo.setWallPhotoLike.mockRejectedValue(new Error('offline'));
    await render(<WallPhotoScreen />);
    await screen.findByText('1 like');
    await fireEvent.press(screen.getByRole('button', { name: 'Like photo' }));
    expect(screen.getByText('1 like')).toBeTruthy();
    expect(mockToast).toHaveBeenCalledWith({ message: "Couldn't like the photo." });
  });

  it('double-tapping the photo likes it (and never unlikes)', async () => {
    mockRepo.getWallPhotoSocial.mockResolvedValue({ likeCount: 0, commentCount: 0, likedByMe: false });
    mockRepo.setWallPhotoLike.mockResolvedValue({ likeCount: 1, commentCount: 0, likedByMe: true });
    await render(<WallPhotoScreen />);
    await screen.findByText('0 likes');
    await fireEvent.press(screen.getByTestId('wall-photo-press'));
    await fireEvent.press(screen.getByTestId('wall-photo-press'));
    expect(mockRepo.setWallPhotoLike).toHaveBeenCalledTimes(1);
    expect(mockRepo.setWallPhotoLike).toHaveBeenCalledWith('w1', true);
    expect(screen.getByTestId('wall-like-burst')).toBeTruthy();
  });

  it('posts a comment and adds it to the list', async () => {
    mockRepo.addWallPhotoComment.mockResolvedValue(comment('c9', 'me', 'Gorgeous board'));
    await render(<WallPhotoScreen />);
    await screen.findByText('No comments yet. Say something nice!');
    await fireEvent.changeText(screen.getByTestId('wall-comment-input'), '  Gorgeous board ');
    await fireEvent.press(screen.getByTestId('wall-comment-send'));
    expect(mockRepo.addWallPhotoComment).toHaveBeenCalledWith('w1', 'Gorgeous board');
    expect(screen.getByText('@me Gorgeous board')).toBeTruthy();
    expect(screen.getByText('1 COMMENT')).toBeTruthy();
  });

  it('lets me delete my comment, and report someone else\'s', async () => {
    mockRepo.getWallPhotoComments.mockResolvedValue([comment('c1', 'me', 'Mine'), comment('c2', 'u2', 'Theirs')]);
    await render(<WallPhotoScreen />);
    await screen.findByText('@me Mine');
    expect(screen.queryByRole('button', { name: 'Delete comment by @pat' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Report comment by @me' })).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Delete comment by @me' }));
    await fireEvent.press(screen.getByText('Delete'));
    expect(mockRepo.deleteWallPhotoComment).toHaveBeenCalledWith('c1');
    expect(screen.queryByText('@me Mine')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Report comment by @pat' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Spam' }));
    await fireEvent.press(screen.getByText('Send report'));
    expect(mockRepo.reportWallContent).toHaveBeenCalledWith({ photoId: 'w1', commentId: 'c2', reason: 'Spam' });
  });

  it('reports the photo itself', async () => {
    await render(<WallPhotoScreen />);
    await fireEvent.press(await screen.findByTestId('wall-report-photo'));
    await fireEvent.press(screen.getByRole('radio', { name: 'Inappropriate' }));
    await fireEvent.press(screen.getByText('Send report'));
    expect(mockRepo.reportWallContent).toHaveBeenCalledWith({ photoId: 'w1', commentId: undefined, reason: 'Inappropriate' });
  });

  it('the photo owner can delete anyone\'s comment, and has no report buttons for the photo', async () => {
    mockRepo.getWallPhoto.mockResolvedValue({ ...photo, userId: 'me' });
    mockRepo.getWallPhotoComments.mockResolvedValue([comment('c2', 'u2', 'Theirs')]);
    await render(<WallPhotoScreen />);
    await screen.findByText('@pat Theirs');
    expect(screen.getByRole('button', { name: 'Delete comment by @pat' })).toBeTruthy();
    expect(screen.queryByTestId('wall-report-photo')).toBeNull();
  });

  it('hides likes and comments until migration 124 is applied', async () => {
    mockRepo.getWallPhotoSocial.mockResolvedValue(null);
    await render(<WallPhotoScreen />);
    await screen.findByTestId('wall-photo-image');
    expect(screen.queryByTestId('wall-like-button')).toBeNull();
    expect(screen.queryByTestId('wall-comment-input')).toBeNull();
  });
});

describe('Admin: reported wall content (124)', () => {
  const base = {
    photoId: 'w1', imagePath: 'u2/wall/1.jpg', authorId: 'u2', authorUsername: 'pat',
    contentCreatedAt: '2026-12-01T10:00:00Z', latestReportAt: '2026-12-02T10:00:00Z',
  };

  it('lists reported photos and comments, removes and dismisses after confirming', async () => {
    mockRepo.getReportedWallContent.mockResolvedValue([
      { ...base, reportCount: 2, reasons: ['Spam'] },
      { ...base, commentId: 'c2', commentBody: 'Rude words', reportCount: 1, reasons: [] },
    ]);
    await render(<WallReportsSection repo={mockRepo as never} refreshKey={0} />);
    expect(await screen.findByText('REPORTED WALL PHOTOS & COMMENTS (2)')).toBeTruthy();
    expect(screen.getByText('Rude words')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Remove comment by @pat' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
    expect(mockRepo.deleteWallPhotoComment).toHaveBeenCalledWith('c2');
    expect(screen.queryByText('Rude words')).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: 'Dismiss reports on photo by @pat' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
    expect(mockRepo.dismissWallReports).toHaveBeenCalledWith({ photoId: 'w1', commentId: undefined });
    expect(screen.queryByTestId('admin-wall-reports')).toBeNull();
  });

  it('removing a reported photo deletes its file too', async () => {
    mockRepo.getReportedWallContent.mockResolvedValue([{ ...base, reportCount: 1, reasons: [] }]);
    mockRepo.deleteWallPhoto.mockResolvedValueOnce('u2/wall/1.jpg');
    await render(<WallReportsSection repo={mockRepo as never} refreshKey={0} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove photo by @pat' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
    expect(mockRepo.deleteWallPhoto).toHaveBeenCalledWith('w1');
    expect(mockRemoveFile).toHaveBeenCalledWith('u2/wall/1.jpg');
  });

  it('shows nothing when there are no reports', async () => {
    mockRepo.getReportedWallContent.mockResolvedValue([]);
    await render(<WallReportsSection repo={mockRepo as never} refreshKey={0} />);
    expect(screen.queryByTestId('admin-wall-reports')).toBeNull();
  });
});
