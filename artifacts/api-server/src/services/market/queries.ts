/**
 * Search-query building and per-pin search planning for marketplace adapters
 * (SG-03, #406).
 *
 * - English sources lead with a short keyword search from the title, then
 *   reuse v1 `buildSearchQueries` (eBay Browse v1 is unchanged).
 * - French sources lead with "pin's <short keywords>", then French phrasing
 *   ("pin's Disney …", "pin Disney …") and the v1 queries.
 * - `planPinSearches` de-duplicates a pin's searches across adapters by
 *   `searchKey`, so the same paid search is never run twice for one pin, and
 *   reports the worst-case credit cost before anything is called.
 */
import type { CataloguePin } from "@workspace/pin-repository";
import { normaliseQueryKey, type MarketplaceAdapter } from "./adapter";
import { buildSearchQueries, isSetRecord, recordEditionKind } from "./matching";

/** Trim, collapse whitespace, drop empties and case-insensitive duplicates, cap. */
export function dedupeQueries(candidates: string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const q of candidates) {
    const key = normaliseQueryKey(q);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(q.replace(/\s+/g, " ").trim());
    if (out.length >= max) break;
  }
  return out;
}

// Words that narrow a marketplace search without helping it find the pin:
// brand and filler words, park codes, edition wording. Years are dropped too
// (other numbers, as in "101 Dalmatians", are kept). The matcher still checks
// all of these.
const SHORT_QUERY_DROP = new Set([
  "disney", "pin", "pins", "pin's", "series", "collection", "characters", "character",
  "the", "with", "and", "of", "a", "an", "le", "lr", "oe", "limited", "edition", "release", "open",
  "wdw", "dlr", "dlp", "dl", "dca", "dlrp", "hkdl", "tdr", "sdr", "dsf", "dsss", "wdi",
]);
const SHORT_QUERY_WORDS = 5;

/**
 * A short keyword search from the catalogue title (#411 pilot: full titles
 * often find nothing). The last " - " part (usually the pin's own name) comes
 * first, then the other parts from the end backwards; filler, years and park
 * codes are dropped; at most 5 words, then "pin".
 * "Hidden Mickey 2013 WDW - Characters - Tinker Bell" → "Tinker Bell Hidden Mickey pin".
 */
export function shortKeywordQuery(pin: CataloguePin): string | null {
  const words = titleKeywords(pin.title, SHORT_QUERY_WORDS, SHORT_QUERY_DROP);
  return words.length ? words.join(" ") : null;
}

