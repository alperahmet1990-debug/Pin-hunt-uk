/**
 * The last permission answers given on Admin → Board Scans (#926), kept on
 * this device per account so the next drop can reuse them in one tap.
 *
 * Only what the admin typed or ticked is kept: whose photo it is, the
 * collector's name and handle, where the permission is recorded, and the
 * three permission switches. Nothing is sent anywhere from here.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { BoardPermission } from '@/lib/boardUploadQueue';

const KEY_PREFIX = '@pinhunt_board_permission_v1';

const keyFor = (userId: string) => `${KEY_PREFIX}:${userId}`;
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 500) : undefined);

export function parseBoardPermission(raw: string | null): BoardPermission | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (p.basis !== 'own_photo' && p.basis !== 'contributor_permission') return null;
    return {
      basis: p.basis,
      contributorName: text(p.contributorName),
      contributorHandle: text(p.contributorHandle),
      evidence: text(p.evidence),
      processing: p.processing === true,
      publicDisplay: p.publicDisplay === true,
      notThirdPartyCatalogue: p.notThirdPartyCatalogue === true,
    };
  } catch {
    return null;
  }
}

export async function loadBoardPermission(userId: string | undefined): Promise<BoardPermission | null> {
  if (!userId) return null;
  try {
    return parseBoardPermission(await AsyncStorage.getItem(keyFor(userId)));
  } catch {
    return null;
  }
}

export async function saveBoardPermission(userId: string | undefined, p: BoardPermission): Promise<void> {
  // Never kept without an account: a collector's details shouldn't sit under a shared key.
  if (!userId) return;
  try {
    await AsyncStorage.setItem(keyFor(userId), JSON.stringify(p));
  } catch { /* remembering is a convenience: never block the upload */ }
}

/** One line for the "Same as last time" card. */
export function describeBoardPermission(p: BoardPermission): string {
  const who = p.basis === 'own_photo' ? 'Taken by PinHunt' : `From ${p.contributorName ?? 'a collector'}`;
  return `${who} · ${p.publicDisplay ? 'can be shown publicly' : 'matching only, not shown publicly'}`;
}
