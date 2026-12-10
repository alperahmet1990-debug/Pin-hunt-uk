/**
 * Bulk Image Matcher — fixing photos that are already published.
 *
 * Many seller photos went live before the matcher cropped to the pin, so
 * pin pages show backing cards, bags and display stands; others are small
 * originals enlarged until they look soft, or crops that clip the pin.
 * Admin → Bulk Image Matcher → Published photos lists them, and the admin can
 *   - take one down: the pin goes back to the photo it had before (the
 *     item's replaced_image_url) or to no photo, so collectors are asked for
 *     the first photo again. The pin_images row is marked rejected and the
 *     item skipped, so it can be reopened later;
 *   - crop & clean it again (routes/bulk-images.ts /crop accepts a published
 *     item): the pin keeps the old photo until the new one is published,
 *     which publish.ts puts at a new public path.
 *
 * Problem flags are the same as supabase/verify/published-photo-recrop-audit.sql
 * (uncropped, wide_box, too_small). A clipped crop has no flag: the "All"
 * filter is for finding those by eye.
 *
 * Every write checks that the pin still shows this item's photo: a photo
 * someone has replaced since is never touched.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PinRepository } from "@workspace/pin-repository";
import { BULK_SOURCE } from "./publish";
import { isOwnPublicUrl } from "./ownUrl";

export { isOwnPublicUrl };

/** Pin long side below this (px, in the original) looks soft once cleaned: same as BULK_MIN_PIN_PX's default. */
export const SOFT_PIN_PX = 480;
/** A pin box covering more than this share of the photo usually took in the card or stand. */
export const WIDE_BOX_AREA = 0.6;

export type PhotoProblem = "uncropped" | "wide_box" | "too_small";
/** live: the pin shows it. recleaning / ready / failed: a new clean is under way, the pin still shows the old one. */
export type PublishedState = "live" | "recleaning" | "ready" | "failed";

/** Item statuses that can still be showing on a pin after being published. */
export const STILL_SHOWN_STATUSES = ["published", "confirmed", "cleaning", "cleaned", "failed"] as const;

export interface PublishedItemRow {
  id: string;
  batch_id: string;
  status: string;
  failed_stage?: string | null;
  error?: string | null;
  matched_pinhunt_id: string | null;
  original_path: string;
  original_filename?: string | null;
  cleaned_path?: string | null;
  width?: number | null;
  height?: number | null;
  description?: { box?: unknown } | null;
  pixian_calls?: number | null;
  published_image_url?: string | null;
  replaced_image_url?: string | null;
  published_pin_image_id?: string | null;
  published_at?: string | null;
}

