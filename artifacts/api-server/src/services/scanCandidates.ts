import type { CataloguePin, PinRepository } from "@workspace/pin-repository";

/** Most catalogue candidates handed to the ranking stage. */
export const MAX_CANDIDATES = 350;
/** Character × specific-word searches run first (#944): this many of each, this many pins each. */
const COMBINED_CHARACTERS = 2;
const COMBINED_KEYWORDS = 3;
export const COMBINED_LIMIT = 30;
/** Pins per character from the spelling-tolerant title search (#944). */
export const SIMILAR_TITLE_LIMIT = 20;

/**
 * Find candidate pins for what the vision model saw in the photo.
 *
 * The catalogue is ~13k pins — far too many to hand to the model — so we
 * first describe the pin (stage 1), then search the catalogue by the
 * characters and keywords seen, and only rank those candidates (stage 2).
 *
 * The searches run in parallel (#349): one at a time they were up to ~26
 * database round trips in a row. Results are merged in the same priority
 * order as before — character matches first, then terms in order — so the
 * candidate list doesn't change, only how long it takes to build.
 */
export async function findCandidates(
  repository: PinRepository,
  description: { characters: string[]; keywords: string[] },
  visionTerms: string[] = [],
): Promise<CataloguePin[]> {
  const safe = (p: Promise<CataloguePin[]>) => p.catch(() => [] as CataloguePin[]);

  // First (#944): each of the top characters together with each specific
  // word ("Maleficent" + "Cuties"), so a character with hundreds of pins
  // still puts the ones from the described set first, ahead of its other pins.
  const characters = [...new Set(description.characters.map((c) => c.trim()).filter((c) => c.length >= 2))].slice(0, COMBINED_CHARACTERS);
  const charNames = new Set(characters.map((c) => c.toLowerCase()));
  const words = [...new Set(description.keywords.map((k) => k.trim()))]
    .filter((k) => k.length >= 3 && !charNames.has(k.toLowerCase()))
    .slice(0, COMBINED_KEYWORDS);
  const combinedSearches = characters.flatMap((character) =>
    words.map((word) => safe(repository.searchPins(word, { status: "active", character, limit: COMBINED_LIMIT }))));
  // Then titles spelled a letter or two differently ("Malificent"), where the
  // database has that search (migration 104).
  const similarTitleSearches = characters.map((character) =>
    safe(repository.searchSimilarTitles?.(character, SIMILAR_TITLE_LIMIT) ?? Promise.resolve([])));

  // Character matches are the strongest signal.
  const characterSearches = description.characters
    .slice(0, 4)
    .map((character) => safe(repository.searchPins("", { status: "active", character, limit: 120 })));
  // Character names + keywords against title/brand/collection.
  // Vision-derived terms (OCR text, web entities) go right after the AI
  // keywords — text read off the pin is a strong catalogue signal.
  const termSearches = [...description.characters, ...description.keywords, ...visionTerms]
    .slice(0, 14)
    .map((term) => term.trim())
    .filter((term) => term.length >= 3)
    .map((term) => safe(repository.searchPins(term, { status: "active", limit: 80 })));

  const results = await Promise.all([...combinedSearches, ...similarTitleSearches, ...characterSearches, ...termSearches]);
  const byId = new Map<string, CataloguePin>();
  for (const pins of results) {
    for (const p of pins) if (!byId.has(p.id)) byId.set(p.id, p);
    if (byId.size >= MAX_CANDIDATES) break;
  }
  // Last resort so the scan still returns something rather than erroring.
  if (byId.size === 0) {
    for (const p of await repository.searchPins("", { status: "active", limit: 300 })) byId.set(p.id, p);
  }
  return [...byId.values()].slice(0, MAX_CANDIDATES);
}

/**
 * Words for the same pin style that collectors, sellers and catalogues use
 * interchangeably (#944). The describe step says "chibi" where the catalogue
 * says "Animated Cuties", so a search for one also tries the others.
 */
const STYLE_WORD_GROUPS: string[][] = [
  ["chibi", "cuties", "cutie", "kawaii"],
];

/**
 * Other words for the style words among `keywords`, not already present,
 * at most `max`. Matched case-insensitively on whole keywords and on words
 * inside a keyword ("chibi style" → cuties, cutie, kawaii).
 */
export function styleSynonyms(keywords: string[], max = 2): string[] {
  const have = new Set(keywords.map((k) => k.trim().toLowerCase()));
  const words = new Set([...have].flatMap((k) => k.split(/[^a-z0-9]+/)).filter(Boolean));
  const out: string[] = [];
  for (const group of STYLE_WORD_GROUPS) {
    if (!group.some((w) => words.has(w))) continue;
    for (const w of group) if (!have.has(w) && !words.has(w) && !out.includes(w)) out.push(w);
  }
  return out.slice(0, max);
}

const charactersOf = (p: CataloguePin): string[] => [
  ...(p.mainCharacter ? [p.mainCharacter] : []),
  ...(p.characters ?? []),
  ...(p.allCharacters ?? "").split(/[;,]/),
].map((c) => c.trim().toLowerCase()).filter(Boolean);

/**
 * Candidates showing one of `characters` that have a real catalogue photo,
 * skipping `exclude`, at most `max` (#944). Those whose title or set share
 * the most words with the description's `keywords` (and their style
 * synonyms) come first; ties keep candidate order.
 *
 * The ranking reads titles only, so among hundreds of pins of one character
 * the right one can miss its top few and never reach the picture check —
 * even when it is one of the few with a photo. Photos are scarce, so giving
 * a handful of these a place in the comparison is cheap and is exactly
 * where comparing pictures decides.
 */
export function photoPeers(
  candidates: CataloguePin[],
  characters: string[],
  exclude: Set<string>,
  max = 3,
  keywords: string[] = [],
): CataloguePin[] {
  const wanted = characters.map((c) => c.trim().toLowerCase()).filter((c) => c.length >= 2);
  if (!wanted.length || max <= 0) return [];
  const words = [...new Set([...keywords, ...styleSynonyms(keywords, 4)]
    .flatMap((k) => k.toLowerCase().split(/[^a-z0-9]+/))
    .filter((w) => w.length >= 3 && !wanted.includes(w)))];
  const seen = new Set<string>();
  const peers: Array<{ p: CataloguePin; score: number; i: number }> = [];
  candidates.forEach((p, i) => {
    if (!p.imageUrl || exclude.has(p.id) || seen.has(p.id)) return;
    const title = (p.title ?? "").toLowerCase();
    if (!wanted.some((w) => charactersOf(p).includes(w) || title.includes(w))) return;
    seen.add(p.id);
    const text = `${title} ${(p.collection ?? "").toLowerCase()}`;
    peers.push({ p, i, score: words.filter((w) => text.includes(w)).length });
  });
  return peers.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, max).map((x) => x.p);
}
