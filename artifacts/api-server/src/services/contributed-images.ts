/**
 * Publishing a contributed pin photo into the live catalogue — used by admin
 * approval (routes/pin-images.ts) and by an admin's explicit "publish now"
 * on their own contribution (routes/contribute-pin-image.ts). Every other
 * contribution, admins' included by default, waits in the review queue.
 *
 * Copies the Pixian-cleaned object from the private pin-contributed-images
 * bucket into the public pin-catalogue bucket with the PinHunt watermark
 * burned in (services/watermark.ts), writes pins.image_url, and marks the
 * pin_images row approved. The raw original (pin-contributed-raw, migration
 * 080) is never published: once the row is approved it is deleted
 * (discardRawOriginal), as it is on rejection (routes/pin-images.ts).
 *
 * Replace rule (same as services/bulkImages/publish.ts): a pin whose current
 * photo came from somewhere else is only replaced when the caller says so
 * (replaceExisting), or when the current photo is still exactly the one the
 * caller saw (replaceIfCurrentIs). The admin route uses the latter for
 * replacement proposals: the reviewer saw the photo being replaced on the
 * card, but if the pin's photo has changed since the queue loaded, the
 * publish stops with PublishBlockedError('has_image') so the admin sees the
 * new photo before confirming. A "missing photo" contribution for a pin that
 * has since gained a photo stops the same way until the admin confirms.
 *
 * Single approval (#916): the pin's photo is written with a compare-and-set
 * (setPinImageIfCurrent), so if another approval changed it after this one
 * looked, this one stops with 'has_image' and removes its public copy. The
 * row is then marked approved only while still pending. If another admin
 * reviewed it meanwhile, the call fails with PinRepositoryError('CONFLICT');
 * when that review was a rejection, this approval's photo is taken off the
 * pin again first.
 *
 * Safe to re-run after a partial failure: the public object path is fixed
 * per contribution (upsert), a pin already showing this contribution's photo
 * is not treated as "has another photo", and an already-approved row is not
 * reviewed again. No cross-step transaction otherwise: a failure between the
 * storage copy and the DB writes can leave an orphaned public object.
 *
 * Needs a service-role client: cross-bucket storage moves can't be done in
 * SQL, and RLS blocks these writes otherwise.
 */
import { LONG_CACHE, removeThumbs, uploadThumbs } from "./catalogueThumbs";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  PinRepositoryError,
  type ContributedPinImage,
  type PinRepository,
  type IUserPinRepository,
} from "@workspace/pin-repository";
import { PublishBlockedError } from "./bulkImages/publish";
import { watermarkPinPhoto } from "./watermark";
import { queuePublishedPhoto } from "./pictureIndex/queue";

export { PublishBlockedError };

/** Public pin-catalogue path for a contribution. Fixed, so a retry overwrites. */
export function contributedPublicPath(image: Pick<ContributedPinImage, "id" | "pinId">): string {
  return `${image.pinId}/contributed-${image.id}.jpg`;
}

/** Where raw originals live (migration 080). Admin-read only. */
export const RAW_BUCKET = "pin-contributed-raw";

/**
 * True when a raw path is inside the uploader's own folder ({uploadedBy}/…)
 * with no empty, "." or ".." segments. The API only ever writes such paths,
 * but a collector can insert their own pending pin_images row directly (038's
 * insert policy), so a stored path is never trusted to point at their file.
 */
export function isOwnRawPath(path: string | undefined, uploadedBy: string | undefined): path is string {
  if (!path || !uploadedBy) return false;
  const segments = path.split("/");
  return segments[0] === uploadedBy && segments.length > 1 && !segments.some((s) => s === "" || s === "." || s === "..");
}

/**
 * Delete a reviewed contribution's raw original and clear its path. The raw
 * photo exists only for the side-by-side review, so it goes once the row is
 * approved or rejected. Best-effort: a failure is logged (ids only) and never
 * fails the review that called it. Rows without a raw original are a no-op.
 */
