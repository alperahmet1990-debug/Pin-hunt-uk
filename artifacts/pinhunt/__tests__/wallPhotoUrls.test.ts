// Wall photos are in a private bucket (migration 123): images load through
// signed URLs, signed in batches and cached until shortly before they expire.
import { signWallPhotoUrl, uploadWallPhoto, removeWallPhotoFile, WALL_PHOTO_BUCKET } from '../utils/communityPhoto';

const mockCreateSignedUrls = jest.fn();
const mockUpload = jest.fn((..._args: unknown[]) => Promise.resolve({ error: null }));
const mockRemove = jest.fn((..._args: unknown[]) => Promise.resolve({ error: null }));
const mockFrom = jest.fn((_bucket: string) => ({
  createSignedUrls: (...args: unknown[]) => mockCreateSignedUrls(...args),
  upload: (...args: unknown[]) => mockUpload(...args),
  remove: (...args: unknown[]) => mockRemove(...args),
}));

jest.mock('@/lib/supabase', () => ({ supabase: { storage: { from: (b: string) => mockFrom(b) } } }));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(() => Promise.resolve({ uri: 'file:///small.jpg' })),
  SaveFormat: { JPEG: 'jpeg' },
}));

const signed = (paths: string[]) => ({
  data: paths.map(path => ({ path, signedUrl: `https://signed.test/${path}?t=1`, error: null })),
  error: null,
});

beforeEach(() => jest.clearAllMocks());

it('signs requests from the same moment in one call, and reuses the URL after', async () => {
  mockCreateSignedUrls.mockImplementation((paths: string[]) => Promise.resolve(signed(paths)));
  const [a, b] = await Promise.all([signWallPhotoUrl('u1/wall/a.jpg'), signWallPhotoUrl('u1/wall/b.jpg')]);
  expect(a).toBe('https://signed.test/u1/wall/a.jpg?t=1');
  expect(b).toBe('https://signed.test/u1/wall/b.jpg?t=1');
  expect(mockFrom).toHaveBeenCalledWith('wall-photos');
  expect(mockCreateSignedUrls).toHaveBeenCalledTimes(1);
  expect(mockCreateSignedUrls).toHaveBeenCalledWith(['u1/wall/a.jpg', 'u1/wall/b.jpg'], 3600);

  expect(await signWallPhotoUrl('u1/wall/a.jpg')).toBe('https://signed.test/u1/wall/a.jpg?t=1');
  expect(mockCreateSignedUrls).toHaveBeenCalledTimes(1);
});

it('gives null for a photo storage will not sign (not allowed to see it)', async () => {
  mockCreateSignedUrls.mockResolvedValue({
    data: [{ path: 'u2/wall/private.jpg', signedUrl: null, error: 'Object not found' }], error: null,
  });
  expect(await signWallPhotoUrl('u2/wall/private.jpg')).toBeNull();
});

it('gives null when signing fails outright', async () => {
  mockCreateSignedUrls.mockRejectedValue(new Error('offline'));
  expect(await signWallPhotoUrl('u3/wall/x.jpg')).toBeNull();
});

it('uploads to and removes from the private wall-photos bucket', async () => {
  expect(WALL_PHOTO_BUCKET).toBe('wall-photos');
  const path = await uploadWallPhoto('u1', 'file:///board.jpg');
  expect(path).toMatch(/^u1\/wall\/\d+-[a-z0-9]+\.jpg$/);
  expect(mockFrom).toHaveBeenCalledWith('wall-photos');
  await removeWallPhotoFile(path);
  expect(mockRemove).toHaveBeenCalledWith([path]);
  expect(mockFrom).not.toHaveBeenCalledWith('community-photos');
});
