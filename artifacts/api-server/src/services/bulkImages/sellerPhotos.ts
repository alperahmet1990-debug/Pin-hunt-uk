/**
 * Seller photos: every photo the authorised-seller pipeline pulled
 * (scripts/seller-images.mjs → seller_photos, migration 090), whether or not
 * it reached the Bulk Image Matcher. Read only.
 *
 * Admin → Bulk Image Matcher → Seller photos. The full pull lives on staging;
 * production only holds the photos that were promoted there.
 *
 * Where a photo got to:
 *   discovered   found on a listing, not downloaded (eBay link only)
 *   stored       downloaded into the private seller-archive bucket
 *   duplicate    the same picture as another photo (sha256 / dHash)
 *   rejected     skipped by the pipeline (error says why)
 *   queued       sent to a matcher batch: the matcher item's status says where it is now
 *   removed      no longer on the listing at the weekly reconciliation
 *
 * Thumbnails: stored photos get a signed URL from seller-archive; others use
 * the eBay picture at thumbnail size (s-l300), admin-only and not kept.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export const SELLER_ARCHIVE_BUCKET = "seller-archive";
export const SELLER_PHOTO_PAGE = 60;
export const SELLER_PHOTO_STATUSES = ["discovered", "stored", "duplicate", "queued", "rejected", "removed"] as const;
export type SellerPhotoStatus = (typeof SELLER_PHOTO_STATUSES)[number];
export const CATALOGUE_CHECKS = ["unchecked", "missing_image", "has_image", "ambiguous", "possible_new_pin", "not_a_pin"] as const;
export type CatalogueCheck = (typeof CATALOGUE_CHECKS)[number];

export class SellerPhotosError extends Error {
  constructor(message: string, readonly status: 400 | 404) {
    super(message);
    this.name = "SellerPhotosError";
  }
}

export interface SellerSummary {
  id: string;
  name: string;
  username: string;
  platform: string;
  status: string;
  counts: Record<SellerPhotoStatus, number>;
  total: number;
}

export interface SellerPhotoRow {
  id: string;
  sellerId: string;
  status: SellerPhotoStatus;
  position: number;
  width: number | null;
  height: number | null;
  error: string | null;
  createdAt: string;
  thumbUrl: string | null;
  listing: {
    title: string | null;
    url: string | null;
    check: CatalogueCheck | null;
    source: string | null;
  };
  /** The matcher photo this one became, when queued. */
  matcher: { itemId: string; batchId: string; status: string; pinhuntId: string | null; pinTitle: string | null } | null;
}

export interface SellerPhotoQuery {
  sellerId: string;
  status?: SellerPhotoStatus | null;
  check?: CatalogueCheck | null;
  mainOnly?: boolean;
  q?: string | null;
  offset?: number;
}

/** An eBay picture URL at thumbnail size (s-l1600.jpg → s-l300.jpg); other URLs unchanged. */
export function ebayThumb(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (!/(^|\.)ebayimg\.com$/i.test(u.hostname)) return null;
    u.pathname = u.pathname.replace(/\/s-l\d+\.(jpg|jpeg|png|webp)$/i, "/s-l300.$1");
    return u.toString();
  } catch {
    return null;
  }
}

