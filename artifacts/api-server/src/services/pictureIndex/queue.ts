/**
 * Picture index — newly published catalogue photos (#945).
 *
 * The index build (indexer.ts) only reads Pin & Pop reference pictures, so a
 * photo that goes live later (an approved collector contribution, a Bulk
 * Image Matcher or seller publish) was never described, and look-alike search
 * couldn't find the pin by it. After such a publish, the photo is queued here
 * and described in the background:
 *   - best-effort: nothing here throws or blocks the publish; a failure is
 *     logged (and saved as failed when the picture itself is the problem);
 *   - paced with the build (takeVertexSlot), so the two together stay within
 *     PICTURE_INDEX_RATE_PER_MIN;
 *   - keyed by the photo's pin_images row, so a replaced photo (a new row)
 *     gets its own entry, and describing the same row again overwrites it;
 *   - only when the picture index is on (PICTURE_INDEX_ENABLED + Google
 *     credentials). It doesn't touch SCAN_PICTURE_SEARCH.
 * In memory only: a restart drops what's still queued (a handful at most).
 */
import { downloadPicture } from "../boardScan/references";
import { ratePerMinute, takeVertexSlot } from "./indexer";
import { saveEmbedding, type PendingReference } from "./store";
import { embedImage, pictureIndexConfigured, VertexError } from "./vertex";

export interface QueueDeps {
  enabled: () => boolean;
  download: (url: string) => Promise<Buffer>;
  embed: (image: Buffer) => Promise<number[]>;
  save: typeof saveEmbedding;
  sleep: (ms: number) => Promise<void>;
  intervalMs: () => number;
}

const defaultDeps: QueueDeps = {
  enabled: () => pictureIndexConfigured(),
  download: downloadPicture,
  embed: (image) => embedImage(image),
  save: saveEmbedding,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  intervalMs: () => 60_000 / ratePerMinute(),
};

/** Most photos waiting; past this, new ones are dropped (and logged). */
export const MAX_QUEUED = 200;
const MAX_RATE_LIMIT_WAITS = 3;
const RATE_LIMIT_WAIT_MS = 30_000;

const queue: Array<{ ref: PendingReference; deps: QueueDeps }> = [];
let running: Promise<void> | null = null;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

async function describeOne(ref: PendingReference, deps: QueueDeps): Promise<void> {
  let picture: Buffer;
  try {
    picture = await deps.download(ref.image_url);
  } catch (err) {
    await deps.save(ref, null, errText(err)).catch(() => {});
    console.warn("[picture-index] new photo not indexed (download):", errText(err));
    return;
  }
  for (let waits = 0; ; waits++) {
    await takeVertexSlot(deps.intervalMs(), deps.sleep);
    try {
      await deps.save(ref, await deps.embed(picture));
      return;
    } catch (err) {
      if (err instanceof VertexError && err.status === 429 && waits < MAX_RATE_LIMIT_WAITS) {
        await deps.sleep(RATE_LIMIT_WAIT_MS);
        continue;
      }
      console.warn("[picture-index] new photo not indexed:", errText(err));
      return;
    }
  }
}

async function drain(): Promise<void> {
  while (queue.length) {
    const { ref, deps } = queue.shift()!;
    await describeOne(ref, deps).catch((err) => console.warn("[picture-index] new photo not indexed:", errText(err)));
  }
}

function startDrain(): Promise<void> {
  return drain().finally(() => {
    // A photo queued between the loop's last check and here still gets done.
    running = queue.length ? startDrain() : null;
  });
}

/**
 * Queue a just-published catalogue photo for the picture index. Returns at
 * once; never throws.
 */
export function queuePublishedPhoto(ref: PendingReference, deps: QueueDeps = defaultDeps): void {
  try {
    if (!deps.enabled()) return;
    if (!/^https:\/\//.test(ref.image_url)) return;
    if (queue.length >= MAX_QUEUED) {
      console.warn("[picture-index] new-photo queue full; not indexed now:", ref.pin_image_id);
      return;
    }
    queue.push({ ref, deps });
    running ??= startDrain();
  } catch (err) {
    console.warn("[picture-index] could not queue a new photo:", errText(err));
  }
}

/** Tests: resolves once the queue is empty. */
export async function publishedPhotoQueueIdle(): Promise<void> {
  while (running) await running;
}

/** Tests: forget anything queued. */
export function resetPublishedPhotoQueueForTests() {
  queue.length = 0;
}
