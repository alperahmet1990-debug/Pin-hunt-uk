/**
 * Picture index — newly published catalogue photos.
 *
 * The indexer (indexer.ts) describes Pin & Pop reference pictures when an
 * admin runs it. A photo that goes live later (an approved collector
 * contribution, a Bulk Image Matcher or seller publish) is queued here so
 * look-alike search can find its pin soon after, without waiting for a run.
 *
 * One in-memory queue, one picture at a time, started at most
 * PICTURE_INDEX_RATE_PER_MIN per minute (the indexer's pacing), so it stays
 * inside the Vertex quota. Best-effort: queueing never throws and never
 * blocks or fails a publish; a picture that can't be described is saved as
 * failed (so "Retry failed" in the admin screen can see it) and a queue lost
 * to a restart is simply not described. A re-published photo has a new URL, so
 * its row is described again (the same "URL changed" rule as the indexer).
 *
 * Does nothing unless the picture index is configured (Vertex credentials).
 */
import { downloadPicture } from "../boardScan/references";
import * as store from "./store";
import { embedImage, pictureIndexConfigured } from "./vertex";
import { ratePerMinute } from "./indexer";

export interface QueueDeps {
  configured: () => boolean;
  download: (url: string) => Promise<Buffer>;
  embed: (image: Buffer) => Promise<number[]>;
  save: typeof store.saveEmbedding;
  sleep: (ms: number) => Promise<void>;
  rate: () => number;
}

const defaultDeps: QueueDeps = {
  configured: () => pictureIndexConfigured(),
  download: downloadPicture,
  embed: (image) => embedImage(image),
  save: store.saveEmbedding,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  rate: () => ratePerMinute(),
};

let deps: QueueDeps = defaultDeps;
const waiting = new Map<string, store.PendingReference>();
let draining: Promise<void> | null = null;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function drain(): Promise<void> {
  let first = true;
  while (waiting.size > 0) {
    const [key, ref] = waiting.entries().next().value as [string, store.PendingReference];
    waiting.delete(key);
    if (!first) await deps.sleep(60_000 / deps.rate());
    first = false;
    try {
      let picture: Buffer;
      try {
        picture = await deps.download(ref.image_url);
      } catch (err) {
        await deps.save(ref, null, `Couldn't download the picture: ${errText(err)}`);
        continue;
      }
      try {
        await deps.save(ref, await deps.embed(picture));
      } catch (err) {
        await deps.save(ref, null, errText(err));
      }
    } catch (err) {
      // Ids only: never the picture or anything about its owner.
      console.warn(`[picture-index] could not index published picture ${ref.pin_image_id}:`, errText(err).slice(0, 200));
    }
  }
}

/**
 * Queue a published photo for indexing. Returns at once; never throws.
 * `pinId` is the pin's internal uuid, `pinImageId` the pin_images row.
 */
export function queuePublishedPicture(ref: store.PendingReference): void {
  try {
    if (!deps.configured() || !ref.pin_image_id || !ref.pin_id || !/^https:\/\//.test(ref.image_url)) return;
    waiting.set(ref.pin_image_id, ref); // a newer URL for the same row replaces the waiting one
    if (!draining) {
      draining = drain().catch((err) => {
        console.warn("[picture-index] publish queue stopped:", errText(err).slice(0, 200));
      }).finally(() => { draining = null; });
    }
  } catch (err) {
    console.warn("[picture-index] could not queue published picture:", errText(err).slice(0, 200));
  }
}

/** Resolves when the queue is empty (tests). */
export async function pictureQueueIdle(): Promise<void> {
  while (draining) await draining;
}

export function setQueueDepsForTests(d: Partial<QueueDeps> | null) {
  deps = d ? { ...defaultDeps, ...d } : defaultDeps;
  waiting.clear();
}
