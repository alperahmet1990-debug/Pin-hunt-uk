/**
 * Local copies of board-scan crops for Add Pin (#924). Native can't read a
 * signed URL as a photo, so the crop is downloaded to the cache first. The
 * file name only ever holds letters, digits and hyphens, whatever the board
 * pin id the server sent, so it can't point outside the cache folder. The
 * copy is deleted once Add Pin has made its own compressed copy.
 */
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';

/** Cache file name for a board pin's crop; null when the id has nothing usable. */
export function cropCacheName(boardPinId: string): string | null {
  const safe = String(boardPinId).replace(/[^A-Za-z0-9-]/g, '').slice(0, 64);
  return safe ? `board-crop-${safe}.jpg` : null;
}

/** Returns a local file for the crop on native, or the URL itself on web. */
export async function cropForAddPin(url: string, boardPinId: string): Promise<string> {
  const name = cropCacheName(boardPinId);
  if (Platform.OS === 'web' || !FileSystem.cacheDirectory || !name) return url;
  const { uri } = await FileSystem.downloadAsync(url, `${FileSystem.cacheDirectory}${name}`);
  return uri;
}

/** Deletes cached crops; only files in the cache folder, and never throws. */
export async function deleteCachedCrops(uris: Iterable<string>): Promise<void> {
  const dir = FileSystem.cacheDirectory;
  if (Platform.OS === 'web' || !dir) return;
  await Promise.all([...uris]
    .filter((u) => u.startsWith(dir))
    .map((u) => FileSystem.deleteAsync(u, { idempotent: true }).catch(() => {})));
}
