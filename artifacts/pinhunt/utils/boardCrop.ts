/**
 * Local copies of board-scan crops for Add Pin (#924). Native can't read a
 * signed URL as a photo, so the crop is downloaded to the cache first. The
 * file name only ever holds letters, digits and hyphens, whatever the board
 * pin id the server sent, so it can't point outside the cache folder (an id
 * with nothing usable gets a random name). The copy is deleted once Add Pin
 * has made its own compressed copy.
 *
 * On web the crop is fetched into a blob: URL, which only this page can
 * read, so the signed Storage URL never goes into the address bar, history
 * or a referrer as an Add Pin route parameter.
 */
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

/** Cache file name for a board pin's crop; null when the id has nothing usable. */
export function cropCacheName(boardPinId: string): string | null {
  const safe = String(boardPinId).replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
  return safe ? `board-crop-${safe}.jpg` : null;
}

/** A crop that hasn't arrived by then is given up on: Add Pin opens without it. */
export const CROP_TIMEOUT_MS = 20_000;

const randomName = () => `board-crop-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}.jpg`;

/**
 * A local copy of the crop for Add Pin: a cache file on native, a blob: URL
 * on web. Throws if it can't be made; the caller then opens Add Pin without
 * a photo rather than passing the signed URL along.
 */
export async function cropForAddPin(url: string, boardPinId: string): Promise<string> {
  if (Platform.OS === 'web') {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), CROP_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`crop download failed (${res.status})`);
      return URL.createObjectURL(await res.blob());
    } finally {
      clearTimeout(timer);
    }
  }
  if (!FileSystem.cacheDirectory) throw new Error('no cache folder');
  const name = cropCacheName(boardPinId) ?? randomName();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('crop download timed out')), CROP_TIMEOUT_MS);
  });
  try {
    const { uri } = await Promise.race([FileSystem.downloadAsync(url, `${FileSystem.cacheDirectory}${name}`), timeout]);
    return uri;
  } finally {
    clearTimeout(timer);
  }
}

/** Deletes cached crops; only files in the cache folder, and never throws. */
export async function deleteCachedCrops(uris: Iterable<string>): Promise<void> {
  if (Platform.OS === 'web') {
    for (const u of uris) if (u.startsWith('blob:')) URL.revokeObjectURL(u);
    return;
  }
  const dir = FileSystem.cacheDirectory;
  if (!dir) return;
  await Promise.all([...uris]
    .filter((u) => u.startsWith(dir))
    .map((u) => FileSystem.deleteAsync(u, { idempotent: true }).catch(() => {})));
}
