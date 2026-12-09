import * as FileSystem from 'expo-file-system/legacy';
import { CROP_TIMEOUT_MS, cropCacheName, cropForAddPin, deleteCachedCrops } from '../boardCrop';

// #924: board-scan crops cached for Add Pin.
jest.mock('expo-file-system/legacy', () => ({
  cacheDirectory: 'file:///cache/',
  downloadAsync: jest.fn((_url: string, to: string) => Promise.resolve({ uri: to, status: 200 })),
  deleteAsync: jest.fn(() => Promise.resolve()),
}));
const download = FileSystem.downloadAsync as jest.Mock;
const del = FileSystem.deleteAsync as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe('cropCacheName', () => {
  it('keeps a normal id as it is', () => {
    expect(cropCacheName('3f2b1c9e-0d4a-4b7e-9a51-2c6f8e1d0b42')).toBe('board-crop-3f2b1c9e-0d4a-4b7e-9a51-2c6f8e1d0b42.jpg');
  });

  it('strips anything but letters, digits and hyphens, so the name cannot leave the cache folder', () => {
    expect(cropCacheName('../../Documents/x')).toBe('board-crop-Documentsx.jpg');
    expect(cropCacheName('a/b\\c?d#e%2F.f g')).toBe('board-crop-abcde2Ffg.jpg');
    expect(cropCacheName('../..')).toBeNull();
    expect(cropCacheName('')).toBeNull();
  });

  it('caps the length', () => {
    expect(cropCacheName('a'.repeat(500))).toBe(`board-crop-${'a'.repeat(64)}.jpg`);
  });
});

describe('cropForAddPin', () => {
  it('downloads into the cache under the safe name', async () => {
    await expect(cropForAddPin('https://x/crop.jpg?token=t', '../evil/id-1')).resolves.toBe('file:///cache/board-crop-evilid-1.jpg');
    expect(download).toHaveBeenCalledWith('https://x/crop.jpg?token=t', 'file:///cache/board-crop-evilid-1.jpg');
  });

  it('an id with nothing usable gets a random name in the cache, never the URL back', async () => {
    const uri = await cropForAddPin('https://x/crop.jpg?token=t', '/..');
    expect(uri).toMatch(/^file:\/\/\/cache\/board-crop-[a-z0-9]+\.jpg$/);
    expect(uri).not.toContain('token');
  });

  it('a failed download throws, so the signed URL is never handed on', async () => {
    download.mockRejectedValueOnce(new Error('offline'));
    await expect(cropForAddPin('https://x/crop.jpg?token=t', 'id-1')).rejects.toThrow();
  });

  it('a download that never finishes is given up on, so Add Pin still opens', async () => {
    jest.useFakeTimers();
    try {
      download.mockReturnValueOnce(new Promise(() => {}));
      const p = cropForAddPin('https://x/crop.jpg?token=t', 'id-1');
      const check = expect(p).rejects.toThrow(/timed out/);
      jest.advanceTimersByTime(CROP_TIMEOUT_MS);
      await check;
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('deleteCachedCrops', () => {
  it('deletes cached crops, and only files in the cache folder', async () => {
    await deleteCachedCrops(['file:///cache/board-crop-a.jpg', 'file:///documents/keep.jpg', 'https://x/crop.jpg']);
    expect(del).toHaveBeenCalledTimes(1);
    expect(del).toHaveBeenCalledWith('file:///cache/board-crop-a.jpg', { idempotent: true });
  });

  it('never throws when a delete fails', async () => {
    del.mockRejectedValueOnce(new Error('gone'));
    await expect(deleteCachedCrops(['file:///cache/board-crop-a.jpg'])).resolves.toBeUndefined();
  });
});
