/**
 * Review of what the eBay seller pipeline added to the catalogue (9 Dec 2026).
 *
 * Admin → Bulk Image Matcher → Review eBay additions. The maintainer looks at
 * each addition once and either confirms it (it stays, and leaves the queue)
 * or removes it:
 *
 *   Photos     seller photos the matcher published: bulk_image_items that a
 *              seller_photos row points at (seller_photos.bulk_item_id).
 *              Remove = takeDownPhoto (#1010): the pin goes back to its
 *              earlier photo or to none.
 *   Waiting    seller photos confirmed but never published (confirmed /
 *              cleaning / cleaned). The screen publishes or rejects them one
 *              at a time with the existing /items/:id/publish and /skip routes.
 *   New pins   pins the matcher created from a seller listing ("Create new
 *              pin" or a draft): external_identifiers.sellerListingUrl, and
 *              not a draft still waiting (status pending_review). Remove =
 *              hide from the catalogue (is_searchable false, catalogue_status
 *              'archived'); collectors who own the pin still see it (RLS),
 *              and Undo puts the old values back.
 *
 * Decisions live in catalogue_addition_reviews (migration 115), one row per
 * photo or pin. Without that table every call fails with ReviewTableMissingError.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PinRepository } from "@workspace/pin-repository";
import { isOwnPublicUrl } from "./ownUrl";
import { takeDownPhoto } from "./publishedPhotos";

export const REVIEW_TABLE = "catalogue_addition_reviews";
export type ReviewKind = "photo" | "pin";
export type ReviewDecision = "confirmed" | "removed";
export type ReviewState = "to_review" | "confirmed" | "removed";
export const REVIEW_STATES: ReviewState[] = ["to_review", "confirmed", "removed"];
/** Items per page. */
export const REVIEW_PAGE = 30;
/** Rows read per query when loading everything of one kind. */
const CHUNK = 1000;
/** Ids per `.in()` query. */
const IN_CHUNK = 200;

export class ReviewError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 503) {
    super(message);
    this.name = "ReviewError";
  }
}

export class ReviewTableMissingError extends ReviewError {
  constructor() {
    super("Reviews can't be saved yet: run migration 115 (catalogue_addition_reviews) on this database.", 503);
    this.name = "ReviewTableMissingError";
  }
}

const isMissingTable = (err: { code?: string; message?: string } | null | undefined) =>
  !!err && (err.code === "42P01" || err.code === "PGRST205" || /catalogue_addition_reviews/.test(err.message ?? ""));

function check(table: string, error: { code?: string; message?: string } | null | undefined) {
  if (!error) return;
  if (table === REVIEW_TABLE && isMissingTable(error)) throw new ReviewTableMissingError();
  throw new Error(`${table}: ${error.message}`);
}

type Query = PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> & { range(from: number, to: number): Query };

/** Every row a query returns, a page at a time. */
async function readAll<T>(table: string, build: () => Query): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += CHUNK) {
    const { data, error } = await build().range(from, from + CHUNK - 1);
    check(table, error);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < CHUNK) return out;
  }
}

