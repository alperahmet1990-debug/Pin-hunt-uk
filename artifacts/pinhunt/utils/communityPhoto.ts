/**
 * communityPhoto — compress and upload photos for community posts.
 *
 * Shared by every flow that uploads to the `community-photos` bucket
 * (create post, edit post / photo replacement) so all paths stay under
 * the 5 MB bucket limit and fail loudly rather than silently.
 *
 * Compression settings intentionally match `submissionImage.ts`.
 */
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import * as ImageManipulator from 'expo-image-manipulator';
import { supabase } from '@/lib/supabase';

/** Maximum pixel dimension for the longer edge of a community photo. */
const MAX_DIMENSION = 1400;
/** JPEG quality 0–1 (0.8 preserves enough detail for pin photos). */
const JPEG_QUALITY = 0.8;

/**
 * Compress a local image URI to stay well under the 5 MB bucket limit.
 * Always outputs JPEG so the mime type and size stay predictable.
 */
/**
 * Web-only: compress via a plain canvas. expo-image-manipulator's web
 * implementation is unreliable (rejects with a raw HTMLCanvasElement),
 * so we do the resize + JPEG re-encode ourselves.
 */
async function compressPhotoWeb(uri: string): Promise<Blob> {
  const sourceBlob = await (await fetch(uri)).blob();

  // Decode: prefer createImageBitmap (applies EXIF orientation via
  // 'from-image'); fall back to an <img> element where unavailable.
  let source: ImageBitmap | HTMLImageElement;
  let cleanup: () => void = () => {};
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(sourceBlob, { imageOrientation: 'from-image' });
    source = bitmap;
    cleanup = () => bitmap.close();
  } else {
    const objectUrl = URL.createObjectURL(sourceBlob);
    try {
      const img = new Image();
      img.src = objectUrl;
      await img.decode();
      source = img;
      cleanup = () => URL.revokeObjectURL(objectUrl);
    } catch (e) {
      URL.revokeObjectURL(objectUrl);
      throw e;
    }
  }

  try {
    const srcWidth = source.width;
    const srcHeight = source.height;
    const scale = Math.min(1, MAX_DIMENSION / Math.max(srcWidth, srcHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(srcWidth * scale);
    canvas.height = Math.round(srcHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, 'image/jpeg', JPEG_QUALITY),
    );
    if (!blob || blob.size === 0) throw new Error('Photo could not be encoded');
    return blob;
  } finally {
    cleanup();
  }
}

export async function compressPhoto(uri: string): Promise<string> {
  // Pass an empty actions array — manipulateAsync still re-encodes at the
  // given quality, which alone is enough to bring most phone photos under 5 MB.
  const result = await ImageManipulator.manipulateAsync(
    uri,
    [],
    { compress: JPEG_QUALITY, format: ImageManipulator.SaveFormat.JPEG },
  );
  // If the image is still very large in pixel terms, do a second pass with resize.
  const longestSide = Math.max(result.width, result.height);
  if (longestSide > MAX_DIMENSION) {
    const resize = result.width >= result.height
      ? { width: MAX_DIMENSION }
      : { height: MAX_DIMENSION };
    const resized = await ImageManipulator.manipulateAsync(
      result.uri,
      [{ resize }],
      { compress: JPEG_QUALITY, format: ImageManipulator.SaveFormat.JPEG },
    );
    return resized.uri;
  }
  return result.uri;
}

/** The photo couldn't be read or re-encoded on the device (before any upload). */
export class PhotoPrepareError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause ?? ''));
    this.name = 'PhotoPrepareError';
  }
}

/**
 * Compress `uri` and upload it to `path` in the `community-photos` bucket.
 * Throws on failure.
 */
async function uploadToCommunityBucket(path: string, uri: string, index: number, bucket = 'community-photos'): Promise<void> {
  // Platform-specific compression + upload bodies:
  // - Web: expo-image-manipulator is unreliable and the RN FormData
  //   file-descriptor trick silently uploads a 0-byte file — compress via
  //   canvas and upload a real Blob.
  // - Native: fetch().blob() does not upload correctly to Supabase Storage;
  //   FormData with a typed file descriptor is the reliable pattern.
  let webBlob: Blob | null = null;
  let compressedUri = '';
  try {
    if (Platform.OS === 'web') webBlob = await compressPhotoWeb(uri);
    else compressedUri = await compressPhoto(uri);
  } catch (e) {
    throw new PhotoPrepareError(e);
  }
  let body: Blob | FormData;
  if (webBlob) {
    body = webBlob;
  } else {
    const formData = new FormData();
    formData.append('file', { uri: compressedUri, name: `photo-${index}.jpg`, type: 'image/jpeg' } as unknown as Blob);
    body = formData;
  }

  const { error } = await supabase.storage
    .from(bucket)
    .upload(path, body, { upsert: false, contentType: 'image/jpeg' });

  // The storage error itself (message and status), so callers can say why.
  if (error) throw error;
}

/**
 * Compress and upload a single local photo URI to the `community-photos`
 * bucket. Returns the public URL. Throws on failure — callers must surface
 * the failure to the user (e.g. "N photos couldn't be uploaded").
 */
