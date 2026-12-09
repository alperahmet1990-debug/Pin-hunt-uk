/**
 * Keep sharp (libvips) memory low on the 512 MB production instance.
 *
 * By default sharp caches up to 50 MB of recent operations and decodes each
 * image on as many threads as there are CPU cores, each with its own buffers.
 * The server never reuses a decoded image, and the instance has well under
 * one core, so neither helps here; both add to the peaks that restarted the
 * production API on 8–9 Dec 2026 during board-scan reviews.
 */
import sharp from "sharp";

export function limitSharpMemory(): void {
  sharp.cache(false);
  sharp.concurrency(1);
}
