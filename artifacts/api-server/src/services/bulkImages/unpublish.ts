/**
 * Bulk Image Matcher — take a published photo back off its pin.
 *
 * The undo for publish.ts, used by the batch's Published tab:
 *   - the pin's photo goes back to what it showed before (replaced_image_url),
 *     or to no photo, but only while the pin still shows this item's photo.
 *     If someone has changed the pin's photo since, the pin is left alone. The
 *     write is a compare-and-set (setPinImageIfCurrent) where the repository
 *     has it;
 *   - a replaced photo that was itself a matcher photo is only put back while
 *     that photo is still published (otherwise its file is gone): the pin is
 *     left with no photo instead;
 *   - the item's pin_images row is deleted, which also drops its look-alike
 *     index entry (085, on delete cascade). publishItem reuses that row by
 *     source_record_id, so leaving it would tie a re-publish to the old pin;
 *   - the public watermarked copy is removed (best-effort, logged);
 *   - the item moves to `next`: back to Publish (cleaned, e.g. to crop it or
 *     publish it again), back to Review (change the match; the cleaned file is
 *     kept, so Pixian isn't called again) or Skipped (Problems). What happened
 *     is added to its review notes.
 *
 * Each step is safe to run again, so a retry after a partial failure finishes
 * the job: the item is only marked unpublished at the end.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PinRepository } from "@workspace/pin-repository";
import { BULK_SOURCE } from "./publish";
import { logRetry, withRetry, type RetryOptions } from "./retry";

export type UnpublishNext = "publish" | "review" | "skip";
export const UNPUBLISH_NEXT: UnpublishNext[] = ["publish", "review", "skip"];

export class UnpublishBlockedError extends Error {
  constructor(message: string, readonly code: "not_published") {
    super(message);
    this.name = "UnpublishBlockedError";
  }
}

export interface UnpublishableItem {
  id: string;
  status: string;
  matched_pinhunt_id: string | null;
  candidates?: unknown[] | null;
  published_image_url?: string | null;
  replaced_image_url?: string | null;
  review_notes?: string | null;
}

export interface UnpublishDeps {
  db: SupabaseClient;
  pinRepo: PinRepository;
  retry?: RetryOptions;
  now?: () => Date;
}

/** What happened to the pin's photo. */
export type PinPhotoOutcome = "restored" | "cleared" | "unchanged";

export interface UnpublishResult {
  status: string;
  pinPhoto: PinPhotoOutcome;
  /** The photo the pin shows now, when it was put back. */
  restoredImageUrl: string | null;
}

const BULK_FILE = /\/pin-catalogue\/[^/]+\/bulk-([0-9a-zA-Z-]+)\.jpg(?:$|\?)/;

/** The pin-catalogue path of a public URL ("<pin uuid>/bulk-<item>.jpg"), or null. */
export function publicPathOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const i = url.indexOf("/pin-catalogue/");
  if (i < 0) return null;
  return url.slice(i + "/pin-catalogue/".length).split("?")[0] || null;
}

/** The status an unpublished item goes to. */
export function statusAfterUnpublish(item: Pick<UnpublishableItem, "candidates">, next: UnpublishNext): string {
  if (next === "publish") return "cleaned";
  if (next === "skip") return "skipped";
  return (item.candidates ?? []).length > 0 ? "suggested" : "unmatched";
}

/**
 * The photo to put back on the pin: the one this item replaced, unless that
 * was another matcher photo that has been unpublished since (its file is gone).
 */
async function restorable(db: SupabaseClient, replaced: string | null | undefined, selfId: string): Promise<string | null> {
  if (!replaced) return null;
  const other = BULK_FILE.exec(replaced)?.[1];
  if (!other) return replaced; // not a matcher photo: its file is never removed by this tool
  if (other === selfId) return null;
  const { data, error } = await db.from("bulk_image_items").select("status, published_image_url").eq("id", other).maybeSingle();
  if (error) throw new Error(error.message);
  const row = data as { status: string; published_image_url: string | null } | null;
  return row && row.status === "published" && row.published_image_url === replaced ? replaced : null;
}

