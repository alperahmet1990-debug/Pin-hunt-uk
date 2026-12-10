/**
 * Published today: every pin photo that went live today (UK time), whatever
 * route it came through. Read only.
 *
 * Admin → Bulk Image Matcher → Published today.
 *
 *   matcher      bulk_image_items with status 'published' and published_at today
 *                (who: published_by; photo: published_image_url)
 *   board_scan   pin_images approved today with source 'pinhunt_board_scan'
 *   admin        pin_images approved today, no source, uploaded and approved by the same person
 *   contributor  pin_images approved today, no source, uploaded by someone else
 *   other        pin_images approved today from any other source
 *
 * "Approved today" is pin_images.reviewed_at (set when a contribution or a
 * board-scan crop is approved; migration 038). The matcher also writes a
 * pin_images row (source 'pinhunt_bulk_upload'); those are left out here so
 * a matcher photo is counted once, from bulk_image_items.
 *
 * Board scans and contributions publish to pin-catalogue at
 * `<pin uuid>/contributed-<pin_images id>.jpg` (services/contributed-images.ts),
 * which is the thumbnail used here.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { BULK_SOURCE } from "./publish";
import { contributedPublicPath } from "../contributed-images";

export const PUBLISHED_SOURCES = ["matcher", "board_scan", "admin", "contributor", "other"] as const;
export type PublishedSource = (typeof PUBLISHED_SOURCES)[number];
export const BOARD_SCAN_SOURCE = "pinhunt_board_scan";
/**
 * Rows listed from each table: the newest 500 matcher photos and the newest
 * 500 pin_images photos. A busier day still counts every route in full.
 */
export const PUBLISHED_TODAY_LIMIT = 500;
const UK = "Europe/London";

export interface PublishedPhoto {
  /** `bulk:<item id>` or `image:<pin_images id>`. */
  key: string;
  source: PublishedSource;
  /** The catalogue source id, for 'other'. */
  sourceId: string | null;
  publishedAt: string;
  thumbUrl: string | null;
  pinhuntId: string | null;
  pinTitle: string | null;
  publishedBy: string | null;
  /** The matcher batch, for matcher photos. */
  batchId: string | null;
}

export interface PublishedToday {
  date: string;
  since: string;
  counts: Record<PublishedSource, number>;
  total: number;
  /** True when a route had more than PUBLISHED_TODAY_LIMIT photos, so the list is cut short. */
  truncated: boolean;
  photos: PublishedPhoto[];
}

function fail(what: string, error: { message?: string } | null | undefined) {
  if (error) throw new Error(`${what}: ${error.message ?? "unknown error"}`);
}

