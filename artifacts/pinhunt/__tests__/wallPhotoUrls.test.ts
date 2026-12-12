// Wall photos are in a private bucket (migration 123): images load through
// signed URLs, signed in batches and cached until shortly before they expire.
import { clearWallPhotoUrlCache, PhotoPrepareError, signWallPhotoUrl, uploadCommunityPhoto, uploadWallPhoto, removeWallPhotoFile, WALL_PHOTO_BUCKET } from '../utils/communityPhoto';

const mockCreateSignedUrls = jest.fn();
const mockUpload = jest.fn((..._args: unknown[]) => Promise.resolve({ error: null }));
const mockRemove = jest.fn((..._args: unknown[]) => Promise.resolve({ error: null }));
const mockFrom = jest.fn((_bucket: string) => ({
  createSignedUrls: (...args: unknown[]) => mockCreateSignedUrls(...args),
  upload: (...args: unknown[]) => mockUpload(...args),
  remove: (...args: unknown[]) => mockRemove(...args),
}));

jest.mock('@/lib/supabase', () => ({ supabase: { storage: { from: (b: string) => mockFrom(b) } } }));
const mockManipulate = jest.fn((..._args: unknown[]) => Promise.resolve({ uri: 'file:///small.jpg', width: 1000, height: 800 }));
// The re-encoded file's bytes ("JPEG!" in base64).
const mockReadAsString = jest.fn((..._args: unknown[]) => Promise.resolve('SlBFRyE='));
jest.mock('expo-file-system/legacy', () => ({
  readAsStringAsync: (...args: unknown[]) => mockReadAsString(...args),
  EncodingType: { Base64: 'base64' },
}));
jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: (...args: unknown[]) => mockManipulate(...args),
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
  expect(mockCreateSignedUrls).toHaveBeenCalledWith(['u1/wall/a.jpg', 'u1/wall/b.jpg'], 900);

  expect(await signWallPhotoUrl('u1/wall/a.jpg')).toBe('https://signed.test/u1/wall/a.jpg?t=1');
  expect(mockCreateSignedUrls).toHaveBeenCalledTimes(1);
});

it('signs again once the cache is cleared (sign-out, block)', async () => {
  mockCreateSignedUrls.mockImplementation((paths: string[]) => Promise.resolve(signed(paths)));
  await signWallPhotoUrl('u1/wall/c.jpg');
  await signWallPhotoUrl('u1/wall/c.jpg');
  expect(mockCreateSignedUrls).toHaveBeenCalledTimes(1);
  clearWallPhotoUrlCache();
  await signWallPhotoUrl('u1/wall/c.jpg');
  expect(mockCreateSignedUrls).toHaveBeenCalledTimes(2);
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

it('always uploads the re-encoded copy (which drops EXIF, e.g. GPS), never the original', async () => {
  await uploadWallPhoto('u1', 'file:///original-with-gps.jpg');
  expect(mockManipulate).toHaveBeenCalledWith('file:///original-with-gps.jpg', [], expect.objectContaining({ format: 'jpeg' }));
  expect(mockReadAsString).toHaveBeenCalledTimes(1);
  expect(mockReadAsString).toHaveBeenCalledWith('file:///small.jpg', { encoding: 'base64' });
  const body = mockUpload.mock.calls[0][1];
  expect(Array.from(body as Uint8Array)).toEqual([...'JPEG!'].map(c => c.charCodeAt(0)));
});

it('uploads bytes, never a React Native { uri } FormData part (expo/fetch rejects those, #1187)', async () => {
  const append = jest.spyOn(FormData.prototype, 'append');
  try {
    await uploadWallPhoto('u1', 'file:///board.jpg');
    await uploadCommunityPhoto('u1', 'file:///post.jpg', 0).catch(() => null);
    expect(append).not.toHaveBeenCalled();
    expect(mockUpload).toHaveBeenCalledTimes(2); // wall + community both reached the upload
    for (const call of mockUpload.mock.calls) {
      expect(call[1]).toBeInstanceOf(Uint8Array);
      expect(call[2]).toEqual(expect.objectContaining({ contentType: 'image/jpeg' }));
    }
  } finally {
    append.mockRestore();
  }
});

it('fails rather than uploading the original when re-encoding fails', async () => {
  mockManipulate.mockRejectedValueOnce(new Error('decode failed'));
  await expect(uploadWallPhoto('u1', 'file:///original-with-gps.jpg')).rejects.toThrow('decode failed');
  expect(mockUpload).not.toHaveBeenCalled();
});

describe('upload errors', () => {
  const storageError = () => Object.assign(new Error('new row violates row-level security policy'), { name: 'StorageApiError', status: 403 });

  it('wall uploads keep the storage error, status included, for the wall post message', async () => {
    mockUpload.mockResolvedValueOnce({ error: storageError() } as never);
    await expect(uploadWallPhoto('u1', 'file:///board.jpg')).rejects.toMatchObject({ status: 403, message: 'new row violates row-level security policy' });
  });

  it('community post and chat uploads still throw a plain Error with only the message', async () => {
    mockUpload.mockResolvedValueOnce({ error: storageError() } as never);
    const e = await uploadCommunityPhoto('u1', 'file:///post.jpg', 0).catch(x => x);
    expect(e).toBeInstanceOf(Error);
    expect(e.message).toBe('new row violates row-level security policy');
    expect(e.status).toBeUndefined();
    expect(e.name).toBe('Error');
  });

  it('a photo that cannot be re-encoded is a PhotoPrepareError', async () => {
    mockManipulate.mockRejectedValueOnce(new Error('decode failed'));
    await expect(uploadWallPhoto('u1', 'file:///broken.jpg')).rejects.toBeInstanceOf(PhotoPrepareError);
  });
});
