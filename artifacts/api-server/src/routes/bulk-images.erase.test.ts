import request from "supertest";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createFakeDb as CreateFakeDb } from "../services/bulkImages/fakeDb.test-helper";

// POST /items/:id/erase (Admin → eBay Seller Photos → Erase) and the oval crop.
const state = vi.hoisted(() => ({ fake: null as null | ReturnType<typeof CreateFakeDb> }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "creator-1" } }, error: null }) },
    from: (table: string) => state.fake!.db.from(table),
    get storage() { return state.fake!.db.storage; },
  }),
}));

import app from "../app";
import { createFakeDb } from "../services/bulkImages/fakeDb.test-helper";
import { BUCKET } from "../services/bulkImages/pipeline";

const PIN_URL = "https://cdn.test/storage/v1/object/public/pin-catalogue/pa/bulk-a.jpg";
const post = (path: string, body: object) => request(app).post(`/api/admin/bulk-images/items/${path}`).set("Authorization", "Bearer t").send(body);
const item = () => state.fake!.tables.bulk_image_items[0] as Record<string, unknown>;
const file = (p: unknown) => state.fake!.files.get(`${BUCKET}/${String(p)}`);
const pixel = async (img: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
};

describe("erasing leftovers on a cleaned photo", () => {
  beforeEach(async () => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    // No Pixian keys: the clean-up isn't started in the background.
    delete process.env.PIXIAN_API_ID;
    delete process.env.PIXIAN_API_SECRET;
    state.fake = createFakeDb({
      profiles: [{ id: "creator-1", is_app_creator: true }],
      bulk_image_items: [{
        id: "a", batch_id: "B1", status: "published", failed_stage: null, matched_pinhunt_id: "PHUK-A",
        original_path: "B1/a/original.jpg", cleaned_path: "B1/a/cleaned-1.jpg", cleaned_sha256: "abc",
        pixian_calls: 1, published_image_url: PIN_URL, published_at: "2026-12-07T10:00:00Z", candidates: [],
        description: { hint: { title: "Stitch" } },
      }],
      pins: [{ id: "pa", pinhunt_id: "PHUK-A", image_url: PIN_URL, needs_front_image: false }],
    });
    const red = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#c00" } }).jpeg().toBuffer();
    await state.fake.db.storage.from(BUCKET).upload("B1/a/original.jpg", red);
    await state.fake.db.storage.from(BUCKET).upload("B1/a/cleaned-1.jpg", red);
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("paints the strokes white on a new cleaned file; the pin keeps its photo until it is published again", async () => {
    const res = await post("a/erase", { strokes: [{ r: 0.1, points: [[0.1, 0.1], [0.2, 0.1]] }] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "cleaned", erased: true });
    expect(String(item().cleaned_path)).toMatch(/^B1\/a\/erased-\d+\.jpg$/);
    expect(item()).toMatchObject({
      status: "cleaned", published_image_url: PIN_URL,
      description: { hint: { title: "Stitch" }, eraseBase: "B1/a/cleaned-1.jpg" },
    });
    expect(item().cleaned_sha256).not.toBe("abc");
    expect((await pixel(file(item().cleaned_path)!, 20, 20)).every((c) => c > 240)).toBe(true);
    expect(state.fake!.tables.pins[0]).toMatchObject({ image_url: PIN_URL });
    // The photo as cleaned is kept, so the erasing can be undone.
    expect(file("B1/a/cleaned-1.jpg")).toBeTruthy();
  });

  it("erasing again builds on the last erase and drops it; restore goes back to the photo as cleaned", async () => {
    await post("a/erase", { strokes: [{ r: 0.05, points: [[0.1, 0.1]] }] });
    const first = item().cleaned_path;
    await new Promise((r) => setTimeout(r, 2));
    await post("a/erase", { strokes: [{ r: 0.05, points: [[0.9, 0.9]] }] });
    expect(item().cleaned_path).not.toBe(first);
    expect(file(first)).toBeUndefined();
    expect(item().description).toMatchObject({ eraseBase: "B1/a/cleaned-1.jpg" });
    const back = await post("a/erase", { restore: true });
    expect(back.status).toBe(200);
    expect(item()).toMatchObject({ cleaned_path: "B1/a/cleaned-1.jpg", status: "cleaned" });
    expect(item().description).not.toHaveProperty("eraseBase");
    expect((await post("a/erase", { restore: true })).status).toBe(409);
  });

  it("refuses no strokes, and a photo with nothing cleaned yet", async () => {
    expect((await post("a/erase", { strokes: [] })).status).toBe(400);
    Object.assign(item(), { status: "confirmed", cleaned_path: null });
    const res = await post("a/erase", { strokes: [{ r: 0.05, points: [[0.5, 0.5]] }] });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/still being cleaned/);
  });

  it("an oval crop whites out the corners before clean-up and is saved with the crop; a new crop forgets the erasing", async () => {
    Object.assign(item(), { description: { eraseBase: "B1/a/cleaned-1.jpg" } });
    const res = await post("a/crop", { box: [0, 0, 1, 1], on: "source", shape: "oval" });
    expect(res.status).toBe(200);
    const cropped = file(item().original_path)!;
    expect((await pixel(cropped, 2, 2)).every((c) => c > 240)).toBe(true);
    expect(item().description).toMatchObject({ adminCrop: { shape: "oval" } });
    expect(item().description).not.toHaveProperty("eraseBase");
  });

  it("turns away a shape it doesn't know, and an oval from an older app", async () => {
    expect((await post("a/crop", { box: [0.1, 0.1, 0.9, 0.9], shape: "star", on: "source" })).status).toBe(400);
    expect((await post("a/crop", { box: [0.1, 0.1, 0.9, 0.9], shape: "oval" })).status).toBe(400);
    expect(item().status).toBe("published");
  });
});
