/**
 * Suggestions for the catalogue's full-screen search (#987): up to 3 sets,
 * 3 characters and 5 pins for what the collector has typed.
 *
 * Sets are matched by name on the device with the filter lists' forgiving
 * matcher (#981: any word order, park short forms, one-letter slips), against
 * every set with its pin count. Characters come from the pins the server
 * found for the search (#982: forgiving, best match first), most frequent
 * first, kept only when the name itself matches what was typed. Pins are the
 * server's first results, in its order.
 */
import type { CatalogueBrowsePin } from '@workspace/pin-repository';
import { filterByLabel } from '@/utils/filterSearch';

export const MAX_SET_SUGGESTIONS = 3;
export const MAX_CHARACTER_SUGGESTIONS = 3;
export const MAX_PIN_SUGGESTIONS = 5;

export interface SetSuggestion {
  name: string;
  /** Pins in the set (the whole catalogue's), when known. */
  total: number | null;
  /** Pins of the set the collector has (owned or For Trade). */
  have: number;
}

/** Sets whose name matches the search, best match first. */
export function suggestSets(
  sets: ReadonlyArray<readonly [string, number | null]>,
  query: string,
  haveBySet: ReadonlyMap<string, number>,
): SetSuggestion[] {
  if (!query.trim()) return [];
  const items = sets.map(([name, total]) => ({ label: name, total }));
  return filterByLabel(items, query)
    .slice(0, MAX_SET_SUGGESTIONS)
    .map(s => ({ name: s.label, total: s.total, have: haveBySet.get(s.label) ?? 0 }));
}

/** Character names on these pins: from all_characters ("A, B" or "A; B"), else the main character. */
function characterNames(pin: Pick<CatalogueBrowsePin, 'allCharacters' | 'mainCharacter'>): string[] {
  const fromText = (pin.allCharacters ?? '').split(/[;,]/).map(s => s.trim()).filter(Boolean);
  if (fromText.length) return [...new Set(fromText)];
  return pin.mainCharacter?.trim() ? [pin.mainCharacter.trim()] : [];
}

/** Characters on the found pins whose name matches the search, best match first, then the most pins. */
export function suggestCharacters(rows: ReadonlyArray<CatalogueBrowsePin>, query: string): string[] {
  if (!query.trim()) return [];
  const counts = new Map<string, number>();
  const spelling = new Map<string, string>();
  for (const pin of rows) {
    for (const name of characterNames(pin)) {
      const key = name.toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
      if (!spelling.has(key)) spelling.set(key, name);
    }
  }
  const byPins = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key]) => ({ label: spelling.get(key)! }));
  return filterByLabel(byPins, query).slice(0, MAX_CHARACTER_SUGGESTIONS).map(c => c.label);
}

/** How many of each set's pins the collector has. */
export function haveBySetName(pins: ReadonlyArray<{ collection?: string | null }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of pins) {
    const name = p.collection?.trim();
    if (name) out.set(name, (out.get(name) ?? 0) + 1);
  }
  return out;
}

/** "You have 2 of 12" / "12 pins" / "You have 2" (count unknown). */
export function setSuggestionDetail(s: SetSuggestion): string {
  if (s.total == null) return s.have > 0 ? `You have ${s.have}` : 'Set';
  if (s.have > 0) return `You have ${s.have} of ${s.total}`;
  return `${s.total} ${s.total === 1 ? 'pin' : 'pins'}`;
}
