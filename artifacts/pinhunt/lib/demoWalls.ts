/**
 * Screenshot harness only: wall fixtures for `?demo_walls=1` in demo mode
 * (lib/demoMode.ts), so the wall screens (Community › Walls, a photo, Wall
 * activity, your wall on Profile, Home's "new on your wall") render with
 * content and no Supabase. The board photos are generated from the demo
 * pin images (assets/images/pins). Never used by a real build: the demo
 * repository and these images are only reached when Supabase is not
 * configured and demo mode is on.
 */
import type {
  ReportedWallContent, WallActivityItem, WallFeedItem, WallPhoto, WallPhotoComment, WallPhotoSocial,
} from '@workspace/pin-repository';
import { DEMO_SESSION } from '@/lib/demoMode';

const ME = DEMO_SESSION.user.id;
const PAT = '00000000-0000-4000-8000-0000000071a1';
const SAM = '00000000-0000-4000-8000-0000000071a2';

/** Demo image paths → bundled board photos (stand-ins for signed URLs). */
export const DEMO_WALL_IMAGES: Record<string, number> = {
  [`${ME}/wall/board-1.jpg`]: require('../assets/images/demo-wall/board-1.jpg'),
  [`${PAT}/wall/board-2.jpg`]: require('../assets/images/demo-wall/board-2.jpg'),
  [`${SAM}/wall/board-3.jpg`]: require('../assets/images/demo-wall/board-3.jpg'),
  [`${ME}/wall/board-4.jpg`]: require('../assets/images/demo-wall/board-4.jpg'),
};

const feed: WallFeedItem[] = [
  {
    id: 'demo-wall-pat', userId: PAT, ownerUsername: 'pinpal', imagePath: `${PAT}/wall/board-2.jpg`,
    caption: 'Night sky board is finally full ✨', createdAt: '2026-12-11T09:40:00.000Z',
    likeCount: 12, commentCount: 3, likedByMe: true,
  },
  {
    id: 'demo-wall-me-1', userId: ME, ownerUsername: 'demo.collector', imagePath: `${ME}/wall/board-1.jpg`,
    caption: 'My cork board after Saturday’s trade night', createdAt: '2026-12-10T18:05:00.000Z',
    likeCount: 8, commentCount: 2, likedByMe: false,
  },
  {
    id: 'demo-wall-sam', userId: SAM, ownerUsername: 'lanyardsam', imagePath: `${SAM}/wall/board-3.jpg`,
    createdAt: '2026-12-08T12:00:00.000Z', likeCount: 4, commentCount: 0, likedByMe: false,
  },
  {
    id: 'demo-wall-me-2', userId: ME, ownerUsername: 'demo.collector', imagePath: `${ME}/wall/board-4.jpg`,
    caption: 'Garden set, two to go', createdAt: '2026-12-02T15:30:00.000Z',
    likeCount: 5, commentCount: 1, likedByMe: false,
  },
];

const comments: Record<string, WallPhotoComment[]> = {
  'demo-wall-me-1': [
    { id: 'demo-c1', authorId: PAT, authorUsername: 'pinpal', body: 'That balloon pin is gorgeous!', createdAt: '2026-12-10T19:00:00.000Z' },
    { id: 'demo-c2', authorId: SAM, authorUsername: 'lanyardsam', body: 'Would you trade the rainbow one?', createdAt: '2026-12-11T08:12:00.000Z' },
  ],
};

const activity: WallActivityItem[] = [
  { kind: 'comment', photoId: 'demo-wall-me-1', imagePath: `${ME}/wall/board-1.jpg`, actorId: SAM, actorUsername: 'lanyardsam', otherCount: 0, commentId: 'demo-c2', body: 'Would you trade the rainbow one?', createdAt: '2026-12-11T08:12:00.000Z', unread: true },
  { kind: 'like', photoId: 'demo-wall-me-1', imagePath: `${ME}/wall/board-1.jpg`, actorId: PAT, actorUsername: 'pinpal', otherCount: 7, createdAt: '2026-12-11T07:50:00.000Z', unread: true },
  { kind: 'comment', photoId: 'demo-wall-me-1', imagePath: `${ME}/wall/board-1.jpg`, actorId: PAT, actorUsername: 'pinpal', otherCount: 0, commentId: 'demo-c1', body: 'That balloon pin is gorgeous!', createdAt: '2026-12-10T19:00:00.000Z', unread: false },
  { kind: 'like', photoId: 'demo-wall-me-2', imagePath: `${ME}/wall/board-4.jpg`, actorId: SAM, actorUsername: 'lanyardsam', otherCount: 4, createdAt: '2026-12-03T10:00:00.000Z', unread: false },
];

const reported: ReportedWallContent[] = [
  {
    photoId: 'demo-wall-sam', imagePath: `${SAM}/wall/board-3.jpg`, authorId: SAM, authorUsername: 'lanyardsam',
    contentCreatedAt: '2026-12-08T12:00:00.000Z', reportCount: 2, reasons: ['Spam'], latestReportAt: '2026-12-11T09:00:00.000Z',
  },
];

const social = (id: string): WallPhotoSocial | null => {
  const f = feed.find(p => p.id === id);
  return f ? { likeCount: f.likeCount, commentCount: f.commentCount, likedByMe: f.likedByMe } : null;
};
const asPhoto = (f: WallFeedItem): WallPhoto => ({ id: f.id, imagePath: f.imagePath, caption: f.caption, createdAt: f.createdAt });

/** Repository methods the demo repository answers for the wall screens. */
export const DEMO_WALL_FIXTURES = {
  getWallsFeed: async () => feed,
  getMyWall: async () => feed.filter(f => f.userId === ME).map(asPhoto),
  getCollectorWall: async (username: string) => feed.filter(f => f.ownerUsername === username).map(asPhoto),
  getWallPhoto: async (id: string) => {
    const f = feed.find(p => p.id === id);
    return f ? { ...asPhoto(f), userId: f.userId, ownerUsername: f.ownerUsername } : null;
  },
  getWallPhotoSocial: async (id: string) => social(id),
  getWallPhotoComments: async (id: string) => comments[id] ?? [],
  getWallActivity: async () => activity,
  getWallActivityUnreadCount: async () => activity.filter(a => a.unread).length,
  markWallActivitySeen: async () => {},
  getReportedWallContent: async () => reported,
};
