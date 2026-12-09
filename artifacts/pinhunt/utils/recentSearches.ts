/**
 * Recent searches kept on the device (AsyncStorage), newest first.
 * Used by the catalogue's full-screen search (#987); its own key, so the
 * Find tab's recent pin searches (app/search.tsx) stay separate. Kept per
 * account (catalogueRecentsKey).
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export const CATALOGUE_RECENTS_KEY = 'recent_catalogue_searches';
export const MAX_RECENT_SEARCHES = 8;

/**
 * Where this account's recents are kept: one key per signed-in user, so on a
 * shared device the next account never sees them (signed out: the plain key).
 */
export function catalogueRecentsKey(userId: string | undefined): string {
  return userId ? `${CATALOGUE_RECENTS_KEY}:${userId}` : CATALOGUE_RECENTS_KEY;
}

/** The list with `term` added at the front (once, whatever its case), at most MAX_RECENT_SEARCHES. */
export function withRecent(list: readonly string[], term: string): string[] {
  const t = term.trim().replace(/\s+/g, ' ');
  if (!t) return [...list];
  return [t, ...list.filter(x => x.toLowerCase() !== t.toLowerCase())].slice(0, MAX_RECENT_SEARCHES);
}

export async function loadRecentSearches(key = CATALOGUE_RECENTS_KEY): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string').slice(0, MAX_RECENT_SEARCHES) : [];
  } catch {
    return [];
  }
}

export async function saveRecentSearches(list: readonly string[], key = CATALOGUE_RECENTS_KEY): Promise<void> {
  try {
    if (list.length === 0) await AsyncStorage.removeItem(key);
    else await AsyncStorage.setItem(key, JSON.stringify(list.slice(0, MAX_RECENT_SEARCHES)));
  } catch {
    // Recents are a convenience: a storage failure just means none are kept.
  }
}

/**
 * Removes every account's catalogue recents, and the signed-out list, from the
 * device (#1017). Called on sign-out so searches don't outlive the session on a
 * shared phone. Never throws: sign-out must not depend on it.
 */
export async function clearAllCatalogueRecents(): Promise<void> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const recents = keys.filter(k => k === CATALOGUE_RECENTS_KEY || k.startsWith(`${CATALOGUE_RECENTS_KEY}:`));
    if (recents.length > 0) await AsyncStorage.multiRemove(recents);
  } catch {
    // Best effort: a storage failure leaves them, as before #1017.
  }
}