/** Minutes the UK is ahead of UTC at this instant (0 or 60). */
function ukOffsetMinutes(at: Date): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: UK, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at).map((p) => [p.type, p.value]));
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return Math.round((wall - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
}

/** Today's UK date (YYYY-MM-DD) and the UTC instant its midnight falls on, BST or GMT. */
export function ukDayStart(now: Date = new Date()): { date: string; since: string } {
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: UK, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const [y, m, d] = date.split("-").map(Number);
  const midnightUtc = Date.UTC(y, m - 1, d);
  // The offset at midnight itself, not now: they differ on the two clock-change Sundays.
  const guess = midnightUtc - ukOffsetMinutes(now) * 60_000;
  const since = new Date(midnightUtc - ukOffsetMinutes(new Date(guess)) * 60_000);
  return { date, since: since.toISOString() };
}

/** Which route an approved pin_images row came through. */
export function imageSource(row: { source: string | null; uploaded_by: string | null; reviewed_by: string | null }): PublishedSource {
  if (row.source === BOARD_SCAN_SOURCE) return "board_scan";
  if (row.source) return "other";
  return row.uploaded_by && row.uploaded_by === row.reviewed_by ? "admin" : "contributor";
}

/** A name to show for a person: username, else a display name that isn't an email address. */
export function personName(p: { username: string | null; display_name: string | null } | undefined): string | null {
  if (!p) return null;
  if (p.username) return p.username;
  if (p.display_name && !p.display_name.includes("@")) return p.display_name;
  return null;
}

const chunks = <T>(xs: T[], n = 150): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

interface BulkRow { id: string; batch_id: string; matched_pinhunt_id: string | null; published_image_url: string | null; published_by: string | null; published_at: string }
interface ImageRow { id: string; pin_id: string; image_url: string; source: string | null; uploaded_by: string | null; reviewed_by: string | null; reviewed_at: string }
interface PinRow { id: string; pinhunt_id: string; title: string | null }

export async function listPublishedToday(db: SupabaseClient, now: Date = new Date()): Promise<PublishedToday> {
  const { date, since } = ukDayStart(now);

  const [bulk, images] = await Promise.all([
    db.from("bulk_image_items")
      .select("id, batch_id, matched_pinhunt_id, published_image_url, published_by, published_at", { count: "exact" })
      .eq("status", "published").gte("published_at", since)
      .order("published_at", { ascending: false }).range(0, PUBLISHED_TODAY_LIMIT - 1),
    db.from("pin_images")
      .select("id, pin_id, image_url, source, uploaded_by, reviewed_by, reviewed_at", { count: "exact" })
      .eq("status", "approved").gte("reviewed_at", since)
      // Leave matcher rows out before the limit, so a busy matcher day can't
      // push board-scan, admin or contributor photos off the list.
      .or(`source.is.null,source.neq.${BULK_SOURCE}`)
      .order("reviewed_at", { ascending: false }).range(0, PUBLISHED_TODAY_LIMIT - 1),
  ]);
  fail("matcher photos", bulk.error);
  fail("pin photos", images.error);
  const bulkRows = (bulk.data ?? []) as BulkRow[];
  const allImageRows = (images.data ?? []) as ImageRow[];
  // Backstop for the query filter above.
  const imageRows = allImageRows.filter((r) => r.source !== BULK_SOURCE);
  const truncated = (bulk.count ?? 0) > bulkRows.length || (images.count ?? 0) > allImageRows.length;

  // Pins: by PinHunt id for matcher photos, by uuid for pin_images.
  const byPinhuntId = new Map<string, PinRow>();
  const byUuid = new Map<string, PinRow>();
  const pinhuntIds = [...new Set(bulkRows.map((r) => r.matched_pinhunt_id).filter((x): x is string => !!x))];
  const uuids = [...new Set(imageRows.map((r) => r.pin_id))];
  const people = [...new Set([...bulkRows.map((r) => r.published_by), ...imageRows.map((r) => r.reviewed_by)].filter((x): x is string => !!x))];
  const names = new Map<string, string | null>();
  await Promise.all([
    ...chunks(pinhuntIds).map(async (ids) => {
      const { data, error } = await db.from("pins").select("id, pinhunt_id, title").in("pinhunt_id", ids);
      fail("pins", error);
      for (const p of (data ?? []) as PinRow[]) byPinhuntId.set(p.pinhunt_id, p);
    }),
    ...chunks(uuids).map(async (ids) => {
      const { data, error } = await db.from("pins").select("id, pinhunt_id, title").in("id", ids);
      fail("pins", error);
      for (const p of (data ?? []) as PinRow[]) byUuid.set(p.id, p);
    }),
    ...chunks(people).map(async (ids) => {
      const { data, error } = await db.from("profiles").select("id, username, display_name").in("id", ids);
      fail("people", error);
      for (const p of (data ?? []) as Array<{ id: string; username: string | null; display_name: string | null }>) names.set(p.id, personName(p));
    }),
  ]);

  const publicUrl = (path: string) => db.storage.from("pin-catalogue").getPublicUrl(path).data.publicUrl;
  const photos: PublishedPhoto[] = [
    ...bulkRows.map((r): PublishedPhoto => {
      const pin = r.matched_pinhunt_id ? byPinhuntId.get(r.matched_pinhunt_id) : undefined;
      return {
        key: `bulk:${r.id}`, source: "matcher", sourceId: null, publishedAt: r.published_at,
        thumbUrl: r.published_image_url, pinhuntId: r.matched_pinhunt_id, pinTitle: pin?.title ?? null,
        publishedBy: r.published_by ? names.get(r.published_by) ?? null : null, batchId: r.batch_id,
      };
    }),
    ...imageRows.map((r): PublishedPhoto => {
      const pin = byUuid.get(r.pin_id);
      const source = imageSource(r);
      return {
        key: `image:${r.id}`, source, sourceId: source === "other" ? r.source : null, publishedAt: r.reviewed_at,
        // Other sources store a public URL; contributions and board crops store a private path and publish a copy.
        thumbUrl: source === "other" ? (/^https:\/\//.test(r.image_url) ? r.image_url : null) : publicUrl(contributedPublicPath({ id: r.id, pinId: r.pin_id })),
        pinhuntId: pin?.pinhunt_id ?? null, pinTitle: pin?.title ?? null,
        publishedBy: r.reviewed_by ? names.get(r.reviewed_by) ?? null : null, batchId: null,
      };
    }),
  ].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));

  const counts = Object.fromEntries(PUBLISHED_SOURCES.map((s) => [s, 0])) as Record<PublishedSource, number>;
  for (const p of photos.filter((x) => x.source === "matcher")) counts.matcher += 1;
  // Admin vs contributor compares two columns, which a count query can't do,
  // so a cut-short pin_images list is counted from a narrow read of every row.
  const imageRowsForCount = (images.count ?? 0) > allImageRows.length ? await countRowsToday(db, since) : imageRows;
  for (const r of imageRowsForCount) counts[imageSource(r)] += 1;
  // A cut-short matcher list still counts in full.
  counts.matcher = Math.max(counts.matcher, bulk.count ?? 0);
  const total = PUBLISHED_SOURCES.reduce((n, s) => n + counts[s], 0);
  return { date, since, counts, total, truncated, photos };
}

const COUNT_PAGE = 1000;
/** Every non-matcher photo approved today, only the columns imageSource needs. */
async function countRowsToday(db: SupabaseClient, since: string): Promise<Array<Pick<ImageRow, "source" | "uploaded_by" | "reviewed_by">>> {
  const rows: Array<Pick<ImageRow, "source" | "uploaded_by" | "reviewed_by">> = [];
  for (let from = 0; ; from += COUNT_PAGE) {
    const { data, error } = await db.from("pin_images")
      .select("id, source, uploaded_by, reviewed_by")
      .eq("status", "approved").gte("reviewed_at", since)
      .or(`source.is.null,source.neq.${BULK_SOURCE}`)
      .order("id").range(from, from + COUNT_PAGE - 1);
    fail("pin photo counts", error);
    const page = (data ?? []) as Array<Pick<ImageRow, "source" | "uploaded_by" | "reviewed_by">>;
    rows.push(...page.filter((r) => r.source !== BULK_SOURCE));
    if (page.length < COUNT_PAGE) return rows;
  }
}
