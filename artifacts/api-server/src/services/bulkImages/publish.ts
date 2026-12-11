/**
 * Bulk Image Matcher — publish an approved, cleaned photo as a pin's
 * catalogue image.
 *
 * Follows the existing contributed-photo publishing rules
 * (services/contributed-images.ts): the public copy goes into the public
 * pin-catalogue bucket with the PinHunt watermark burned in (the private
 * cleaned original stays clean), pins.image_url is set through the
 * PinRepository, and a pin_images row records it as approved.
 *
 * Extra rules for bulk uploads:
 *   - the batch must record public display permission;
 *   - a pin that already has a catalogue photo is only replaced when the
 *     admin explicitly says so (replaceExisting), and the replaced URL is
 *     kept on the item;
 *   - the pin_images row carries the provenance: source =
 *     'pinhunt_bulk_upload', source_record_id = the bulk item id (→ batch →
 *     supplier, permission basis, licence), content_hash of the cleaned photo;
 *   - a photo from an authorised seller (seller_photos.bulk_item_id, 090)
 *     whose row allows public display gets the seller's public credit in
 *     pin_images.attribution_text (092), shown as "Photo: <credit>" in the app;
 *     any other photo is credited "PinHunt admin" (PINHUNT_ADMIN_CREDIT).
 *     Without 092 the photo is published without a credit.
 *
 * Re-running after a partial failure is safe: storage uses upsert, and an
 * existing pin_images row for this item is reused.
 */
import { LONG_CACHE, uploadThumbs } from "../catalogueThumbs";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PinRepository } from "@workspace/pin-repository";
import { watermarkPinPhoto } from "../watermark";
import { BUCKET, download } from "./pipeline";
import { logRetry, withRetry, type RetryOptions } from "./retry";
import { queuePublishedPhoto } from "../pictureIndex/queue";
import { isOwnPublicUrl } from "./ownUrl";

export const BULK_SOURCE = "pinhunt_bulk_upload";
/** The credit on a matcher photo that isn't from an authorised seller ("Photo: PinHunt admin"). */
export const PINHUNT_ADMIN_CREDIT = "PinHunt admin";

export class PublishBlockedError extends Error {
  constructor(message: string, readonly code: "no_permission" | "has_image" | "not_ready", readonly existingImageUrl?: string) {
    super(message);
    this.name = "PublishBlockedError";
  }
}

export interface PublishableItem {
  id: string;
  batch_id: string;
  status: string;
  matched_pinhunt_id: string | null;
  cleaned_path: string | null;
  cleaned_sha256: string | null;
  /** Set once the item has been published: a later publish is a replacement (crop & clean again). */
  published_image_url?: string | null;
}

/**
 * The public file for this publish. The first is bulk-<item>.jpg (what the
 * recrop tooling and audit SQL expect); a re-cleaned photo published later
 * gets bulk-<item>-<hash>.jpg, so phones and the CDN don't keep showing the
 * cached old one, and a retry of the same file reuses the same path.
 */
export function publicPathFor(
  pinId: string,
  item: Pick<PublishableItem, "id" | "cleaned_sha256" | "published_image_url"> & { cleaned_path?: string | null },
): string {
  if (!item.published_image_url) return `${pinId}/bulk-${item.id}.jpg`;
  // No stored hash (older rows): name it after the cleaned file instead, so a retry still reuses the path.
  const tag = (item.cleaned_sha256 ?? "").slice(0, 12)
    || createHash("sha256").update(item.cleaned_path ?? `${item.id}:${item.published_image_url}`).digest("hex").slice(0, 12);
  return `${pinId}/bulk-${item.id}-${tag}.jpg`;
}

/**
 * The public credit for a bulk item that came from an authorised seller, or
 * null: no seller, the seller doesn't allow public display, isn't active, or
 * the seller tables (090) aren't there.
 */
export async function sellerCreditForBulkItem(db: SupabaseClient, bulkItemId: string): Promise<string | null> {
  const { data, error } = await db.from("seller_photos")
    .select("seller:authorised_sellers(display_name, attribution_text, allow_public_display, status)")
    .eq("bulk_item_id", bulkItemId).limit(1).maybeSingle();
  if (error || !data) return null;
  const seller = (data as { seller: SellerCreditRow | SellerCreditRow[] | null }).seller;
  const s = Array.isArray(seller) ? seller[0] : seller;
  if (!s || !s.allow_public_display || s.status !== "active") return null;
  const credit = (s.attribution_text?.trim() || s.display_name?.trim() || "").slice(0, 120);
  return credit || null;
}

/**
 * The credit a bulk item is published with: its seller's credit; none when it
 * came from a seller who doesn't (or no longer) allow it to be shown under
 * their name; "PinHunt admin" when no seller is behind it at all.
 */
export async function photoCreditForBulkItem(db: SupabaseClient, bulkItemId: string): Promise<string | null> {
  const seller = await sellerCreditForBulkItem(db, bulkItemId);
  if (seller) return seller;
  const { data, error } = await db.from("seller_photos").select("id").eq("bulk_item_id", bulkItemId).limit(1).maybeSingle();
  // Before 090 there are no seller photos: the item can only be PinHunt's own.
  if (error) return /seller_photos|42P01|PGRST205/.test(`${error.message ?? ""} ${(error as { code?: string }).code ?? ""}`) ? PINHUNT_ADMIN_CREDIT : null;
  return data ? null : PINHUNT_ADMIN_CREDIT;
}

interface SellerCreditRow {
  display_name: string | null;
  attribution_text: string | null;
  allow_public_display: boolean;
  status: string;
}