export async function unpublishItem(
  item: UnpublishableItem,
  next: UnpublishNext,
  deps: UnpublishDeps,
): Promise<UnpublishResult> {
  if (item.status !== "published") {
    throw new UnpublishBlockedError(`This photo is ${item.status}, not published.`, "not_published");
  }
  const retry = { onRetry: logRetry("unpublish"), ...deps.retry };
  const ours = item.published_image_url ?? null;
  const pinhuntId = item.matched_pinhunt_id;

  // 1. The pin's photo.
  let pinPhoto: PinPhotoOutcome = "unchanged";
  let restoredImageUrl: string | null = null;
  if (pinhuntId) {
    const { data: pin } = await withRetry(async () => {
      const r = await deps.db.from("pins").select("id, image_url").eq("pinhunt_id", pinhuntId).maybeSingle();
      if (r.error) throw new Error(r.error.message);
      return r;
    }, retry);
    const current = (pin as { image_url: string | null } | null)?.image_url ?? null;
    const showsOurs = !!current && (current === ours || current.includes(`/bulk-${item.id}.jpg`));
    if (pin && showsOurs) {
      const restoreTo = await restorable(deps.db, item.replaced_image_url, item.id);
      const setImage = deps.pinRepo.setPinImageIfCurrent?.bind(deps.pinRepo);
      let changed: boolean;
      if (setImage) {
        changed = await withRetry(() => setImage(pinhuntId, restoreTo, current), retry);
      } else {
        // Without a compare-and-set, the plain update: null clears the photo.
        await withRetry(() => deps.pinRepo.updatePin(pinhuntId, {
          imageUrl: restoreTo as string, needsFrontImage: restoreTo === null,
        }), retry);
        changed = true;
      }
      if (changed) {
        pinPhoto = restoreTo ? "restored" : "cleared";
        restoredImageUrl = restoreTo;
      }
    }
  }

  // 2. Its provenance row (and, by cascade, its look-alike index entry).
  await withRetry(async () => {
    const { error } = await deps.db.from("pin_images").delete().eq("source", BULK_SOURCE).eq("source_record_id", item.id);
    if (error) throw new Error(error.message);
  }, retry);

  // 3. The public copy, unless the pin still shows it (someone set it back by hand).
  const path = publicPathOf(ours);
  if (path && (pinPhoto !== "unchanged" || !(await pinStillShows(deps.db, pinhuntId, ours)))) {
    const { error } = await deps.db.storage.from("pin-catalogue").remove([path]);
    if (error) console.error(`[bulk-images] public copy not removed (item ${item.id}):`, error.message);
  }

  // 4. The item.
  const status = statusAfterUnpublish(item, next);
  const day = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  const what = pinPhoto === "restored" ? "previous photo put back"
    : pinPhoto === "cleared" ? "pin left without a photo"
      : "pin's photo had already been changed, left as it was";
  const note = `Unpublished from ${pinhuntId ?? "unknown pin"} on ${day} (${what}).`;
  const notes = [item.review_notes?.trim(), note].filter(Boolean).join("\n").slice(-1000);
  await withRetry(async () => {
    const { error } = await deps.db.from("bulk_image_items").update({
      status,
      failed_stage: null,
      error: null,
      published_pin_image_id: null,
      published_image_url: null,
      replaced_image_url: null,
      published_by: null,
      published_at: null,
      review_notes: notes,
    }).eq("id", item.id).eq("status", "published");
    if (error) throw new Error(error.message);
  }, retry);

  return { status, pinPhoto, restoredImageUrl };
}

/** The pin still shows this URL (so its file must stay). */
async function pinStillShows(db: SupabaseClient, pinhuntId: string | null, url: string | null): Promise<boolean> {
  if (!pinhuntId || !url) return false;
  const { data } = await db.from("pins").select("image_url").eq("pinhunt_id", pinhuntId).maybeSingle();
  return (data as { image_url: string | null } | null)?.image_url === url;
}
