import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetIndexerForTests, takeVertexSlot } from "./indexer";
import {
  MAX_QUEUED, publishedPhotoQueueIdle, queuePublishedPhoto, resetPublishedPhotoQueueForTests, type QueueDeps,
} from "./queue";
import type { PendingReference } from "./store";
import { VertexError } from "./vertex";

// #945: a photo that goes live after the build is described in the background,
// paced with the build, and never fails (or blocks) the publish itself.

const ref = (i: number): PendingReference => ({
  pin_image_id: `img-${i}`, pin_id: `pin-${i}`, image_url: `https://cdn.test/pin-images/${i}.jpg`,
});

function fakeDeps(over: Partial<QueueDeps> = {}) {
  const saved: Array<{ id: string; embedding: number[] | null; problem?: string | null }> = [];
  const sleeps: number[] = [];
  const deps: QueueDeps = {
    enabled: () => true,
    download: async (url) => Buffer.from(url),
    embed: async () => [0.1, 0.2],
    save: async (r, embedding, problem) => { saved.push({ id: r.pin_image_id, embedding, problem }); },
    sleep: async (ms) => { sleeps.push(ms); },
    intervalMs: () => 600,
    ...over,
  };
  return { deps, saved, sleeps };
}

beforeEach(() => { resetIndexerForTests(); resetPublishedPhotoQueueForTests(); vi.spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

describe("picture index: newly published photos (#945)", () => {
  it("describes a queued photo once, keyed by its pin_images row", async () => {
    const f = fakeDeps();
    queuePublishedPhoto(ref(1), f.deps);
    await publishedPhotoQueueIdle();
    expect(f.saved).toEqual([{ id: "img-1", embedding: [0.1, 0.2], problem: undefined }]);
  });

  it("does nothing when the picture index is off", async () => {
    const f = fakeDeps({ enabled: () => false });
    queuePublishedPhoto(ref(1), f.deps);
    await publishedPhotoQueueIdle();
    expect(f.saved).toEqual([]);
  });

  it("skips URLs that aren't https", async () => {
    const f = fakeDeps();
    queuePublishedPhoto({ ...ref(1), image_url: "file:///etc/passwd" }, f.deps);
    await publishedPhotoQueueIdle();
    expect(f.saved).toEqual([]);
  });

  it("never throws, even when the index check itself throws", () => {
    const f = fakeDeps({ enabled: () => { throw new Error("boom"); } });
    expect(() => queuePublishedPhoto(ref(1), f.deps)).not.toThrow();
  });

  it("saves a picture that can't be downloaded as failed and carries on", async () => {
    const f = fakeDeps({ download: async (url) => { if (url.includes("/1.jpg")) throw new Error("404"); return Buffer.from(url); } });
    queuePublishedPhoto(ref(1), f.deps);
    queuePublishedPhoto(ref(2), f.deps);
    await publishedPhotoQueueIdle();
    expect(f.saved).toEqual([
      { id: "img-1", embedding: null, problem: "404" },
      { id: "img-2", embedding: [0.1, 0.2], problem: undefined },
    ]);
  });

  it("waits and retries when Google is busy (429), then gives up after a few tries", async () => {
    let calls = 0;
    const f = fakeDeps({ embed: async () => { calls++; throw new VertexError("busy", 429); } });
    queuePublishedPhoto(ref(1), f.deps);
    await publishedPhotoQueueIdle();
    expect(calls).toBe(4);
    expect(f.sleeps.filter((ms) => ms === 30_000)).toHaveLength(3);
    expect(f.saved).toEqual([]);
  });

  it("a save failure doesn't stop the next photo", async () => {
    let first = true;
    const saved: string[] = [];
    const f = fakeDeps({ save: async (r) => { if (first) { first = false; throw new Error("db down"); } saved.push(r.pin_image_id); } });
    queuePublishedPhoto(ref(1), f.deps);
    queuePublishedPhoto(ref(2), f.deps);
    await publishedPhotoQueueIdle();
    expect(saved).toEqual(["img-2"]);
  });

  it("shares the build's pace: photos queued together go one interval apart", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const f = fakeDeps();
    // The build has just taken a slot.
    await takeVertexSlot(600, f.deps.sleep);
    queuePublishedPhoto(ref(1), f.deps);
    queuePublishedPhoto(ref(2), f.deps);
    await publishedPhotoQueueIdle();
    expect(f.sleeps).toEqual([600, 1200]);
  });

  it("drops photos past the queue limit instead of growing without bound", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const f = fakeDeps({ download: async (url) => { await gate; return Buffer.from(url); } });
    for (let i = 0; i < MAX_QUEUED + 5; i++) queuePublishedPhoto(ref(i), f.deps);
    release();
    await publishedPhotoQueueIdle();
    // The first is already being worked on when the rest are queued.
    expect(f.saved).toHaveLength(MAX_QUEUED + 1);
  });
});
