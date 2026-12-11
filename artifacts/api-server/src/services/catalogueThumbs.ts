/**
 * Small copies of public catalogue photos (#40).
 *
 * A published pin photo can be up to 1280 px, but most screens show it at
 * 24–172 pt. Next to every photo in the public `pin-catalogue` bucket we keep
 * 256 px and 512 px copies at `thumbs/<width>/<same path>`; the app picks one
 * by display size (artifacts/pinhunt/utils/pinImage.ts, pinImageUriForSize)
 * and falls back to the full photo if a copy is missing. Made here with sharp,
 * not Supabase image transformations, which are billed per image.
 *
 * Every pin-catalogue path is written once per content (bulk publishes name a
 * new file per clean, contributed photos are one file per photo, admin uploads
 * carry ?v=), so files get a year-long cache header (LONG_CACHE).
 *
 * Photos published before this have no copies: services/catalogueThumbsBackfill.ts
 * makes them, when an admin runs it.
 */
import sharp from "sharp";

export const BUCKET = "pin-catalogue";
export const THUMB_WIDTHS = [256, 512] as const;
export type ThumbWidth = (typeof THUMB_WIDTHS)[number];
/** Seconds: one year. Supabase sends it as Cache-Control max-age. */
export const LONG_CACHE = "31536000";

export const thumbPath = (path: string, width: ThumbWidth): string => `thumbs/${width}/${path}`;

/** The path inside the bucket of a pin-catalogue public URL (query dropped), or null for anything else. */
export function catalogueObjectPath(url: string | null | undefined): string | null {
  if (!url) return null;
  const marker = `/storage/v1/object/public/${BUCKET}/`;
  const at = url.indexOf(marker);
  if (at < 0) return null;
  const path = decodeURIComponent(url.slice(at + marker.length).split(/[?#]/)[0] ?? "");
  return path && !path.startsWith("thumbs/") ? path : null;
}

/** A JPEG no wider or taller than `width` (never enlarged). */
export function makeThumb(image: Buffer, width: ThumbWidth): Promise<Buffer> {
  return sharp(image).rotate()
    .resize(width, width, { fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80, mozjpeg: true })
    .toBuffer();
}

interface BucketApi {
  upload(path: string, body: Buffer, opts: { contentType: string; upsert: boolean; cacheControl: string }): PromiseLike<{ error: { message: string } | null }>;
  remove(paths: string[]): PromiseLike<{ error: { message: string } | null }>;
}
interface StorageApi { from(bucket: string): BucketApi }

/**
 * Upload the small copies of a photo just stored at `path`. Best effort: a
 * failure is logged and the app shows the full photo instead.
 * Returns the widths that were stored.
 */
export async function uploadThumbs(storage: StorageApi, path: string, image: Buffer): Promise<ThumbWidth[]> {
  const done: ThumbWidth[] = [];
  for (const width of THUMB_WIDTHS) {
    try {
      const body = await makeThumb(image, width);
      const { error } = await storage.from(BUCKET)
        .upload(thumbPath(path, width), body, { contentType: "image/jpeg", upsert: true, cacheControl: LONG_CACHE });
      if (error) throw new Error(error.message);
      done.push(width);
    } catch (err) {
      console.warn(`[catalogue-thumbs] ${width}px copy of ${path} not stored:`, err instanceof Error ? err.message : err);
    }
  }
  return done;
}

/** Remove a photo's small copies (after the photo itself is removed). Best effort. */
export async function removeThumbs(storage: StorageApi, path: string): Promise<void> {
  const { error } = await storage.from(BUCKET).remove(THUMB_WIDTHS.map((w) => thumbPath(path, w)));
  if (error) console.warn(`[catalogue-thumbs] small copies of ${path} not removed:`, error.message);
}