export async function discardRawOriginal(
  image: Pick<ContributedPinImage, "id" | "rawStoragePath" | "uploadedBy">,
  serviceClient: SupabaseClient,
): Promise<boolean> {
  if (!image.rawStoragePath) return false;
  if (!isOwnRawPath(image.rawStoragePath, image.uploadedBy)) {
    console.error(`[contributed-images] raw path outside the uploader's folder, not deleted (image ${image.id})`);
    return false;
  }
  try {
    const { error: removeError } = await serviceClient.storage.from(RAW_BUCKET).remove([image.rawStoragePath]);
    if (removeError) throw new Error(removeError.message);
    const { error: updateError } = await serviceClient
      .from("pin_images").update({ raw_storage_path: null }).eq("id", image.id);
    if (updateError) throw new Error(updateError.message);
    return true;
  } catch (err) {
    console.error(`[contributed-images] raw original not deleted (image ${image.id}):`,
      err instanceof Error ? err.message : err);
    return false;
  }
}

export interface PublishContributedOptions {
  /** Replace a catalogue photo that came from somewhere else, whatever it is. */
  replaceExisting?: boolean;
  /**
   * Replace the current catalogue photo only if it is still this URL (the
   * one the reviewer saw). Any other current photo stops with 'has_image'.
   */
  replaceIfCurrentIs?: string;
}

export async function publishContributedImage(
  image: ContributedPinImage,
  reviewerId: string,
  deps: { serviceClient: SupabaseClient; userRepo: IUserPinRepository; pinRepo: PinRepository },
  opts: PublishContributedOptions = {},
): Promise<ContributedPinImage & { publicUrl: string; replacedImageUrl: string | null }> {
  if (!image.pinhuntId) {
    throw new Error("Contributed image is missing its linked pin.");
  }

  const publicPath = contributedPublicPath(image);
  const current = await deps.pinRepo.getPinByPinhuntId(image.pinhuntId);
  if (!current) {
    throw new PublishBlockedError(`Pin ${image.pinhuntId} no longer exists.`, "not_ready");
  }
  const currentUrl = current.imageUrl || null;
  const currentIsOurs = !!currentUrl && currentUrl.includes(`/pin-catalogue/${publicPath}`);
  const replaceAllowed = opts.replaceExisting === true
    || (opts.replaceIfCurrentIs !== undefined && opts.replaceIfCurrentIs === currentUrl);
  if (currentUrl && !currentIsOurs && !replaceAllowed) {
    throw new PublishBlockedError(
      "This pin already has a catalogue photo. Confirm the replacement to publish.",
      "has_image",
      currentUrl,
    );
  }

  const storage = deps.serviceClient.storage;
  const { data: blob, error: downloadError } = await storage
    .from("pin-contributed-images")
    .download(image.storagePath);
  if (downloadError || !blob) {
    throw new Error(`Could not read contributed image: ${downloadError?.message ?? "unknown"}`);
  }

  // Only the public copy is watermarked — the private original stays clean.
  const watermarked = await watermarkPinPhoto(Buffer.from(await blob.arrayBuffer()));

  const { error: uploadError } = await storage
    .from("pin-catalogue")
    .upload(publicPath, watermarked, { contentType: "image/jpeg", upsert: true, cacheControl: LONG_CACHE });
  if (uploadError) {
    throw new Error(`Could not publish image: ${uploadError.message}`);
  }
  await uploadThumbs(storage, publicPath, watermarked);

  const { data: publicUrlData } = storage.from("pin-catalogue").getPublicUrl(publicPath);

  const publicUrl = publicUrlData.publicUrl;
  const isOurs = (url: string | null | undefined) => !!url && url.includes(`/pin-catalogue/${publicPath}`);
  const removePublicCopy = async () => {
    const { error } = await storage.from("pin-catalogue").remove([publicPath]);
    if (error) console.error(`[contributed-images] public copy not removed (image ${image.id}):`, error.message);
    else await removeThumbs(storage, publicPath);
  };

  const setImage = deps.pinRepo.setPinImageIfCurrent?.bind(deps.pinRepo);
  if (setImage) {
    if (!(await setImage(image.pinhuntId, publicUrl, currentUrl))) {
      // Someone else changed the pin's photo after this approval looked.
      const now = (await deps.pinRepo.getPinByPinhuntId(image.pinhuntId))?.imageUrl || null;
      if (!isOurs(now)) {
        await removePublicCopy();
        throw new PublishBlockedError(
          "This pin's photo changed while you were approving. Look at the new photo, then confirm.",
          "has_image",
          now ?? undefined,
        );
      }
      // Already showing this contribution (the same photo approved twice at once).
    }
  } else {
    await deps.pinRepo.updatePin(image.pinhuntId, { imageUrl: publicUrl, needsFrontImage: false });
  }

  let reviewed: ContributedPinImage;
  try {
    reviewed = image.status === "approved"
      ? image
      : await deps.userRepo.markContributedImageReviewed(image.id, reviewerId, { action: "approve" });
  } catch (err) {
    if (err instanceof PinRepositoryError && err.code === "CONFLICT") {
      // Reviewed by someone else meanwhile. If they rejected it, take this
      // photo back off the pin (only if it's still the one showing).
      const latest = await deps.userRepo.getContributedImage(image.id);
      if (latest?.status !== "approved") {
        const restored = setImage
          ? await setImage(image.pinhuntId, currentIsOurs ? null : currentUrl, publicUrl)
          : false;
        if (restored) await removePublicCopy();
      }
    }
    throw err;
  }
  // Only after the row is approved, so a failed publish keeps it for the retry.
  await discardRawOriginal(image, deps.serviceClient);
  // Look-alike search can find the pin by its new photo (#945). Background, best-effort.
  queuePublishedPhoto({ pin_image_id: image.id, pin_id: image.pinId, image_url: publicUrlData.publicUrl });
  return {
    ...reviewed,
    publicUrl,
    replacedImageUrl: currentUrl && !currentIsOurs ? currentUrl : null,
  };
}

