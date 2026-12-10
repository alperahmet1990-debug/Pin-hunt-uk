/**
 * The collector's recent board scans (#924), kept on the device so they can
 * go back to a board that is still processing, or look at it again later.
 * The server has no "my boards" list, and deletes boards after 30 days, so
 * older entries are dropped here too.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY_PREFIX = '@pinhunt_board_scans_v1:';
const KEEP = 10;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export interface RecentBoard { id: string; createdAt: string }

const key = (userId: string) => `${KEY_PREFIX}${userId}`;

export async function loadRecentBoards(userId: string | undefined, now = Date.now()): Promise<RecentBoard[]> {
  if (!userId) return [];
  try {
    const raw = await AsyncStorage.getItem(key(userId));
    const list = raw ? (JSON.parse(raw) as RecentBoard[]) : [];
    return Array.isArray(list)
      ? list.filter((b) => b && typeof b.id === 'string' && now - Date.parse(b.createdAt) < MAX_AGE_MS)
      : [];
  } catch {
    return [];
  }
}

export async function rememberBoard(userId: string | undefined, board: RecentBoard): Promise<void> {
  if (!userId) return;
  const list = (await loadRecentBoards(userId)).filter((b) => b.id !== board.id);
  await AsyncStorage.setItem(key(userId), JSON.stringify([board, ...list].slice(0, KEEP))).catch(() => {});
}

export async function forgetBoard(userId: string | undefined, boardId: string): Promise<void> {
  if (!userId) return;
  const list = (await loadRecentBoards(userId)).filter((b) => b.id !== boardId);
  await AsyncStorage.setItem(key(userId), JSON.stringify(list)).catch(() => {});
}
