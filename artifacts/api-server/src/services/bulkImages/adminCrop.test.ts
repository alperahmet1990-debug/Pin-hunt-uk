import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { composeBox, cropFromSource, parseRotate, sameCropBox, savedAdminCrop, sourceBoxFor, sourcePathFor, startingBox, withAdminCrop } from "./adminCrop";
import type { BulkMatchResult } from "./match";
import { BUCKET, matchItem } from "./pipeline";
import { createFakeDb } from "./fakeDb.test-helper";

describe("admin crop box", () => {
  it("starts the editor on the saved crop, else the describe box while uncropped, else the whole photo", () => {
    const saved = { adminCrop: { box: [0.2, 0.2, 0.6, 0.7], by: "u", at: "t" }, box: [0, 0, 1, 1] };
    expect(startingBox({ original_path: "B/a/cropped-1.jpg", description: saved })).toEqual([0.2, 0.2, 0.6, 0.7]);
    expect(startingBox({ original_path: "B/a/original.jpg", description: { box: [0.1, 0.1, 0.5, 0.5] } })).toEqual([0.1, 0.1, 0.5, 0.5]);
    // An older crop (no saved box): the describe box was on the crop, not the first upload.
    expect(startingBox({ original_path: "B/a/cropped-1.jpg", description: { box: [0.1, 0.1, 0.5, 0.5] } })).toBeNull();
    expect(startingBox({ original_path: "B/a/original.jpg", description: null })).toBeNull();
    expect(savedAdminCrop({ adminCrop: { box: [0, "x", 1, 1] } })).toBeNull();
  });

  it("maps a box drawn on a crop back onto the first upload", () => {
    expect(composeBox([0.2, 0.4, 0.6, 0.8], [0, 0, 1, 1])).toEqual([0.2, 0.4, 0.6, 0.8]);
    const c = composeBox([0.2, 0.4, 0.6, 0.8], [0.5, 0.5, 1, 1]);
    [0.4, 0.6, 0.6, 0.8].forEach((v, i) => expect(c[i]).toBeCloseTo(v));
  });

  it("takes the box as drawn on the first upload, or maps an older app's box through the saved crop", () => {
    const cropped = { original_path: "B/a/cropped-1.jpg", description: withAdminCrop({ hint: { title: "x" } }, [0.2, 0.4, 0.6, 0.8], null, "t") };
    expect(sourceBoxFor(cropped, [0.1, 0.1, 0.9, 0.9], "source")).toEqual([0.1, 0.1, 0.9, 0.9]);
    expect(sourceBoxFor(cropped, [0, 0, 1, 1], undefined)).toEqual([0.2, 0.4, 0.6, 0.8]);
    expect(sourceBoxFor({ original_path: "B/a/original.jpg" }, [0.1, 0.1, 0.9, 0.9], undefined)).toEqual([0.1, 0.1, 0.9, 0.9]);
    expect(sourceBoxFor({ original_path: "B/a/cropped-1.jpg", description: {} }, [0.1, 0.1, 0.9, 0.9], undefined)).toBeNull();
    expect((cropped.description as { hint: unknown }).hint).toEqual({ title: "x" });
  });

  it("treats a box let go where it started as no change", () => {
    expect(sameCropBox([0.1, 0.1, 0.5, 0.5], [0.1001, 0.1, 0.5, 0.5])).toBe(true);
    expect(sameCropBox([0.1, 0.1, 0.5, 0.5], [0.11, 0.1, 0.5, 0.5])).toBe(false);
    expect(sameCropBox(null, [0.1, 0.1, 0.5, 0.5])).toBe(false);
  });

  it("cuts the box out of the first upload with no padding", async () => {
    const src = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#0a0" } }).jpeg().toBuffer();
    const out = await sharp(await cropFromSource(src, [0.25, 0.5, 0.75, 1])).metadata();
    expect([out.width, out.height]).toEqual([200, 100]);
    expect(sourcePathFor({ id: "a", batch_id: "B" })).toBe("B/a/original.jpg");
  });

  it("reads a turn in degrees: none is 0, rubbish is refused, the rest wraps to -180…180", () => {
    expect(parseRotate(undefined)).toBe(0);
    expect(parseRotate(null)).toBe(0);
    expect(parseRotate("x")).toBeUndefined();
    expect(parseRotate(Infinity)).toBeUndefined();
    expect(parseRotate(270)).toBe(-90);
    expect(parseRotate(-3.14159)).toBe(-3.1);
  });

  it("straightens the first upload before cutting the box", async () => {
    const src = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#0a0" } }).jpeg().toBuffer();
    const out = await sharp(await cropFromSource(src, [0, 0, 1, 1], 90)).metadata();
    expect([out.width, out.height]).toEqual([200, 400]);
  });

  it("grows the canvas for a small turn as the app's crop editor draws it (w·cos + h·sin)", async () => {
    // The editor (BulkCropModal turnedSize) shows the turned photo at this size, so a box drawn
    // on it is the same fraction of what the server cuts from.
    const src = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#0a0" } }).jpeg().toBuffer();
    for (const deg of [7, 30, -12]) {
      const r = (Math.abs(deg) * Math.PI) / 180;
      const out = await sharp(await cropFromSource(src, [0, 0, 1, 1], deg)).metadata();
      expect(Math.abs(out.width! - (400 * Math.cos(r) + 200 * Math.sin(r)))).toBeLessThanOrEqual(1);
      expect(Math.abs(out.height! - (400 * Math.sin(r) + 200 * Math.cos(r)))).toBeLessThanOrEqual(1);
    }
  });

  it("is kept when the photo is matched again", async () => {
    const description = withAdminCrop({ characters: [] }, [0.2, 0.2, 0.8, 0.8], "admin-1", "2026-12-09T00:00:00Z");
    const fake = createFakeDb({
      bulk_image_items: [{ id: "a", batch_id: "B", status: "uploaded", original_path: "B/a/cropped-1.jpg", match_attempts: 0, description }],
    });
    await fake.db.storage.from(BUCKET).upload("B/a/cropped-1.jpg", await sharp({ create: { width: 64, height: 64, channels: 3, background: "#888" } }).jpeg().toBuffer());
    const result: BulkMatchResult = {
      candidates: [], description: { characters: ["Stitch"], keywords: [] }, topConfidence: 0, band: "none",
      verified: false, aiCalls: 1, inputTokens: 0, outputTokens: 0,
    };
    const row = fake.tables.bulk_image_items[0];
    await matchItem({ ...row } as never, { db: fake.db, match: vi.fn(async () => result), clean: vi.fn() });
    expect(row.description).toMatchObject({ characters: ["Stitch"], adminCrop: { box: [0.2, 0.2, 0.8, 0.8], by: "admin-1" } });
  });
});