/**
 * Take a published contribution back off the catalogue: clear the pin's
 * photo (only while it is still this contribution's public copy, so a photo
 * someone published since is left alone), delete the public copy, and delete
 * the photo record (its look-alike index row goes with it, migration 085).
 * The private cleaned photo stays, so it can be published again to the right
 * pin. The photo the pin showed before isn't restored: it isn't kept.
 * Returns whether the pin's photo was cleared.
 */
export async function unpublishContributedImage(
  image: Pick<ContributedPinImage, "id" | "pinId" | "pinhuntId">,
  deps: { serviceClient: SupabaseClient; pinRepo: PinRepository },
): Promise<{ clearedPinPhoto: boolean }> {
  const publicPath = contributedPublicPath(image);
  let clearedPinPhoto = false;
  if (image.pinhuntId) {
    const currentUrl = (await deps.pinRepo.getPinByPinhuntId(image.pinhuntId))?.imageUrl || null;
    if (currentUrl && currentUrl.includes(`/pin-catalogue/${publicPath}`)) {
      if (!deps.pinRepo.setPinImageIfCurrent) throw new Error("This catalogue can't clear a pin's photo.");
      clearedPinPhoto = await deps.pinRepo.setPinImageIfCurrent(image.pinhuntId, null, currentUrl);
    }
  }
  const { error: deleteError } = await deps.serviceClient.from("pin_images").delete().eq("id", image.id);
  if (deleteError) throw new Error(`Could not delete the photo record: ${deleteError.message}`);
  const { error: removeError } = await deps.serviceClient.storage.from("pin-catalogue").remove([publicPath]);
  if (removeError) console.error(`[contributed-images] public copy not removed (image ${image.id}):`, removeError.message);
  else await removeThumbs(deps.serviceClient.storage, publicPath);
  return { clearedPinPhoto };
}