function boxOf(description: PublishedItemRow["description"]): [number, number, number, number] | null {
  const b = description?.box;
  if (!Array.isArray(b) || b.length !== 4 || !b.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  return b as [number, number, number, number];
}

/** An admin crop replaces original_path with .../cropped-<ms>.jpg; its size isn't stored. */
export const isAdminCropped = (originalPath: string) => /\/cropped-[0-9]+\.jpg$/.test(originalPath);

/** The audit SQL's flags, worked out from one item. */
export function photoProblems(item: Pick<PublishedItemRow, "original_path" | "width" | "height" | "description">): PhotoProblem[] {
  const out: PhotoProblem[] = [];
  const cropped = isAdminCropped(item.original_path);
  const box = boxOf(item.description);
  const area = box ? (box[2] - box[0]) * (box[3] - box[1]) : null;
  if (area === null && !cropped) out.push("uncropped");
  if (area !== null && area > WIDE_BOX_AREA && !cropped) out.push("wide_box");
  if (!cropped && item.width && item.height) {
    const px = box ? Math.max((box[2] - box[0]) * item.width, (box[3] - box[1]) * item.height) : Math.max(item.width, item.height);
    if (Math.round(px) < SOFT_PIN_PX) out.push("too_small");
  }
  return out;
}

export function publishedState(status: string): PublishedState {
  if (status === "published") return "live";
  if (status === "cleaned") return "ready";
  if (status === "failed") return "failed";
  return "recleaning";
}

export interface PublishedPhoto {
  item: PublishedItemRow;
  pin: { id: string; pinhuntId: string; title: string | null; imageUrl: string };
  supplier: string | null;
  problems: PhotoProblem[];
  state: PublishedState;
}

/** Items read per query while filling a page. */
export const SCAN_CHUNK = 200;
/** Photos per page. */
export const PUBLISHED_PAGE = 30;

const ITEM_COLUMNS =
  "id, batch_id, status, failed_stage, error, matched_pinhunt_id, original_path, original_filename, cleaned_path, " +
  "width, height, description, pixian_calls, published_image_url, replaced_image_url, published_pin_image_id, published_at";

/**
 * Published photos the pin still shows, newest published first. `offset`
 * counts items read, not photos returned: pass back `nextOffset` for the next
 * page (null at the end).
 */
export async function listPublishedPhotos(
  db: SupabaseClient,
  opts: { flaggedOnly: boolean; offset?: number; limit?: number; maxScan?: number },
): Promise<{ photos: PublishedPhoto[]; nextOffset: number | null }> {
  const limit = opts.limit ?? PUBLISHED_PAGE;
  const maxScan = opts.maxScan ?? 2000;
  let offset = Math.max(0, opts.offset ?? 0);
  const photos: PublishedPhoto[] = [];
  let scanned = 0;
  const supplierByBatch = new Map<string, string | null>();

  while (photos.length < limit && scanned < maxScan) {
    const { data, error } = await db.from("bulk_image_items").select(ITEM_COLUMNS)
      .in("status", [...STILL_SHOWN_STATUSES]).not("published_at", "is", null)
      .order("published_at", { ascending: false }).order("id", { ascending: true })
      .range(offset, offset + SCAN_CHUNK - 1);
    if (error) throw new Error(`bulk_image_items: ${error.message}`);
    const rows = (data ?? []) as unknown as PublishedItemRow[];
    if (rows.length === 0) return { photos, nextOffset: null };

    const pinIds = [...new Set(rows.map((r) => r.matched_pinhunt_id).filter((x): x is string => !!x))];
    const pins = new Map<string, { id: string; pinhunt_id: string; title: string | null; image_url: string | null }>();
    if (pinIds.length) {
      const { data: pinRows, error: pinErr } = await db.from("pins").select("id, pinhunt_id, title, image_url").in("pinhunt_id", pinIds);
      if (pinErr) throw new Error(`pins: ${pinErr.message}`);
      for (const p of (pinRows ?? []) as Array<{ id: string; pinhunt_id: string; title: string | null; image_url: string | null }>) pins.set(p.pinhunt_id, p);
    }
    const newBatches = [...new Set(rows.map((r) => r.batch_id))].filter((b) => !supplierByBatch.has(b));
    if (newBatches.length) {
      const { data: batches } = await db.from("bulk_image_batches").select("id, supplier_name").in("id", newBatches);
      for (const b of (batches ?? []) as Array<{ id: string; supplier_name: string | null }>) supplierByBatch.set(b.id, b.supplier_name);
    }

    for (let i = 0; i < rows.length; i++) {
      const item = rows[i];
      const pin = item.matched_pinhunt_id ? pins.get(item.matched_pinhunt_id) : undefined;
      if (pin && pin.image_url && isOwnPublicUrl(pin.image_url, pin.id, item.id)) {
        const problems = photoProblems(item);
        const state = publishedState(item.status);
        // A photo being cleaned again stays in "Needs fixing" until the new one is published:
        // its crop clears the problem flags, and the admin still has to publish or retry it.
        if (!opts.flaggedOnly || problems.length > 0 || state !== "live") {
          photos.push({
            item,
            pin: { id: pin.id, pinhuntId: pin.pinhunt_id, title: pin.title, imageUrl: pin.image_url },
            supplier: supplierByBatch.get(item.batch_id) ?? null,
            problems,
            state,
          });
        }
      }
      if (photos.length >= limit) return { photos, nextOffset: offset + i + 1 };
    }
    offset += rows.length;
    scanned += rows.length;
    if (rows.length < SCAN_CHUNK) return { photos, nextOffset: null };
  }
  return { photos, nextOffset: offset };
}

/**
 * How many matcher photos have gone live and are not taken down: the "All"
 * count for Live photos (#1056). One head count, no rows read. It counts
 * items, so a photo whose pin has since been given another picture is still
 * included: an upper bound on what listPublishedPhotos(all) can list.
 */
export async function countPublishedPhotos(db: SupabaseClient): Promise<number> {
  const { count, error } = await db.from("bulk_image_items").select("id", { count: "exact", head: true })
    .in("status", [...STILL_SHOWN_STATUSES]).not("published_at", "is", null);
  if (error) throw new Error(`bulk_image_items: ${error.message}`);
  return count ?? 0;
}

export class TakeDownError extends Error {
  constructor(message: string, readonly status: 404 | 409) {
    super(message);
    this.name = "TakeDownError";
  }
}

/** Statuses a published photo can be taken down from (not while Pixian is working on it). */
export const TAKE_DOWN_STATUSES = ["published", "confirmed", "cleaned", "failed"];

/**
 * Take a published photo off its pin. Returns what the pin shows now (the
 * photo it had before, or null).
 */
export async function takeDownPhoto(
  db: SupabaseClient,
  pinRepo: PinRepository,
  itemId: string,
  reason: string,
): Promise<{ restoredImageUrl: string | null }> {
  const { data, error } = await db.from("bulk_image_items")
    .select("id, status, failed_stage, error, matched_pinhunt_id, replaced_image_url, published_pin_image_id, published_at, review_notes")
    .eq("id", itemId).maybeSingle();
  if (error) throw new Error(`bulk_image_items: ${error.message}`);
  if (!data) throw new TakeDownError("Photo not found.", 404);
  const item = data as {
    id: string; status: string; failed_stage: string | null; error: string | null; matched_pinhunt_id: string | null; replaced_image_url: string | null;
    published_pin_image_id: string | null; published_at: string | null; review_notes: string | null;
  };
  if (!item.published_at || !item.matched_pinhunt_id || !TAKE_DOWN_STATUSES.includes(item.status)) {
    throw new TakeDownError(item.status === "cleaning"
      ? "This photo is being cleaned right now. Try again in a minute."
      : "This photo isn't published.", 409);
  }
  const { data: pin, error: pinErr } = await db.from("pins").select("id, image_url").eq("pinhunt_id", item.matched_pinhunt_id).maybeSingle();
  if (pinErr) throw new Error(`pins: ${pinErr.message}`);
  const p = pin as { id: string; image_url: string | null } | null;
  if (!p || !isOwnPublicUrl(p.image_url, p.id, item.id)) {
    throw new TakeDownError("The pin no longer shows this photo, so nothing was changed.", 409);
  }

  // Without a compare-and-set the pin's photo could be swapped from under someone else: refuse.
  if (!pinRepo.setPinImageIfCurrent) {
    throw new Error("Taking a photo down needs a catalogue that can change a pin's photo only if it is still the same one.");
  }

  // Claim the item first, so two admins can't both take it down.
  const note = `Taken down ${new Date().toISOString().slice(0, 10)}: ${reason}`;
  const { data: claimed, error: claimErr } = await db.from("bulk_image_items").update({
    status: "skipped",
    failed_stage: null,
    error: null,
    review_notes: item.review_notes ? `${note}\n${item.review_notes}`.slice(0, 1000) : note,
  }).eq("id", item.id).eq("status", item.status).select("id");
  if (claimErr) throw new Error(`bulk_image_items: ${claimErr.message}`);
  if (!claimed || (claimed as unknown[]).length === 0) {
    throw new TakeDownError("This photo changed while you were looking at it. Reload and try again.", 409);
  }

  // Swap the pin's photo only if it is still this one (compare-and-set).
  const restored = item.replaced_image_url ?? null;
  const swapped = await pinRepo.setPinImageIfCurrent(item.matched_pinhunt_id, restored, p.image_url);
  if (!swapped) {
    // Put the item back exactly as it was, including a failed clean's stage and error.
    await db.from("bulk_image_items").update({
      status: item.status, failed_stage: item.failed_stage ?? null, error: item.error ?? null, review_notes: item.review_notes,
    }).eq("id", item.id).eq("status", "skipped");
    throw new TakeDownError("The pin's photo changed while you were looking at it, so nothing was changed.", 409);
  }

  let rows = db.from("pin_images").update({ status: "rejected" }).eq("source", BULK_SOURCE).eq("source_record_id", item.id);
  if (item.published_pin_image_id) rows = rows.eq("id", item.published_pin_image_id);
  const { error: piErr } = await rows;
  if (piErr) throw new Error(`pin_images: ${piErr.message}`);

  return { restoredImageUrl: restored };
}
