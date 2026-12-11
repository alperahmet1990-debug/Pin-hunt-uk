import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { WallsFeed, WALLS_FEED_PAGE } from '../components/WallsFeed';
import WallActivityScreen, { wallActivityText } from '../app/wall/activity';

// Community › Walls feed and wall activity (migration 125).

const mockPush = jest.fn();
const mockToast = jest.fn();

const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  userId: `u-${id}`,
  ownerUsername: `pat${id}`,
  imagePath: `u/wall/${id}.jpg`,
  caption: `Board ${id}`,
  createdAt: '2026-12-01T10:00:00Z',
  likeCount: 2,
  commentCount: 0,
  likedByMe: false,
  ...over,
});

const mockRepo = {
  getWallsFeed: jest.fn(),
  setWallPhotoLike: jest.fn(),
  getWallActivity: jest.fn(),
  markWallActivitySeen: jest.fn(() => Promise.resolve()),
};

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => ({ push: mockPush, back: jest.fn() }),
    // Runs once on mount, like a first focus.
    useFocusEffect: (cb: () => void) => useEffect(() => { cb(); }, [cb]),
    Stack: { Screen: () => null },
  };
});
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('@/hooks/useMarketplace', () => ({ useMarketplace: () => ({ repo: mockRepo, userId: 'me', isConfigured: true }) }));
jest.mock('@/components/Avatar', () => ({ Avatar: () => null }));
jest.mock('@/components/ui/Toast', () => ({ useToast: () => ({ show: mockToast, hide: jest.fn() }) }));
jest.mock('@/utils/communityPhoto', () => ({ useWallPhotoUrl: (p: string) => `https://cdn.test/${p}` }));

beforeEach(() => {
  jest.clearAllMocks();
});

describe('Walls feed', () => {
  it('shows a card per photo with owner, caption and counts, and opens the owner', async () => {
    mockRepo.getWallsFeed.mockResolvedValue([item('1', { commentCount: 3 }), item('2')]);
    await render(<WallsFeed bottomPad={0} />);
    expect(await screen.findAllByTestId('walls-feed-card')).toHaveLength(2);
    expect(mockRepo.getWallsFeed).toHaveBeenCalledWith({ limit: WALLS_FEED_PAGE });
    expect(screen.getByText('View all 3 comments')).toBeTruthy();
    await fireEvent.press(screen.getByRole('link', { name: "View @pat1's profile" }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/collector/[username]', params: { username: 'pat1' } });
    await fireEvent.press(screen.getAllByTestId('walls-feed-comments')[0]);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/wall/[id]', params: { id: '1' } });
  });

  it('likes from the heart and takes the server counts', async () => {
    mockRepo.getWallsFeed.mockResolvedValue([item('1')]);
    mockRepo.setWallPhotoLike.mockResolvedValue({ likeCount: 5, commentCount: 0, likedByMe: true });
    await render(<WallsFeed bottomPad={0} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Like photo' }));
    expect(mockRepo.setWallPhotoLike).toHaveBeenCalledWith('1', true);
    await waitFor(() => expect(screen.getByText('5')).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Unlike photo' })).toBeTruthy();
  });

  it('puts the like back and says so if the server refuses', async () => {
    mockRepo.getWallsFeed.mockResolvedValue([item('1')]);
    mockRepo.setWallPhotoLike.mockRejectedValue(new Error('nope'));
    await render(<WallsFeed bottomPad={0} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Like photo' }));
    await waitFor(() => expect(mockToast).toHaveBeenCalledWith({ message: "Couldn't like the photo." }));
    expect(screen.getByRole('button', { name: 'Like photo' })).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
  });

  it('double-tapping a photo likes it', async () => {
    mockRepo.getWallsFeed.mockResolvedValue([item('1')]);
    mockRepo.setWallPhotoLike.mockResolvedValue({ likeCount: 3, commentCount: 0, likedByMe: true });
    await render(<WallsFeed bottomPad={0} />);
    const photo = await screen.findByTestId('walls-feed-photo');
    await fireEvent.press(photo);
    await fireEvent.press(photo);
    expect(mockRepo.setWallPhotoLike).toHaveBeenCalledWith('1', true);
    expect(screen.getByTestId('walls-feed-burst')).toBeTruthy();
  });

  it('invites a first post when there are no walls yet', async () => {
    mockRepo.getWallsFeed.mockResolvedValue([]);
    await render(<WallsFeed bottomPad={0} />);
    await fireEvent.press(await screen.findByText('Add to your wall'));
    expect(mockPush).toHaveBeenCalledWith('/wall/new');
  });
});

describe('Wall activity', () => {
  const like = { kind: 'like' as const, photoId: 'p1', imagePath: 'me/wall/1.jpg', actorId: 'a', actorUsername: 'sam', otherCount: 3, createdAt: '2026-12-01T10:00:00Z', unread: true };
  const comment = { kind: 'comment' as const, photoId: 'p2', imagePath: 'me/wall/2.jpg', actorId: 'b', actorUsername: 'jo', otherCount: 0, commentId: 'c1', body: 'Gorgeous board', createdAt: '2026-11-30T10:00:00Z', unread: false };

  it('words grouped likes and comments', () => {
    expect(wallActivityText(like)).toBe('@sam and 3 others liked your photo');
    expect(wallActivityText({ ...like, otherCount: 1 })).toBe('@sam and 1 other liked your photo');
    expect(wallActivityText({ ...like, otherCount: 0 })).toBe('@sam liked your photo');
    expect(wallActivityText(comment)).toBe('@jo commented: Gorgeous board');
  });

  it('lists activity with a dot on new lines, marks it seen and opens the photo', async () => {
    mockRepo.getWallActivity.mockResolvedValue([like, comment]);
    await render(<WallActivityScreen />);
    expect(await screen.findAllByTestId('wall-activity-row')).toHaveLength(2);
    expect(screen.getAllByTestId('wall-activity-unread')).toHaveLength(1);
    expect(mockRepo.markWallActivitySeen).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: '@jo commented: Gorgeous board' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/wall/[id]', params: { id: 'p2' } });
  });

  it('does not mark anything seen when nothing is new, and explains an empty list', async () => {
    mockRepo.getWallActivity.mockResolvedValue([]);
    await render(<WallActivityScreen />);
    expect(await screen.findByTestId('wall-activity-empty')).toBeTruthy();
    expect(mockRepo.markWallActivitySeen).not.toHaveBeenCalled();
  });
});