async function readIn<T>(db: SupabaseClient, table: string, cols: string, col: string, ids: string[]): Promise<T[]> {
  const out: T[] = [];
  const unique = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unique.length; i += IN_CHUNK) {
    const { data, error } = await db.from(table).select(cols).in(col, unique.slice(i, i + IN_CHUNK));
    check(table, error);
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

export interface DecisionRow { kind: ReviewKind; ref_id: string; decision: ReviewDecision; note: string | null; previous: Record<string, unknown> | null; reviewed_at: string }

async function decisions(db: SupabaseClient, kind: ReviewKind): Promise<Map<string, DecisionRow>> {
  const rows = await readAll<DecisionRow>(REVIEW_TABLE, () =>
    db.from(REVIEW_TABLE).select("kind, ref_id, decision, note, previous, reviewed_at").eq("kind", kind) as unknown as Query);
  return new Map(rows.map((r) => [r.ref_id, r]));
}

const stateOf = (d: DecisionRow | undefined): ReviewState => (d ? d.decision : "to_review");

/** Save (or replace) a decision. */
async function decide(db: SupabaseClient, kind: ReviewKind, refId: string, decision: ReviewDecision, adminId: string, note: string | null, previous: Record<string, unknown> | null = null) {
  const row = { decision, note: note ? note.slice(0, 500) : null, previous, reviewed_by: adminId, reviewed_at: new Date().toISOString() };
  const { data, error } = await db.from(REVIEW_TABLE).update(row).eq("kind", kind).eq("ref_id", refId).select("ref_id");
  check(REVIEW_TABLE, error);
  if ((data as unknown[] | null)?.length) return;
  const { error: insErr } = await db.from(REVIEW_TABLE).insert({ kind, ref_id: refId, ...row });
  check(REVIEW_TABLE, insErr);
}

// ── Photos ───────────────────────────────────────────────────────────────────

/** Item statuses of a photo that was confirmed but has never been published. */
export const WAITING_STATUSES = ["confirmed", "cleaning", "cleaned"];

interface ItemRow {
  id: string; batch_id: string; status: string; matched_pinhunt_id: string | null;
  published_at: string | null; replaced_image_url: string | null; cleaned_path: string | null; confirmed_at: string | null;
  original_path: string;
  top_confidence?: number | null; match_band?: string | null; match_verified?: boolean | null; match_method?: string | null;
  candidates?: Array<{ pinhuntId?: string; confidence?: number }> | null;
  pixian_calls?: number | null;
}
interface PinRow {
  id: string; pinhunt_id: string; title: string | null; image_url: string | null; collection: string | null; release_year: number | null;
  edition_type?: string | null; limited_edition_size?: number | null;
}
interface ListingRow {
  id: string; title: string | null; listing_url: string | null; source?: string | null;
  pin_name?: string | null; release_year?: number | null; edition_type?: string | null; edition_size?: number | null;
}

/** Listing sources that are eBay sellers' listings. A seller's own uploaded files ("seller_upload") are not reviewed here. */
export const EBAY_SOURCES = ["ebay_active", "ebay_ended"];
/** An https eBay listing address (any eBay country site). */
export function isEbayUrl(u: unknown): boolean {
  if (typeof u !== "string") return false;
  try {
    const { protocol, hostname } = new URL(u);
    return protocol === "https:" && /(^|\.)ebay\.(com|co\.uk|fr|de|it|es|ca|ie|nl|be|at|ch|pl|com\.au|com\.hk|com\.sg|ph|com\.my|in)$/i.test(hostname);
  } catch { return false; }
}
const isEbay = (l: ListingRow | undefined) => !!l && EBAY_SOURCES.includes(l.source ?? "");

/** What the photo was matched with, and how, for the reviewer (#1198 follow-up). */
export interface MatchInfo {
  /** The matcher's confidence for the confirmed pin, 0–100 (null: picked by search, or not recorded). */
  confidence: number | null;
  band: string | null;
  /** The match was checked against a reference picture. */
  verified: boolean;
  /** suggested_top | suggested_alternative | manual_search */
  method: string | null;
  confirmedAt: string | null;
}
/** What the seller's listing said about the pin. */
export interface ListingInfo { pinName: string | null; year: number | null; edition: string | null }

function matchInfo(i: ItemRow): MatchInfo {
  const c = (i.candidates ?? []).find((x) => x?.pinhuntId === i.matched_pinhunt_id);
  const confidence = typeof c?.confidence === "number" ? Math.round(c.confidence <= 1 ? c.confidence * 100 : c.confidence)
    : i.match_method === "suggested_top" && typeof i.top_confidence === "number" ? i.top_confidence : null;
  return { confidence, band: i.match_band ?? null, verified: !!i.match_verified, method: i.match_method ?? null, confirmedAt: i.confirmed_at };
}

function listingInfo(l: ListingRow | undefined): ListingInfo {
  const edition = [l?.edition_type, l?.edition_size ? `${l.edition_size}` : null].filter(Boolean).join(" ") || null;
  return { pinName: l?.pin_name ?? null, year: l?.release_year ?? null, edition };
}

/** The pin's edition as the catalogue has it ("Limited Edition 2000"). */
function pinEdition(p: PinRow | undefined) {
  return [p?.edition_type, p?.limited_edition_size ? `${p.limited_edition_size}` : null].filter(Boolean).join(" ") || null;
}

export interface ReviewPhoto {
  itemId: string;
  batchId: string;
  seller: string | null;
  pinhuntId: string | null;
  pinTitle: string | null;
  /** What the pin shows now (the seller photo while it is live). */
  pinImageUrl: string | null;
  /** True while the pin still shows this photo. */
  live: boolean;
  hasEarlierPhoto: boolean;
  /** The pin's photo before this one went live (public catalogue URL), for comparing (#1062). */
  earlierImageUrl: string | null;
  /** The pin's set and year, for the large view (#1062). */
  pinSet: string | null;
  pinYear: number | null;
  pinEdition: string | null;
  match: MatchInfo;
  listing: ListingInfo;
  /**
   * Storage path of the seller photo itself (cleaned, else original), so it can still be shown
   * once it is no longer on the pin. Internal: routes sign it and send photoUrl instead.
   */
  photoPath: string | null;
  /**
   * The matcher status. A live photo that was cropped again is "confirmed" or "cleaning" while the new
   * crop is cleaned, then "cleaned": the pin keeps the old photo until Publish.
   */
  status: string;
  /** Pixian clean-ups used so far (a crop cleans again; the server caps them). */
  pixianCalls: number;
  /** Storage path of a new crop that is cleaned and ready to publish. Internal: routes sign it as newCleanUrl. */
  newCleanPath: string | null;
  publishedAt: string | null;
  listingTitle: string | null;
  listingUrl: string | null;
  state: ReviewState;
  note: string | null;
  reviewedAt: string | null;
}

export interface WaitingPhoto {
  itemId: string; batchId: string; seller: string | null; status: string;
  pinhuntId: string | null; pinTitle: string | null; pinHasPhoto: boolean;
  listingTitle: string | null; listingUrl: string | null; confirmedAt: string | null;
  pinSet: string | null; pinYear: number | null; pinEdition: string | null;
  /** The pin's current photo (what Publish would replace). */
  pinImageUrl: string | null;
  match: MatchInfo; listing: ListingInfo;
  cleanedPath: string | null;
  originalPath: string;
}

/**
 * Every eBay seller photo item, with its listing and seller (from the batch).
 * Only photos from eBay listings: a seller's own uploaded files and the
 * maintainer's own photos are not part of this review.
 */
async function sellerItems(db: SupabaseClient) {
  const links = await readAll<{ bulk_item_id: string; item_id: string }>("seller_photos", () =>
    db.from("seller_photos").select("bulk_item_id, item_id").not("bulk_item_id", "is", null).order("bulk_item_id") as unknown as Query);
  const lst = await listings(db, links.map((l) => l.item_id));
  const ebayLinks = links.filter((l) => isEbay(lst.get(l.item_id)));
  const listingOf = new Map(ebayLinks.map((l) => [l.bulk_item_id, l.item_id]));
  const items = await readIn<ItemRow>(db, "bulk_image_items",
    "id, batch_id, status, matched_pinhunt_id, published_at, replaced_image_url, cleaned_path, confirmed_at, original_path, top_confidence, match_band, match_verified, match_method, candidates, pixian_calls",
    "id", [...listingOf.keys()]);
  const batches = await readIn<{ id: string; supplier_name: string | null }>(db, "bulk_image_batches", "id, supplier_name", "id", items.map((i) => i.batch_id));
  const sellerOf = new Map(batches.map((b) => [b.id, b.supplier_name]));
  return { items, listingOf, sellerOf, lst };
}

async function pinsByPinhuntId(db: SupabaseClient, ids: Array<string | null>) {
  const rows = await readIn<PinRow>(db, "pins", "id, pinhunt_id, title, image_url, collection, release_year, edition_type, limited_edition_size", "pinhunt_id", ids.filter((x): x is string => !!x));
  return new Map(rows.map((p) => [p.pinhunt_id, p]));
}

async function listings(db: SupabaseClient, ids: string[]) {
  const rows = await readIn<ListingRow>(db, "seller_items", "id, title, listing_url, source, pin_name, release_year, edition_type, edition_size", "id", ids);
  return new Map(rows.map((l) => [l.id, l]));
}

export interface PhotoQueue {
  /** Published seller photos, newest first, each with its review state. */
  published: ReviewPhoto[];
  waiting: WaitingPhoto[];
}

/**
 * Every seller photo, worked out once. "To review" is a published photo the
 * pin still shows with no decision; a photo taken down some other way, or
 * replaced, has nothing left to review.
 */
export async function loadPhotoQueue(db: SupabaseClient): Promise<PhotoQueue> {
  const decided = await decisions(db, "photo");
  const { items, listingOf, sellerOf, lst } = await sellerItems(db);
  const shown = items.filter((i) => i.published_at || WAITING_STATUSES.includes(i.status));
  const pins = await pinsByPinhuntId(db, shown.map((i) => i.matched_pinhunt_id));

  const published: ReviewPhoto[] = [];
  const waiting: WaitingPhoto[] = [];
  for (const i of shown) {
    const pin = i.matched_pinhunt_id ? pins.get(i.matched_pinhunt_id) : undefined;
    const listing = lst.get(listingOf.get(i.id) ?? "");
    const base = {
      itemId: i.id, batchId: i.batch_id, seller: sellerOf.get(i.batch_id) ?? null,
      pinhuntId: i.matched_pinhunt_id, pinTitle: pin?.title ?? null,
      listingTitle: listing?.title ?? null, listingUrl: listing?.listing_url ?? null,
      pinSet: pin?.collection ?? null, pinYear: pin?.release_year ?? null, pinEdition: pinEdition(pin),
      match: matchInfo(i), listing: listingInfo(listing),
    };
    if (i.published_at) {
      const live = !!pin && isOwnPublicUrl(pin.image_url, pin.id, i.id);
      const d = decided.get(i.id);
      if (!live && !d) continue; // replaced or taken down elsewhere: nothing to review
      published.push({
        ...base, pinImageUrl: pin?.image_url ?? null, live, hasEarlierPhoto: !!i.replaced_image_url,
        earlierImageUrl: i.replaced_image_url,
        photoPath: i.cleaned_path ?? i.original_path ?? null,
        status: i.status, pixianCalls: Number(i.pixian_calls ?? 0), newCleanPath: i.status === "cleaned" && i.cleaned_path ? i.cleaned_path : null,
        publishedAt: i.published_at, state: stateOf(d), note: d?.note ?? null, reviewedAt: d?.reviewed_at ?? null,
      });
    } else {
      waiting.push({ ...base, status: i.status, pinHasPhoto: !!pin?.image_url, pinImageUrl: pin?.image_url ?? null, confirmedAt: i.confirmed_at, cleanedPath: i.cleaned_path, originalPath: i.original_path });
    }
  }
  published.sort((a, b) => (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") || a.itemId.localeCompare(b.itemId));
  waiting.sort((a, b) => (b.confirmedAt ?? "").localeCompare(a.confirmedAt ?? "") || a.itemId.localeCompare(b.itemId));
  return { published, waiting };
}

export function photoCounts(q: PhotoQueue) {
  const bySeller: Record<string, number> = {};
  const counts = { to_review: 0, confirmed: 0, removed: 0, waiting: q.waiting.length, bySeller };
  for (const p of q.published) {
    counts[p.state]++;
    if (p.state === "to_review") bySeller[p.seller ?? "Unknown"] = (bySeller[p.seller ?? "Unknown"] ?? 0) + 1;
  }
  return counts;
}

/** Sample thumbnails per seller row. */
export const SELLER_SAMPLES = 6;

export interface SellerSummary {
  /** null: photos whose batch has no seller (asked for with `noSeller=1`, never by name). */
  seller: string | null;
  to_review: number;
  confirmed: number;
  removed: number;
  /** Confirmed but never published: not on a pin yet (Publish or Reject them on the seller's page). */
  waiting: number;
  /** Up to SELLER_SAMPLES public URLs of photos still to check (as shown on their pins). */
  samples: string[];
}

/**
 * One row per seller for "eBay, to check" (#1062): counts by state, photos
 * waiting to go live, and a few photos still to check, so every seller photo
 * is in one place per seller. Sellers with the most left to do come first.
 */
export function sellerSummaries(q: PhotoQueue): SellerSummary[] {
  const bySeller = new Map<string | null, SellerSummary>();
  const rowFor = (name: string | null) => {
    const row = bySeller.get(name) ?? { seller: name, to_review: 0, confirmed: 0, removed: 0, waiting: 0, samples: [] };
    bySeller.set(name, row);
    return row;
  };
  for (const p of q.published) {
    const row = rowFor(p.seller ?? null);
    row[p.state]++;
    if (p.state === "to_review" && p.live && p.pinImageUrl && row.samples.length < SELLER_SAMPLES) row.samples.push(p.pinImageUrl);
  }
  for (const w of q.waiting) rowFor(w.seller ?? null).waiting++;
  // The no-seller row goes last among equals.
  return [...bySeller.values()].sort((a, b) => (b.to_review + b.waiting) - (a.to_review + a.waiting)
    || (a.seller === null ? 1 : 0) - (b.seller === null ? 1 : 0) || (a.seller ?? "").localeCompare(b.seller ?? ""));
}

/**
 * One page of photos in a state. `seller`: leave it out for every seller, a
 * name for that seller, or null for photos with no seller.
 */
export function pagePhotos(q: PhotoQueue, opts: { state: ReviewState; seller?: string | null; offset?: number; limit?: number }) {
  const all = q.published.filter((p) => p.state === opts.state && (opts.seller === undefined || (p.seller ?? null) === opts.seller));
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = opts.limit ?? REVIEW_PAGE;
  const page = all.slice(offset, offset + limit);
  return { photos: page, total: all.length, nextOffset: offset + page.length < all.length ? offset + page.length : null };
}

/** Is this item a seller photo? (Only those are reviewed here.) */
async function requireSellerPhoto(db: SupabaseClient, itemId: string) {
  const { data, error } = await db.from("seller_photos").select("bulk_item_id").eq("bulk_item_id", itemId).limit(1);
  check("seller_photos", error);
  if (!(data as unknown[] | null)?.length) throw new ReviewError("That isn't a seller photo.", 404);
}

export async function confirmPhoto(db: SupabaseClient, itemId: string, adminId: string, note?: string | null) {
  await requireSellerPhoto(db, itemId);
  const { data, error } = await db.from("bulk_image_items").select("id, published_at").eq("id", itemId).maybeSingle();
  check("bulk_image_items", error);
  if (!data) throw new ReviewError("Photo not found.", 404);
  if (!(data as { published_at: string | null }).published_at) throw new ReviewError("This photo isn't published yet: publish or reject it instead.", 409);
  await decide(db, "photo", itemId, "confirmed", adminId, note ?? null);
}

/** Most photos "Keep N" may send at once (#1062). */
export const MAX_KEEP_MANY = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** itemIds from a "Keep N" body: 1 to MAX_KEEP_MANY photo ids (UUIDs), duplicates dropped; null if anything else. */
export function parseItemIds(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_KEEP_MANY) return null;
  if (!value.every((v) => typeof v === "string" && UUID.test(v))) return null;
  return [...new Set(value as string[])];
}

/**
 * Keep several photos (#1062 "Keep N"): the same confirm as one at a time, in
 * turn, so each photo is checked the same way. One that fails doesn't stop the
 * others; the answer says which were kept and why the rest weren't.
 */
export async function confirmPhotos(db: SupabaseClient, itemIds: string[], adminId: string) {
  const confirmed: string[] = [];
  const failed: Array<{ itemId: string; error: string }> = [];
  for (const id of itemIds) {
    try {
      await confirmPhoto(db, id, adminId);
      confirmed.push(id);
    } catch (e) {
      // Without the table nothing can be kept: stop and say so once.
      if (e instanceof ReviewTableMissingError) throw e;
      failed.push({ itemId: id, error: e instanceof ReviewError ? e.message : "Could not keep this photo." });
    }
  }
  return { confirmed, failed };
}

/** Take the photo off its pin (#1010's take-down), then record the removal. */
export async function removePhoto(db: SupabaseClient, pinRepo: PinRepository, itemId: string, adminId: string, reason: string) {
  if (!reason.trim()) throw new ReviewError("Say why the photo is coming down.", 400);
  await requireSellerPhoto(db, itemId);
  // Fail before touching the pin if decisions can't be saved.
  await decisions(db, "photo").catch((e) => { if (e instanceof ReviewTableMissingError) throw e; });
  const result = await takeDownPhoto(db, pinRepo, itemId, reason.trim());
  await decide(db, "photo", itemId, "removed", adminId, reason.trim());
  return result;
}

// ── New pins ─────────────────────────────────────────────────────────────────

const LISTING_KEY = "external_identifiers->>sellerListingUrl";

interface EbayPinRow {
  id: string; pinhunt_id: string; title: string | null; image_url: string | null; collection: string | null;
  release_year: number | null; status: string | null; verification_status: string | null;
  catalogue_status: string | null; is_searchable: boolean | null; created_at: string;
  external_identifiers: { sellerListingUrl?: string; sellerListingTitle?: string; bulkImageItemId?: string } | null;
}

export interface ReviewPin {
  pinId: string; pinhuntId: string; title: string | null; imageUrl: string | null; collection: string | null;
  releaseYear: number | null; createdAt: string; listingUrl: string | null; listingTitle: string | null;
  hidden: boolean; state: ReviewState; note: string | null; reviewedAt: string | null;
}

const PIN_COLS = "id, pinhunt_id, title, image_url, collection, release_year, status, verification_status, catalogue_status, is_searchable, created_at, external_identifiers";

/** Pins made from a seller listing that went live (drafts still waiting are reviewed as drafts). */
export async function loadPinQueue(db: SupabaseClient): Promise<ReviewPin[]> {
  const decided = await decisions(db, "pin");
  const rows = await readAll<EbayPinRow>("pins", () =>
    db.from("pins").select(PIN_COLS).not(LISTING_KEY, "is", null).order("created_at", { ascending: false }) as unknown as Query);
  // Pins made from eBay listings only (a seller's own uploaded files have no eBay listing).
  return rows.filter((p) => p.status !== "pending_review" && isEbayUrl(p.external_identifiers?.sellerListingUrl)).map((p) => {
    const d = decided.get(p.id);
    return {
      pinId: p.id, pinhuntId: p.pinhunt_id, title: p.title, imageUrl: p.image_url, collection: p.collection,
      releaseYear: p.release_year, createdAt: p.created_at,
      listingUrl: p.external_identifiers?.sellerListingUrl ?? null, listingTitle: p.external_identifiers?.sellerListingTitle ?? null,
      hidden: p.is_searchable === false, state: stateOf(d), note: d?.note ?? null, reviewedAt: d?.reviewed_at ?? null,
    };
  });
}

export function pinCounts(pins: ReviewPin[]) {
  const c = { to_review: 0, confirmed: 0, removed: 0 };
  for (const p of pins) c[p.state]++;
  return c;
}

export function pagePins(pins: ReviewPin[], opts: { state: ReviewState; offset?: number; limit?: number }) {
  const all = pins.filter((p) => p.state === opts.state);
  const offset = Math.max(0, opts.offset ?? 0);
  const limit = opts.limit ?? REVIEW_PAGE;
  const page = all.slice(offset, offset + limit);
  return { pins: page, total: all.length, nextOffset: offset + page.length < all.length ? offset + page.length : null };
}

async function loadEbayPin(db: SupabaseClient, pinId: string): Promise<EbayPinRow> {
  const { data, error } = await db.from("pins").select(PIN_COLS).eq("id", pinId).maybeSingle();
  check("pins", error);
  const p = data as EbayPinRow | null;
  if (!p || !p.external_identifiers?.sellerListingUrl) throw new ReviewError("That pin wasn't made from a seller listing.", 404);
  if (p.status === "pending_review") throw new ReviewError("That pin is still a draft: approve or reject it in its batch.", 409);
  return p;
}

export async function confirmPin(db: SupabaseClient, pinId: string, adminId: string, note?: string | null) {
  const p = await loadEbayPin(db, pinId);
  if (p.is_searchable === false) throw new ReviewError("This pin is hidden: undo the removal first.", 409);
  await decide(db, "pin", pinId, "confirmed", adminId, note ?? null);
}

/** Hide the pin from the catalogue; its old catalogue_status/is_searchable are kept for Undo. */
export async function removePin(db: SupabaseClient, pinId: string, adminId: string, reason: string) {
  if (!reason.trim()) throw new ReviewError("Say why the pin is coming out.", 400);
  const p = await loadEbayPin(db, pinId);
  const decided = await decisions(db, "pin");
  if (decided.get(pinId)?.decision === "removed") throw new ReviewError("This pin is already removed.", 409);
  const previous = { catalogue_status: p.catalogue_status, is_searchable: p.is_searchable };
  // Record first: if the hide then fails, Undo still knows what to put back.
  await decide(db, "pin", pinId, "removed", adminId, reason.trim(), previous);
  const { error } = await db.from("pins").update({ is_searchable: false, catalogue_status: "archived" }).eq("id", pinId);
  check("pins", error);
}

// ── Undo ─────────────────────────────────────────────────────────────────────

/**
 * Put an addition back in the queue. A confirmed photo or pin just loses its
 * decision; a removed pin gets its old catalogue values back. A removed photo
 * can't be undone here: reopen it in its batch and publish it again.
 */
export async function undoDecision(db: SupabaseClient, kind: ReviewKind, refId: string) {
  const { data, error } = await db.from(REVIEW_TABLE).select("decision, previous").eq("kind", kind).eq("ref_id", refId).maybeSingle();
  check(REVIEW_TABLE, error);
  const d = data as { decision: ReviewDecision; previous: { catalogue_status?: string | null; is_searchable?: boolean | null } | null } | null;
  if (!d) throw new ReviewError("There's nothing to undo.", 404);
  if (kind === "photo" && d.decision === "removed") {
    throw new ReviewError("A photo that was taken down can't be put back from here: reopen it in its batch and publish it again.", 409);
  }
  if (kind === "pin" && d.decision === "removed") {
    const prev = d.previous ?? {};
    const { error: upErr } = await db.from("pins").update({
      is_searchable: prev.is_searchable ?? true,
      catalogue_status: prev.catalogue_status ?? "active",
    }).eq("id", refId);
    check("pins", upErr);
  }
  const { error: delErr } = await db.from(REVIEW_TABLE).delete().eq("kind", kind).eq("ref_id", refId);
  check(REVIEW_TABLE, delErr);
}
