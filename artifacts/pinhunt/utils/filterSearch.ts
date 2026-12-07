/**
 * Forgiving search for filter lists (sets, years, editions) in FilterSheet.
 *
 * Collectors type set names the way they say them, not as stored:
 * "wdw hidden disney 2026" for "WDW Hidden Disney Series 2026 Wave A",
 * "hidden disney walt disney world" for "WDW Hidden Disney…". So a label
 * matches when every typed word appears in it, in any order, after:
 *  - case, accents and punctuation are ignored ("Mickey's" = "mickeys", "-" = " ");
 *  - park short forms and full names count as each other (WDW = Walt Disney World);
 *  - a filler word ("series", "set", "pins", "the"…) may be left out of the label;
 *  - a word of 5+ letters may be one letter off ("hiden", "disnye").
 * Best matches come first: the whole phrase, then every word starting a word,
 * then the rest; the list order is kept within each group.
 */

const PARKS: Array<[string, string]> = [
  ['wdw', 'walt disney world'],
  ['dlr', 'disneyland resort'],
  ['dlp', 'disneyland paris'],
  ['dlrp', 'disneyland resort paris'],
  ['dca', 'disney california adventure'],
  ['hkdl', 'hong kong disneyland'],
  ['tdr', 'tokyo disney resort'],
  ['sdr', 'shanghai disney resort'],
  ['wdi', 'walt disney imagineering'],
];

// Edition short forms. "le" is also a French word ("Le Château…"), so these
// only stand for the edition when written in capitals in a label ("LE 2025"),
// and typing "limited edition" is never shortened to "le" (so it can't match
// "Le Château"). Typing "le" itself matches the edition or the word.
const EDITIONS: Array<[string, string]> = [
  ['le', 'limited edition'],
  ['lr', 'limited release'],
  ['oe', 'open edition'],
];
const EDITION_FULL = new Map(EDITIONS);

// A short form matches whole words only: "le" must not match "castle" or "release".
const SHORT_FORMS = new Set(PARKS.map(([short]) => short));

const FILLER = new Set(['series', 'set', 'sets', 'collection', 'pin', 'pins', 'the', 'of', 'and', 'a']);

export function normaliseForSearch(s: string): string {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The label as searchable words, with park short forms and full names added for each other. */
function haystack(label: string): string {
  const base = normaliseForSearch(label);
  const padded = ` ${base} `;
  const extra: string[] = [];
  for (const [short, full] of PARKS) {
    if (padded.includes(` ${short} `)) extra.push(full);
    if (padded.includes(` ${full} `)) extra.push(short);
  }
  for (const [short, full] of EDITIONS) {
    if (new RegExp(`(^|[^A-Za-z])${short.toUpperCase()}([^A-Za-z]|$)`).test(label)) extra.push(full);
  }
  return extra.length ? `${base} ${extra.join(' ')}` : base;
}

// ~13k set names are searched on every key press: prepare each label once.
const preparedLabels = new Map<string, { hay: string; hayWords: string[] }>();
function prepared(label: string) {
  let p = preparedLabels.get(label);
  if (!p) {
    const hay = haystack(label);
    p = { hay, hayWords: hay.split(' ') };
    if (preparedLabels.size > 50_000) preparedLabels.clear();
    preparedLabels.set(label, p);
  }
  return p;
}

/** Typed words, with a typed full park name folded to its short form (so it matches either). */
function queryWords(query: string): string[] {
  let q = ` ${normaliseForSearch(query)} `;
  for (const [short, full] of PARKS) q = q.split(` ${full} `).join(` ${short} `);
  const words = q.split(' ').filter(Boolean);
  const kept = words.filter(w => !FILLER.has(w));
  return kept.length ? kept : words;
}

/** At most one letter added, removed or changed. */
function withinOne(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else {
      // A swap of two neighbouring letters ("disnye") counts as one slip.
      if (a[i + 1] === b[j] && a[i] === b[j + 1] && a.slice(i + 2) === b.slice(j + 2)) return true;
      i++; j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

function wordMatches(word: string, hay: string, hayWords: string[]): 0 | 1 | 2 {
  const edition = EDITION_FULL.get(word);
  if (edition) return ` ${hay} `.includes(` ${edition} `) || hayWords.includes(word) ? 2 : 0;
  if (SHORT_FORMS.has(word)) return hayWords.includes(word) ? 2 : 0;
  if (hayWords.some(w => w.startsWith(word))) return 2;
  if (hay.includes(word)) return 1;
  if (word.length >= 5 && !/^\d+$/.test(word)
    && hayWords.some(w => withinOne(word, w) || (w.length > word.length && withinOne(word, w.slice(0, word.length))))) return 1;
  return 0;
}

/** Items whose label matches the query, best first. An empty query returns the items unchanged. */
export function filterByLabel<T extends { label: string }>(items: T[], query: string): T[] {
  const words = queryWords(query);
  if (words.length === 0) return items;
  const phrase = normaliseForSearch(query);
  const groups: [T[], T[], T[]] = [[], [], []];
  for (const item of items) {
    const { hay, hayWords } = prepared(item.label);
    let allPrefix = true;
    let ok = true;
    for (const w of words) {
      const m = wordMatches(w, hay, hayWords);
      if (m === 0) { ok = false; break; }
      if (m === 1) allPrefix = false;
    }
    if (!ok) continue;
    if (phrase && ` ${hay}`.includes(` ${phrase}`)) groups[0].push(item); // the phrase, from a word start
    else if (allPrefix) groups[1].push(item);
    else groups[2].push(item);
  }
  return [...groups[0], ...groups[1], ...groups[2]];
}