export async function uploadCommunityPhoto(
  userId: string,
  uri: string,
  index: number,
): Promise<string> {
  const path = `${userId}/${Date.now()}-${index}.jpg`;
  try {
    await uploadToCommunityBucket(path, uri, index);
  } catch (e) {
    // Community posts and chat keep their old error shape: a plain Error with
    // the message only (no storage status, which userErrorLine would read).
    // The status-carrying error is for wall posts (wallPostErrorLine).
    throw new Error(e instanceof Error ? e.message : String(e));
  }
  const { data } = supabase.storage.from('community-photos').getPublicUrl(path);
  return data.publicUrl;
}

// ─── Profile wall (migration 123) ─────────────────────────────────────────────

/**
 * Wall photos live in their own PRIVATE bucket (123). There are no public
 * URLs: images load through short-lived signed URLs, which storage only
 * issues to people allowed to see the photo (owner, admins, or the wall
 * visibility rule: public, adult, unsuspended, no block either way).
 */
export const WALL_PHOTO_BUCKET = 'wall-photos';
/**
 * How long a signed URL works. Kept short: a viewer who already holds one can
 * load the file until it expires, even after a block, a switch to private or
 * the photo's removal.
 */
const SIGNED_URL_TTL_S = 15 * 60;
/** Re-sign this long before a cached URL expires. */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;
/** createSignedUrls batch size. */
const SIGN_BATCH = 100;

/**
 * Upload a wall photo to `<userId>/wall/<file>.jpg` in the wall-photos
 * bucket — the only folder a wall_photos row may point at. Returns the
 * object path (store it with addWallPhoto); useWallPhotoUrl() displays it.
 */
export async function uploadWallPhoto(userId: string, uri: string): Promise<string> {
  const suffix = Math.random().toString(36).slice(2, 8);
  const path = `${userId}/wall/${Date.now()}-${suffix}.jpg`;
  await uploadToCommunityBucket(path, uri, 0, WALL_PHOTO_BUCKET);
  return path;
}

const signedCache = new Map<string, { url: string; expiresAt: number }>();
const waiting = new Map<string, ((url: string | null) => void)[]>();
let flushQueued = false;

/**
 * Forget every signed URL: on sign-out (the next account on this device must
 * sign its own) and after blocking someone (their photos must not keep loading).
 */
export function clearWallPhotoUrlCache(): void {
  signedCache.clear();
}

function cachedWallPhotoUrl(path: string): string | undefined {
  const hit = signedCache.get(path);
  return hit && hit.expiresAt - REFRESH_MARGIN_MS > Date.now() ? hit.url : undefined;
}

async function flushSignRequests(): Promise<void> {
  flushQueued = false;
  const batch = new Map(waiting);
  waiting.clear();
  const paths = [...batch.keys()];
  for (let i = 0; i < paths.length; i += SIGN_BATCH) {
    const chunk = paths.slice(i, i + SIGN_BATCH);
    const urls = new Map<string, string>();
    try {
      const { data } = await supabase.storage.from(WALL_PHOTO_BUCKET).createSignedUrls(chunk, SIGNED_URL_TTL_S);
      const expiresAt = Date.now() + SIGNED_URL_TTL_S * 1000;
      for (const row of data ?? []) {
        if (row.path && row.signedUrl && !row.error) {
          urls.set(row.path, row.signedUrl);
          signedCache.set(row.path, { url: row.signedUrl, expiresAt });
        }
      }
    } catch {
      // Not allowed or offline: those photos show their placeholder.
    }
    for (const path of chunk) for (const done of batch.get(path) ?? []) done(urls.get(path) ?? null);
  }
}

/**
 * A signed URL for a wall photo's object path, or null when the viewer may
 * not see it. Requests made in the same tick are signed in one call, and
 * URLs are cached until shortly before they expire.
 */
export function signWallPhotoUrl(path: string): Promise<string | null> {
  const hit = cachedWallPhotoUrl(path);
  if (hit) return Promise.resolve(hit);
  return new Promise(resolve => {
    waiting.set(path, [...(waiting.get(path) ?? []), resolve]);
    if (!flushQueued) {
      flushQueued = true;
      setTimeout(() => { void flushSignRequests(); }, 0);
    }
  });
}

/** The signed URL for a wall photo, once it is ready (undefined until then or if not allowed). */
export function useWallPhotoUrl(path: string | undefined): string | undefined {
  const [url, setUrl] = useState<string | undefined>(() => (path ? cachedWallPhotoUrl(path) : undefined));
  useEffect(() => {
    if (!path) { setUrl(undefined); return; }
    const hit = cachedWallPhotoUrl(path);
    if (hit) { setUrl(hit); return; }
    let live = true;
    setUrl(undefined);
    void signWallPhotoUrl(path).then(u => { if (live) setUrl(u ?? undefined); });
    return () => { live = false; };
  }, [path]);
  return url;
}

/**
 * Best-effort removal of a wall photo's file. Storage lets the owner and
 * admins delete it (so moderation removes the file too). The row is the
 * source of truth; a leftover file is unreadable to others once the row is
 * gone and is cleared with the account on deletion.
 */
export async function removeWallPhotoFile(imagePath: string): Promise<void> {
  signedCache.delete(imagePath);
  try {
    await supabase.storage.from(WALL_PHOTO_BUCKET).remove([imagePath]);
  } catch {
    // Ignore: see above.
  }
}
