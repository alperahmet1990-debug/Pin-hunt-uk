/**
 * Draft pins for Bulk Image Matcher photos with no catalogue match.
 *
 * A draft is a catalogue pin in `pending_review` (verification
 * `needs_source_verification`, so collectors never see it), filled from what
 * was read from the seller's listing, and pointing back to its photo through
 * external_identifiers.bulkImageItemId. The photo stays `unmatched` until the
 * admin decides in the Drafts tab:
 *   approve       the pin goes live (active, verified) and the photo is
 *                 confirmed to it, so it is cleaned and published as usual;
 *   use existing  the photo is confirmed to an existing pin, the draft deleted;
 *   reject        the draft is deleted and the photo skipped.
 * promote-seller-matches carries approved drafts to production with their
 * photos, like any pin made with "Create new pin".
 */

/** Listing fields a draft is filled from (seller_items). */
export interface DraftListing {
  title: string | null;
  listing_url: string | null;
  pin_name: string | null;
  characters: string[] | null;
  franchise: string | null;
  release_year: number | null;
  edition_type: string | null;
  edition_size: number | null;
  release_location: string | null;
  series: string | null;
  set_name: string | null;
  catalogue_check: string | null;
}

/** Listings that are not one pin (a set, a lot, a board) never get a draft. */
export const NO_DRAFT_CHECKS = ["not_a_pin"];

/** "Limited Edition 2000" / "LE" / "Limited Release" → the catalogue's edition values. */
export function editionFromListing(type: string | null, size: number | null): string | undefined {
  const t = (type ?? "").toLowerCase();
  if (/limited release/.test(t)) return "limited_release";
  if (/limited edition|\ble\b/.test(t)) return "limited_edition";
  if (/open/.test(t)) return "open_edition";
  if (/mystery/.test(t)) return "mystery";
  if (/hidden/.test(t)) return "hidden_disney";
  return size ? "limited_edition" : undefined;
}

export interface DraftPinInput {
  pinhuntId: string;
  title: string;
  brand: string;
  collection: string;
  characters: string[];
  releaseYear?: number;
  limitedEditionSize?: number;
  origin?: string;
  edition?: string;
  externalIdentifiers: Record<string, string>;
  verificationStatus: "needs_source_verification";
  status: "pending_review";
}

/** The draft pin for one photo, or null when the listing can't name a pin. */
export function draftFromListing(itemId: string, pinhuntId: string, l: DraftListing | null): DraftPinInput | null {
  if (!l || (l.catalogue_check && NO_DRAFT_CHECKS.includes(l.catalogue_check))) return null;
  const title = (l.pin_name ?? l.title ?? "").trim().slice(0, 200);
  if (!title) return null;
  const ids: Record<string, string> = { bulkImageItemId: itemId };
  if (l.listing_url) ids.sellerListingUrl = l.listing_url;
  if (l.title) ids.sellerListingTitle = l.title.slice(0, 300);
  const input: DraftPinInput = {
    pinhuntId,
    title,
    brand: (l.franchise ?? "").trim(),
    collection: (l.series ?? l.set_name ?? "").trim(),
    characters: (l.characters ?? []).filter((c) => typeof c === "string" && c.trim()).slice(0, 8),
    externalIdentifiers: ids,
    verificationStatus: "needs_source_verification",
    status: "pending_review",
  };
  if (l.release_year) input.releaseYear = l.release_year;
  if (l.edition_size) input.limitedEditionSize = l.edition_size;
  if (l.release_location) input.origin = l.release_location;
  const edition = editionFromListing(l.edition_type, l.edition_size);
  if (edition) input.edition = edition;
  return input;
}

/** A new PinHunt id (PHUK- and 8 digits), as the admin pin editor makes them. */
export function newPinhuntId(random: () => number = Math.random): string {
  return `PHUK-${String(Math.floor(random() * 99_999_999) + 1).padStart(8, "0")}`;
}

/** Fields the admin may change when approving a draft. */
export interface DraftEdits {
  title?: string; brand?: string; collection?: string; characters?: string[];
  releaseYear?: number | null; limitedEditionSize?: number | null; origin?: string; edition?: string;
}

/** Clean the edits sent with "Approve": trimmed strings, sane numbers, nothing else. */
export function cleanDraftEdits(body: unknown): DraftEdits {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);
  const num = (v: unknown, min: number, max: number) => {
    const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
    return Number.isInteger(n) && n >= min && n <= max ? n : undefined;
  };
  const out: DraftEdits = {};
  const title = str(b.title);
  if (title) out.title = title;
  for (const k of ["brand", "collection", "origin", "edition"] as const) {
    const v = str(b[k]);
    if (v !== undefined) out[k] = v;
  }
  if (Array.isArray(b.characters)) out.characters = b.characters.map((c) => str(c, 80)).filter((c): c is string => !!c).slice(0, 8);
  else if (typeof b.characters === "string") out.characters = b.characters.split(",").map((c) => c.trim()).filter(Boolean).slice(0, 8);
  const year = num(b.releaseYear, 1950, 2100);
  if (year !== undefined) out.releaseYear = year;
  const le = num(b.limitedEditionSize, 1, 100_000);
  if (le !== undefined) out.limitedEditionSize = le;
  return out;
}