/** Postgres/PostgREST "column doesn't exist" (092 not applied yet). */
function isMissingColumn(err: { code?: string; message?: string } | null): boolean {
  return !!err && (err.code === "42703" || err.code === "PGRST204" || /attribution_text/.test(err.message ?? ""));
}

export interface PublishDeps {
  db: SupabaseClient;
  pinRepo: PinRepository;
  /** Retry timing for temporary Storage/database errors (tests pass a no-wait sleep). */
  retry?: RetryOptions;
}

export async function publishItem(
  item: PublishableItem,
  batch: { permission_public_display: boolean; permission_recorded_at: string },
  adminId: string,
  opts: { replaceExisting?: boolean },
  deps: PublishDeps,
): Promise<{ publicUrl: string; pinImageId: string; replacedImageUrl: string | null }> {
  if (!batch.permission_public_display) {
    throw new PublishBlockedError(
      "This batch has no recorded permission for public display, so its photos can't be published.",
      "no_permission",
    );
  }
  if (!["cleaned", "failed"].includes(item.status) || !item.cleaned_path || !item.matched_pinhunt_id) {
    throw new PublishBlockedError("This photo isn't cleaned and matched yet.", "not_ready");
  }

  const retry = { onRetry: logRetry("publish"), ...deps.retry };
  const { data: pin } = await withRetry(async () => {
    const r = await deps.db.from("pins").select("id, image_url").eq("pinhunt_id", item.matched_pinhunt_id!).maybeSingle();
    if (r.error) throw new Error(r.error.message);
    return r;
  }, retry);
  if (!pin) throw new PublishBlockedError(`Pin ${item.matched_pinhunt_id} no longer exists.`, "not_ready");
  const pinRow = pin as { id: string; image_url: string | null };

  // Is the current image one this item already published (a retry)?
  // Any of this item's own files (first publish, -crop, or a re-cleaned -<hash>).
  const currentIsOurs = isOwnPublicUrl(pinRow.image_url, pinRow.id, item.id);
  if (pinRow.image_url && !currentIsOurs && !opts.replaceExisting) {
    throw new PublishBlockedError(
      "This pin already has a catalogue photo. Confirm the replacement to publish.",
      "has_image",
      pinRow.image_url,
    );
  }

  const storage = deps.db.storage;
  const cleaned = await download(deps.db, item.cleaned_path, deps.retry);
  const watermarked = await watermarkPinPhoto(cleaned);
  const publicPath = publicPathFor(pinRow.id, item);
  await withRetry(async () => {
    const { error: upErr } = await storage.from("pin-catalogue")
      .upload(publicPath, watermarked, { contentType: "image/jpeg", upsert: true, cacheControl: LONG_CACHE });
    if (upErr) throw new Error(`Could not publish image: ${upErr.message}`);
  }, retry);
  await uploadThumbs(storage, publicPath, watermarked);
  const publicUrl = storage.from("pin-catalogue").getPublicUrl(publicPath).data.publicUrl;

  // Provenance row (reused on a retry).
  const { data: existingRow } = await withRetry(async () => {
    const r = await deps.db.from("pin_images").select("id").eq("source", BULK_SOURCE).eq("source_record_id", item.id).maybeSingle();
    if (r.error) throw new Error(r.error.message);
    return r;
  }, retry);
  let pinImageId = (existingRow as { id: string } | null)?.id;
  const credit = await photoCreditForBulkItem(deps.db, item.id);
  if (!pinImageId) {
    const nowIso = new Date().toISOString();
    const row: Record<string, unknown> = {
      pin_id: pinRow.id,
      image_url: publicUrl,
      image_type: "front",
      uploaded_by: adminId,
      status: "approved",
      source: BULK_SOURCE,
      source_record_id: item.id,
      content_hash: item.cleaned_sha256,
      public_display_allowed: true,
      attribution_required: !!credit,
      contributor_consent_at: batch.permission_recorded_at,
      reviewed_by: adminId,
      reviewed_at: nowIso,
      description: `Bulk image matcher, batch ${item.batch_id}`,
    };
    let { data: inserted, error: insErr } = await deps.db.from("pin_images")
      .insert(credit ? { ...row, attribution_text: credit } : row).select("id").single();
    // Before migration 092 there is no credit column: publish without the credit.
    if (insErr && credit && isMissingColumn(insErr)) {
      ({ data: inserted, error: insErr } = await deps.db.from("pin_images").insert(row).select("id").single());
    }
    if (insErr) throw new Error(`Could not record image provenance: ${insErr.message}`);
    pinImageId = (inserted as { id: string }).id;
  } else {
    // A retry, or a re-cleaned photo replacing this item's earlier one (or
    // putting back one that was taken down): the row follows the new file.
    const { error: upErr } = await deps.db.from("pin_images").update({
      image_url: publicUrl, content_hash: item.cleaned_sha256, status: "approved",
    }).eq("id", pinImageId);
    if (upErr) throw new Error(`Could not update image provenance: ${upErr.message}`);
    if (credit) {
      // Make sure the existing row carries the credit (ignored before 092).
      await deps.db.from("pin_images").update({ attribution_text: credit, attribution_required: true })
        .eq("id", pinImageId).is("attribution_text", null);
    }
  }

  await withRetry(() => deps.pinRepo.updatePin(item.matched_pinhunt_id!, { imageUrl: publicUrl, needsFrontImage: false }), retry);
  // Look-alike search can find the pin by its new photo (#945). Background, best-effort.
  queuePublishedPhoto({ pin_image_id: pinImageId, pin_id: pinRow.id, image_url: publicUrl });

  return {
    publicUrl,
    pinImageId,
    replacedImageUrl: pinRow.image_url && !currentIsOurs ? pinRow.image_url : null,
  };
}

export { BUCKET };