export function parseStatus(v: unknown): SellerPhotoStatus | null {
  return typeof v === "string" && (SELLER_PHOTO_STATUSES as readonly string[]).includes(v) ? (v as SellerPhotoStatus) : null;
}
export function parseCheck(v: unknown): CatalogueCheck | null {
  return typeof v === "string" && (CATALOGUE_CHECKS as readonly string[]).includes(v) ? (v as CatalogueCheck) : null;
}
/** A title search, trimmed; PostgREST pattern characters are dropped so they can't widen it. */
export function cleanQuery(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const q = v.replace(/[%_*,()\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
  return q.length >= 2 ? q : null;
}

function fail(what: string, error: { message?: string } | null | undefined) {
  if (error) throw new Error(`${what}: ${error.message ?? "unknown error"}`);
}

/** The sellers, with photo counts by status (head counts on the (seller_id, status) index). */
export async function listSellers(db: SupabaseClient): Promise<SellerSummary[]> {
  const { data, error } = await db.from("authorised_sellers")
    .select("id, display_name, platform_username, platform, status").order("display_name", { ascending: true });
  fail("sellers", error);
  const sellers = (data ?? []) as Array<{ id: string; display_name: string; platform_username: string; platform: string; status: string }>;
  return Promise.all(sellers.map(async (s) => {
    const pairs = await Promise.all(SELLER_PHOTO_STATUSES.map(async (st) => {
      const { count, error: e } = await db.from("seller_photos").select("id", { count: "exact", head: true })
        .eq("seller_id", s.id).eq("status", st);
      fail("photo counts", e);
      return [st, count ?? 0] as const;
    }));
    const counts = Object.fromEntries(pairs) as Record<SellerPhotoStatus, number>;
    return {
      id: s.id, name: s.display_name, username: s.platform_username, platform: s.platform, status: s.status,
      counts, total: pairs.reduce((n, [, c]) => n + c, 0),
    };
  }));
}

/** One page of a seller's photos, newest first, with where each one got to. */
export async function listSellerPhotos(db: SupabaseClient, query: SellerPhotoQuery): Promise<{
  total: number; offset: number; nextOffset: number | null; photos: SellerPhotoRow[];
}> {
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  // Inner join only when filtering on the listing, so plain pages stay on the photo index.
  const joinListing = !!(query.check || query.q);
  let req = db.from("seller_photos")
    .select(
      "id, seller_id, status, position, width, height, error, created_at, source_url, storage_path, bulk_item_id, " +
      `item:seller_items${joinListing ? "!inner" : ""}(title, listing_url, catalogue_check, source)`,
      { count: "exact" },
    )
    .eq("seller_id", query.sellerId);
  if (query.status) req = req.eq("status", query.status);
  if (query.mainOnly) req = req.eq("position", 0);
  if (query.check) req = req.eq("item.catalogue_check", query.check);
  if (query.q) req = req.ilike("item.title", `%${query.q}%`);
  const { data, error, count } = await req.order("created_at", { ascending: false }).order("id", { ascending: true })
    .range(offset, offset + SELLER_PHOTO_PAGE - 1);
  fail("seller photos", error);
  const rows = (data ?? []) as unknown as Array<{
    id: string; seller_id: string; status: SellerPhotoStatus; position: number; width: number | null; height: number | null;
    error: string | null; created_at: string; source_url: string | null; storage_path: string | null; bulk_item_id: string | null;
    item: { title: string | null; listing_url: string | null; catalogue_check: CatalogueCheck | null; source: string | null } | null;
  }>;

  // Signed thumbnails for stored copies (private bucket).
  const paths = [...new Set(rows.map((r) => r.storage_path).filter((p): p is string => !!p))];
  const signedUrls = new Map<string, string>();
  if (paths.length) {
    const { data: s, error: e } = await db.storage.from(SELLER_ARCHIVE_BUCKET).createSignedUrls(paths, 3600);
    // A missing bucket or file only loses the thumbnail; the eBay one is used instead.
    if (!e) for (const d of s ?? []) if (d.path && d.signedUrl) signedUrls.set(d.path, d.signedUrl);
  }

  // Matcher state for queued photos.
  const itemIds = [...new Set(rows.map((r) => r.bulk_item_id).filter((x): x is string => !!x))];
  const matcher = new Map<string, { batchId: string; status: string; pinhuntId: string | null; candidates: unknown }>();
  if (itemIds.length) {
    const { data: items, error: e } = await db.from("bulk_image_items")
      .select("id, batch_id, status, matched_pinhunt_id, candidates").in("id", itemIds);
    fail("matcher photos", e);
    for (const i of (items ?? []) as Array<{ id: string; batch_id: string; status: string; matched_pinhunt_id: string | null; candidates: unknown }>) {
      matcher.set(i.id, { batchId: i.batch_id, status: i.status, pinhuntId: i.matched_pinhunt_id, candidates: i.candidates });
    }
  }
  const pinIds = [...new Set([...matcher.values()].map((m) => m.pinhuntId).filter((x): x is string => !!x))];
  const titles = new Map<string, string>();
  if (pinIds.length) {
    const { data: pins, error: e } = await db.from("pins").select("pinhunt_id, title").in("pinhunt_id", pinIds);
    fail("pins", e);
    for (const p of (pins ?? []) as Array<{ pinhunt_id: string; title: string }>) titles.set(p.pinhunt_id, p.title);
  }

  const total = count ?? rows.length;
  return {
    total,
    offset,
    nextOffset: offset + rows.length < total && rows.length > 0 ? offset + rows.length : null,
    photos: rows.map((r) => {
      const m = r.bulk_item_id ? matcher.get(r.bulk_item_id) : undefined;
      return {
        id: r.id,
        sellerId: r.seller_id,
        status: r.status,
        position: r.position,
        width: r.width,
        height: r.height,
        error: r.error,
        createdAt: r.created_at,
        thumbUrl: (r.storage_path && signedUrls.get(r.storage_path)) || ebayThumb(r.source_url),
        listing: {
          title: r.item?.title ?? null,
          url: r.item?.listing_url ?? null,
          check: r.item?.catalogue_check ?? null,
          source: r.item?.source ?? null,
        },
        matcher: m && r.bulk_item_id ? {
          itemId: r.bulk_item_id, batchId: m.batchId, status: m.status, pinhuntId: m.pinhuntId,
          pinTitle: m.pinhuntId ? titles.get(m.pinhuntId) ?? null : null,
        } : null,
      };
    }),
  };
}