/** The shortKeywordQuery word walk: last " - " part first, filler and years dropped, case-insensitive dedupe. */
function titleKeywords(title: string, max: number, drop: ReadonlySet<string>): string[] {
  const parts = title.split(/\s+[-–—|:]\s+/).reverse();
  const seen = new Set<string>();
  const words: string[] = [];
  for (const part of parts) {
    for (const raw of part.split(/[^\p{L}\p{N}'’]+/u)) {
      const w = raw.replace(/^['’]+|['’]+$/g, "");
      const key = w.toLowerCase();
      if (!w || drop.has(key) || /^(19|20)\d\d$/.test(w) || seen.has(key)) continue;
      seen.add(key);
      words.push(w);
      if (words.length >= max) break;
    }
    if (words.length >= max) break;
  }
  return words;
}

/** English queries: the short keyword search, then v1 `buildSearchQueries`, capped at `max`. */
export function buildEnglishQueries(pin: CataloguePin, max = 3): string[] {
  const short = shortKeywordQuery(pin);
  return dedupeQueries([...(short ? [`${short} pin`] : []), ...buildSearchQueries(pin)], Math.max(0, max));
}

/** French queries: "pin's <short keywords>", "pin's Disney <title> [LE n]", "pin Disney <title>", then v1. */
export function buildFrenchQueries(pin: CataloguePin, max = 3): string[] {
  const le = pin.limitedEditionSize ? `LE ${pin.limitedEditionSize}` : "";
  const short = shortKeywordQuery(pin);
  return dedupeQueries(
    [
      ...(short ? [`pin's ${short}`] : []),
      `pin's Disney ${pin.title} ${le}`,
      `pin Disney ${pin.title}`,
      ...buildSearchQueries(pin),
    ],
    Math.max(0, max),
  );
}

// ─── Enriched query (#1118, launch-audit 19e §1.3) ──────────────────────────
//
// Behind MARKET_QUERY_STRATEGY=enriched (search-config.ts); "title" (the
// default) keeps shortKeywordQuery. Shape of q1:
//   core (title keywords, ≤4) + maker + distinctive set words + "LE n" + "pin" + minus-words
// and, when q1 returns no rows at all, one fallback: the title query with the
// same minus-words. No year is ever added: eBay titles are inconsistent and
// the matcher checks it.

/** Words that make a title useless on its own ("Unopened Box"): the set name carries the query. */
const GENERIC_TITLES = new Set([
  "unopened box", "sealed box", "box", "mystery box", "blind box", "framed set", "complete set",
  "card", "pin card", "booster", "booster pack",
]);
/** Extra filler for the enriched core (the title already lost SHORT_QUERY_DROP words). */
const CORE_DROP = new Set([...SHORT_QUERY_DROP, "set", "mystery", "blind", "box", "unopened", "sealed"]);
/** Filler in set names: retail wording, set words, stop-words. "mystery" is a last resort (below). */
const SET_FILLER = new Set([
  ...SHORT_QUERY_DROP, "mystery", "blind", "box", "boxes", "set", "sets", "exclusive", "exclusives", "pack", "packs",
  "friends", "event", "events", "attraction", "attractions", "anniversaries", "wave", "in", "on", "at", "for",
  "to", "from", "by", "part", "vol", "volume", "edition", "editions", "unknown", "misc", "miscellaneous", "other",
  "pin's", "badge", "badges",
]);
/** Two-word names that only mean something together. */
const SET_PHRASES: ReadonlyArray<readonly [string, string]> = [["hidden", "mickey"], ["tsum", "tsum"]];
/** Words outside the core + maker + set budget: "LE n", "pin" and minus-words are extra. */
export const ENRICHED_MAX_POSITIVE_WORDS = 6;
export const ENRICHED_MAX_CORE_WORDS = 4;
/** "LE n" is added only for editions this small (sellers often omit "LE 5000"). */
export const ENRICHED_MAX_LE_SIZE = 3000;
export const ENRICHED_MAX_MINUS_WORDS = 3;

/** Maker / retailer phrases removed from set words (the inferred maker is added once instead). */
const MAKER_WORDS_RE = /\b(loungefly|boxlunch|hot\s+topic|figpin|disneyland\s+(?:resort\s+)?paris|disney\s+store(?:\s+uk)?|dlp|dlrp)\b/gi;

export interface EnrichedQuery {
  /** The first search. */
  q1: string;
  /** Run only when q1 returns no rows; null when it would repeat q1. */
  fallback: string | null;
  core: string[];
  maker: string | null;
  setWords: string[];
  edition: string | null;
  minusWords: string[];
}

const lower = (s: string) => s.toLowerCase();
const normaliseText = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The title is only a product word ("Unopened Box", "Framed Set"). */
export function isGenericTitle(pin: Pick<CataloguePin, "title">): boolean {
  return GENERIC_TITLES.has(normaliseText(pin.title));
}

/**
 * The maker or retailer word sellers use, inferred from origin and set name
 * (manufacturer is empty on the catalogue, and brand is always "Disney").
 * Origin wins over the set name ("Loungefly" origin + "Hot Topic – …" set → Loungefly).
 */
export function inferMaker(pin: Pick<CataloguePin, "origin" | "collection" | "manufacturer">): string | null {
  const origin = pin.origin ?? "";
  const set = pin.collection ?? "";
  const maker = pin.manufacturer ?? "";
  if (/loungefly/i.test(origin) || /loungefly/i.test(maker) || /^\s*loungefly\b/i.test(set)) return "Loungefly";
  if (/figpin/i.test(`${origin} ${maker} ${set}`)) return "FiGPiN";
  if (/disneyland\s+(?:resort\s+)?paris|\bdlp\b|\bdlrp\b/i.test(origin)) return "Disneyland Paris";
  if (/disney\s+store\s+uk|\bds\s*uk\b/i.test(origin)) return "Disney Store";
  if (/\bboxlunch\b/i.test(set)) return "BoxLunch";
  if (/\bhot\s+topic\b/i.test(set)) return "Hot Topic";
  if (/\bPALM\b/.test(set)) return "PALM";
  if (/disneyland\s+(?:resort\s+)?paris|\bDLP\b/.test(set)) return "Disneyland Paris";
  return null;
}

/** The enriched core: title keywords (≤4), "Mouse" dropped after Mickey/Minnie in long titles; empty for generic titles. */
function enrichedCore(pin: CataloguePin): string[] {
  if (isGenericTitle(pin)) return [];
  let words = titleKeywords(pin.title, 50, CORE_DROP);
  if (words.length > 3) {
    words = words.filter((w, i) => !(lower(w) === "mouse" && i > 0 && /^(mickey|minnie)$/i.test(words[i - 1])));
  }
  return words.slice(0, ENRICHED_MAX_CORE_WORDS);
}

/** Set-name units (a word, or a phrase like "Hidden Mickey"), phrases first, then the last " – " part first. */
function setUnits(set: string, seen: ReadonlySet<string>): { units: string[][]; mystery: boolean; blindBox: boolean } {
  const text = set.replace(MAKER_WORDS_RE, " ").replace(/\bPALM\b/g, " ");
  const norm = normaliseText(set);
  const mystery = /\bmystery\b/.test(norm);
  const blindBox = /\bblind\s+box/.test(norm);
  const phrases: string[][] = [];
  const singles: string[][] = [];
  const taken = new Set<string>();
  for (const part of text.split(/\s*[-–—|:]\s+|\s+[-–—|]\s*|:/).reverse()) {
    const toks = part.split(/[^\p{L}\p{N}'’]+/u).map(t => t.replace(/^['’]+|['’]+$/g, "")).filter(Boolean);
    for (let i = 0; i < toks.length; i++) {
      const a = lower(toks[i]);
      const b = toks[i + 1] ? lower(toks[i + 1]) : "";
      const phrase = SET_PHRASES.find(([x, y]) => x === a && y === b);
      if (phrase) {
        const key = `${a} ${b}`;
        if (!taken.has(key) && !(seen.has(a) && seen.has(b))) phrases.push([toks[i], toks[i + 1]]);
        taken.add(key);
        taken.add(a);
        taken.add(b);
        i += 1;
        continue;
      }
      if (SET_FILLER.has(a) || /^(19|20)\d\d$/.test(a) || /['’]s$/.test(a) || a.length < 2 || seen.has(a) || taken.has(a)) continue;
      taken.add(a);
      singles.push([toks[i]]);
    }
  }
  return { units: [...phrases, ...singles], mystery, blindBox };
}

/** Minus-words aimed at variant_not_in_record rejections; never one the record itself is. */
export function enrichedMinusWords(pin: CataloguePin): string[] {
  const title = normaliseText(pin.title);
  const all = normaliseText(`${pin.title} ${pin.collection ?? ""}`);
  const generic = isGenericTitle(pin);
  const setRecord = isSetRecord(pin);
  const out: string[] = [];
  if (!/\b(lot|lots|bundle)\b/.test(title)) out.push("-lot");
  if (!/\bjumbo\b/.test(all) && !generic && !setRecord) out.push("-jumbo");
  if (/\b(mystery|blind)\b/.test(all) && !/\bchaser\b/.test(title) && !generic) out.push("-chaser");
  return out.slice(0, ENRICHED_MAX_MINUS_WORDS);
}

/**
 * The enriched search for one pin (English eBay sold searches), or null when
 * the record gives no positive words at all (the caller keeps the title query).
 * Pure.
 */
export function enrichedQuery(pin: CataloguePin): EnrichedQuery | null {
  const core = enrichedCore(pin);
  const seen = new Set(core.map(lower));
  let maker = inferMaker(pin);
  if (maker && maker.split(" ").every(w => seen.has(lower(w)))) maker = null;
  if (maker) for (const w of maker.split(" ")) seen.add(lower(w));
  const generic = isGenericTitle(pin);
  const { units, mystery, blindBox } = setUnits(pin.collection ?? "", seen);
  const unitCap = generic ? 4 : core.length <= 2 ? 3 : 1;
  let words = core.length + (maker ? maker.split(" ").length : 0);
  const setWords: string[] = [];
  let used = 0;
  for (const u of units) {
    if (used >= unitCap) break;
    if (words + u.length > ENRICHED_MAX_POSITIVE_WORDS) continue;
    setWords.push(...u);
    words += u.length;
    used += 1;
  }
  // Nothing distinctive: the caller keeps the title query.
  if (words === 0) return null;
  // A mystery set with little else to go on: "Mickey Mouse Selfie Mystery".
  if (generic) {
    const product = blindBox ? ["blind", "box"] : mystery ? ["mystery", "box"] : [];
    if (product.length && words + product.length <= ENRICHED_MAX_POSITIVE_WORDS) {
      setWords.push(...product);
      words += product.length;
    }
  } else if (mystery && used < 2 && !seen.has("mystery") && words < ENRICHED_MAX_POSITIVE_WORDS) {
    setWords.push("Mystery");
    words += 1;
  }
  const le = pin.limitedEditionSize;
  const edition = le && Number.isInteger(le) && le > 0 && le <= ENRICHED_MAX_LE_SIZE && recordEditionKind(pin) === "LE" && words <= 7
    ? `LE ${le}`
    : null;
  const minusWords = enrichedMinusWords(pin);
  const q1 = [...core, ...(maker ? [maker] : []), ...setWords, ...(edition ? [edition] : []), "pin", ...minusWords].join(" ");
  // A generic title ("Unopened Box pin") is no search at all: no fallback.
  const short = generic ? null : shortKeywordQuery(pin);
  let fallback: string | null = short ? [short, "pin", ...minusWords].join(" ") : null;
  if (fallback && normaliseQueryKey(fallback) === normaliseQueryKey(q1)) fallback = null;
  return { q1, fallback, core, maker, setWords, edition, minusWords };
}

/** English queries for the enriched strategy: q1, then the usual title/v1 queries, capped at `max`. */
export function buildEnrichedEnglishQueries(pin: CataloguePin, max = 3): string[] {
  const e = enrichedQuery(pin);
  return dedupeQueries([...(e ? [e.q1] : []), ...buildEnglishQueries(pin, max)], Math.max(0, max));
}

/** The enriched fallback search (at most one), or none when q1 is the title query already. */
export function enrichedFallbackQueries(pin: CataloguePin): string[] {
  const e = enrichedQuery(pin);
  return e?.fallback ? [e.fallback] : [];
}

export interface PlannedSearch {
  adapter: MarketplaceAdapter;
  query: string;
  key: string;
  /** Run only if this adapter's earlier searches for the pin all returned no rows (#1118). */
  fallback?: true;
}

export interface PinSearchPlan {
  searches: PlannedSearch[];
  /** Queries dropped because an earlier planned search has the same key. */
  skippedDuplicates: Array<{ sourceId: string; query: string; key: string }>;
  /** Worst-case credits if every planned search runs (fallbacks included). */
  credits: number;
}

export interface PlanOptions {
  /** Stop adding paid searches once this many credits are planned. */
  creditLimit?: number;
}

/**
 * Plan every search for one pin across `adapters`, in adapter order (the
 * registry orders them by priority). Free searches (0 credits) are always
 * planned; paid ones stop at `creditLimit`.
 */
export function planPinSearches(
  pin: CataloguePin,
  adapters: readonly MarketplaceAdapter[],
  opts: PlanOptions = {},
): PinSearchPlan {
  const searches: PlannedSearch[] = [];
  const skippedDuplicates: PinSearchPlan["skippedDuplicates"] = [];
  const seen = new Set<string>();
  let credits = 0;
  for (const adapter of adapters) {
    const primary = adapter.buildQueries(pin).map(query => ({ query, fallback: false }));
    const fallbacks = (adapter.fallbackQueries?.(pin) ?? []).map(query => ({ query, fallback: true }));
    for (const { query, fallback } of [...primary, ...fallbacks]) {
      const key = adapter.searchKey(query);
      if (seen.has(key)) {
        skippedDuplicates.push({ sourceId: adapter.sourceId, query, key });
        continue;
      }
      const cost = adapter.creditsPerSearch;
      if (cost > 0 && opts.creditLimit !== undefined && credits + cost > opts.creditLimit) continue;
      seen.add(key);
      credits += cost;
      searches.push(fallback ? { adapter, query, key, fallback: true } : { adapter, query, key });
    }
  }
  return { searches, skippedDuplicates, credits };
}
