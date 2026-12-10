/**
 * Auto-confirm for the Bulk Image Matcher: which suggested photos are safe to
 * confirm without a person looking at them.
 *
 * The photo match alone isn't enough: near-identical siblings (same artwork,
 * another year, LE size or park) can match at 99%. So a photo qualifies only
 * when two independent signals agree:
 *   - the photo match is "confident" with a top confidence of 99% or more,
 *     was checked against a reference picture, and the photo shows one pin;
 *   - the seller's listing (its text, matched to the catalogue before the
 *     photo was) points first to that same pin, and the listing's year and LE
 *     size don't contradict the pin's.
 * A vague title (precheck "ambiguous": it fits several catalogue pins, e.g.
 * "Disney 2025 Rapunzel LE 400 pin") can't single one out, so there the
 * listing only has to rank the photo's pin among its top few
 * (ambiguousTopN(): AUTO_CONFIRM_AMBIGUOUS_TOP_N, or the env var of the same
 * name; 1 restores the strict rule) — and the year and LE size checks still
 * apply. Photos confirmed that way are marked via "ambiguous_top_n" so they can
 * be found and reviewed later.
 * A clear title that points to another pin still holds the photo back.
 * Everything else stays in Review. Nothing here publishes.
 */

export const AUTO_CONFIRM_MIN_CONFIDENCE = 99;
/** For a vague ("ambiguous") listing title: how far down its ranked pins the photo's pin may be. */
export const AUTO_CONFIRM_AMBIGUOUS_TOP_N = 5;

/**
 * The top-N in force: env AUTO_CONFIRM_AMBIGUOUS_TOP_N (a whole number 1–20)
 * when set, else AUTO_CONFIRM_AMBIGUOUS_TOP_N. Set it to 1 to go back to
 * "the listing's first pin only" for vague titles too.
 */
export function ambiguousTopN(env: Record<string, string | undefined> = process.env): number {
  const raw = env.AUTO_CONFIRM_AMBIGUOUS_TOP_N?.trim();
  if (!raw) return AUTO_CONFIRM_AMBIGUOUS_TOP_N;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 20 ? n : AUTO_CONFIRM_AMBIGUOUS_TOP_N;
}

export interface AutoConfirmItem {
  status: string;
  match_band: string | null;
  top_confidence: number | null;
  candidates: Array<{ pinhuntId: string }> | null;
  /** The match was checked against a reference picture (as "Confirm all confident"). */
  match_verified?: boolean | null;
  /** description.pinCount: how many pins the photo shows. */
  pinCount?: number | null;
  /** description.hint.candidates: the listing's catalogue pins, best first. */
  hintCandidates?: string[] | null;
}

export interface AutoConfirmListing {
  release_year: number | null;
  edition_size: number | null;
  catalogue_check: string | null;
  catalogue_candidates: Array<{ pinhuntId?: string; score?: number | null }> | null;
}

export interface AutoConfirmPin {
  releaseYear?: number | null;
  limitedEditionSize?: number | null;
}

export type AutoConfirmVerdict =
  /** via: "listing_top" when the listing's first pin is the photo's pin; "ambiguous_top_n" when only the vague-title top-N rule let it through. */
  | { ok: true; pinhuntId: string; via: "listing_top" | "ambiguous_top_n" }
  | { ok: false; reason: "not_suggested" | "not_confident" | "not_verified" | "several_pins" | "no_listing" | "listing_disagrees" | "listing_not_one_pin" | "year_differs" | "edition_size_differs" | "pin_missing" };

/** The listing's catalogue pins, best first: by score, else the hinted order. */
export function listingRankedPins(listing: AutoConfirmListing | null, hintCandidates?: string[] | null): string[] {
  const scored = (listing?.catalogue_candidates ?? [])
    .filter((c): c is { pinhuntId: string; score?: number | null } => typeof c?.pinhuntId === "string")
    .map((c, i) => ({ id: c.pinhuntId, score: typeof c.score === "number" ? c.score : -Infinity, i }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  if (scored.length) return scored.map((c) => c.id);
  return (hintCandidates ?? []).filter((id) => typeof id === "string");
}

/** The listing's best catalogue pin: the highest scored, else the first hinted. */
export function listingBestPin(listing: AutoConfirmListing | null, hintCandidates?: string[] | null): string | null {
  return listingRankedPins(listing, hintCandidates)[0] ?? null;
}

/** The photo's top match, if this photo may be confirmed automatically. */
export function autoConfirmTarget(item: AutoConfirmItem): string | null {
  if (item.status !== "suggested") return null;
  if (item.match_band !== "confident" || (item.top_confidence ?? 0) < AUTO_CONFIRM_MIN_CONFIDENCE) return null;
  return item.candidates?.[0]?.pinhuntId ?? null;
}

export function autoConfirmVerdict(item: AutoConfirmItem, listing: AutoConfirmListing | null, pin: AutoConfirmPin | null, topN: number = ambiguousTopN()): AutoConfirmVerdict {
  if (item.status !== "suggested") return { ok: false, reason: "not_suggested" };
  const top = autoConfirmTarget(item);
  if (!top) return { ok: false, reason: "not_confident" };
  if ((item.pinCount ?? 1) > 1) return { ok: false, reason: "several_pins" };
  if (!item.match_verified) return { ok: false, reason: "not_verified" };
  if (!listing && !item.hintCandidates?.length) return { ok: false, reason: "no_listing" };
  if (listing?.catalogue_check === "not_a_pin" || listing?.catalogue_check === "possible_new_pin") return { ok: false, reason: "listing_not_one_pin" };
  const ranked = listingRankedPins(listing, item.hintCandidates);
  if (!ranked.length) return { ok: false, reason: "no_listing" };
  const vagueTitle = listing?.catalogue_check === "ambiguous";
  const agrees = vagueTitle ? ranked.slice(0, topN).includes(top) : ranked[0] === top;
  if (!agrees) return { ok: false, reason: "listing_disagrees" };
  if (!pin) return { ok: false, reason: "pin_missing" };
  if (listing?.release_year && pin.releaseYear && listing.release_year !== pin.releaseYear) return { ok: false, reason: "year_differs" };
  if (listing?.edition_size && pin.limitedEditionSize && listing.edition_size !== pin.limitedEditionSize) return { ok: false, reason: "edition_size_differs" };
  return { ok: true, pinhuntId: top, via: ranked[0] === top ? "listing_top" : "ambiguous_top_n" };
}

/**
 * Which ready photos "Yes to all" confirms. Without onlyIds: all of them (the old behaviour).
 * With onlyIds: only those the admin was shown, so photos that background matching made
 * eligible after the banner appeared are left for the next check.
 */
export function pickAutoConfirm<T extends { row: { id: string } }>(ready: T[], onlyIds: unknown): T[] {
  if (!Array.isArray(onlyIds)) return ready;
  const want = new Set(onlyIds.filter((x): x is string => typeof x === "string"));
  return ready.filter((r) => want.has(r.row.id));
}

/** Most ids "Yes to all" may name; the route reads at most 5000 suggested photos per batch. */
export const MAX_ONLY_IDS = 5000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** onlyIds from the request body: undefined when absent, "invalid" for anything but an array of up to MAX_ONLY_IDS UUIDs. */
export function parseOnlyIds(raw: unknown): string[] | undefined | "invalid" {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.length > MAX_ONLY_IDS) return "invalid";
  return raw.every((x) => typeof x === "string" && UUID_RE.test(x)) ? (raw as string[]) : "invalid";
}
