import request from "supertest";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createFakeDb as CreateFakeDb } from "../services/bulkImages/fakeDb.test-helper";

// POST /items/:id/keep (Admin → eBay Seller Photos → Paint what to keep).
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
const KEEP_MIDDLE = [{ r: 0.2, points: [[0.5, 0.5]] }];

function seed(over: Record<string, unknown> = {}) {
  state.fake = createFakeDb({
    profiles: [{ id: "creator-1", is_app_creator: true }],
    bulk_image_items: [{
      id: "a", batch_id: "B1", status: "published", failed_stage: null, matched_pinhunt_id: "PHUK-A",
      original_path: "B1/a/cropped-5.jpg", cleaned_path: "B1/a/cleaned-1.jpg", cleaned_sha256: "abc",
      pixian_calls: 1, published_image_url: PIN_URL, published_at: "2026-12-07T10:00:00Z", candidates: [],
      description: { hint: { title: "Moana" } },
      ...over,
    }],
    pins: [{ id: "pa", pinhunt_id: "PHUK-A", image_url: PIN_URL, needs_front_image: false }],
  });
}

describe("keep brush on the photo before clean-up", () => {
  beforeEach(async () => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    delete process.env.PIXIAN_API_ID;
    delete process.env.PIXIAN_API_SECRET;
    seed();
    // The crop: a black card; Pixian's clean-up: plain white (it lost the pin).
    const black = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#101010" } }).jpeg().toBuffer();
    const white = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#fff" } }).jpeg().toBuffer();
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/cropped-5.jpg", black);
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/cleaned-1.jpg", white);
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("keeps what was painted from the crop as a new cleaned file; the pin keeps its photo until published", async () => {
    const res = await post("a/keep", { strokes: KEEP_MIDDLE });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "cleaned", erased: true });
    expect(String(item().cleaned_path)).toMatch(/^B1\/a\/kept-\d+\.jpg$/);
    expect(item()).toMatchObject({
      status: "cleaned", pixian_calls: 1, published_image_url: PIN_URL,
      description: { hint: { title: "Moana" }, eraseBase: "B1/a/cleaned-1.jpg" },
    });
    const out = file(item().cleaned_path)!;
    // The dark crop is kept in the middle (it was painted), white round it.
    expect((await pixel(out, 600, 600)).every((c) => c < 60)).toBe(true);
    expect((await pixel(out, 10, 10)).every((c) => c > 240)).toBe(true);
    expect(state.fake!.tables.pins[0]).toMatchObject({ image_url: PIN_URL });
    expect(file("B1/a/cleaned-1.jpg")).toBeTruthy();
  });

  it("painting again replaces the last kept file; Undo all erasing goes back to Pixian's clean-up", async () => {
    await post("a/keep", { strokes: KEEP_MIDDLE });
    const first = item().cleaned_path;
    await new Promise((r) => setTimeout(r, 2));
    await post("a/keep", { strokes: [{ r: 0.1, points: [[0.5, 0.5]] }] });
    expect(item().cleaned_path).not.toBe(first);
    expect(file(first)).toBeUndefined();
    expect(item().description).toMatchObject({ eraseBase: "B1/a/cleaned-1.jpg" });
    const back = await post("a/erase", { restore: true });
    expect(back.status).toBe(200);
    expect(item().cleaned_path).toBe("B1/a/cleaned-1.jpg");
  });

  it("rescues a photo whose clean-up failed, with nothing to go back to", async () => {
    seed({ status: "failed", failed_stage: "clean", error: "Pixian said no", cleaned_path: null, published_image_url: null });
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/cropped-5.jpg",
      await sharp({ create: { width: 50, height: 50, channels: 3, background: "#101010" } }).jpeg().toBuffer());
    const res = await post("a/keep", { strokes: KEEP_MIDDLE });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "cleaned", erased: false });
    expect(item()).toMatchObject({ status: "cleaned", failed_stage: null, error: null });
    expect(item().description).not.toHaveProperty("eraseBase");
  });

  it("Crop & watermark: the crop is the cleaned photo at once, with no Pixian call; the pin keeps its photo", async () => {
    const first = await sharp({ create: { width: 400, height: 300, channels: 3, background: "#808080" } }).jpeg().toBuffer();
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/original.jpg", first);
    const res = await post("a/crop", { box: [0.1, 0.1, 0.9, 0.9], on: "source", clean: false });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "cleaned" });
    const it0 = item();
    expect(String(it0.original_path)).toMatch(/^B1\/a\/cropped-\d+\.jpg$/);
    expect(it0).toMatchObject({ status: "cleaned", cleaned_path: it0.original_path, pixian_calls: 1, published_image_url: PIN_URL });
    expect(it0.cleaned_sha256).not.toBe("abc");
    const meta = await sharp(file(it0.cleaned_path)!).metadata();
    expect([meta.width, meta.height]).toEqual([320, 240]);
    expect(file("B1/a/cropped-5.jpg")).toBeUndefined();
    expect(state.fake!.tables.pins[0]).toMatchObject({ image_url: PIN_URL });
    // Even with every clean-up used, as Pixian isn't called.
    seed({ pixian_calls: 9 });
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/original.jpg", first);
    expect((await post("a/crop", { box: [0.2, 0.2, 0.8, 0.8], on: "source", clean: false })).status).toBe(200);
    expect((await post("a/crop", { box: [0.2, 0.2, 0.7, 0.7], on: "source" })).status).toBe(409);
    // The same crop again, unchanged: still allowed, as only the clean-up is left out.
    await new Promise((r) => setTimeout(r, 2));
    const again = await post("a/crop", { box: [0.2, 0.2, 0.8, 0.8], on: "source", clean: false });
    expect(again.status).toBe(200);
    expect(item()).toMatchObject({ status: "cleaned" });
    expect(item().cleaned_path).toBe(item().original_path);
    // An unmatched photo has no pin to publish to.
    seed({ status: "suggested", matched_pinhunt_id: null });
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/original.jpg", first);
    expect((await post("a/crop", { box: [0.2, 0.2, 0.8, 0.8], on: "source", clean: false })).status).toBe(409);
  });

  it("refuses no strokes, nothing kept, a photo still being cleaned and an unmatched one", async () => {
    expect((await post("a/keep", { strokes: [] })).status).toBe(400);
    const none = await post("a/keep", { strokes: [{ r: 0.1, points: [[0.5, 0.5]], cut: true }] });
    expect(none.status).toBe(400);
    expect(none.body.error).toMatch(/nothing is kept/);
    seed({ status: "cleaning" });
    expect((await post("a/keep", { strokes: KEEP_MIDDLE })).body.error).toMatch(/still being cleaned/);
    seed({ status: "cleaned", matched_pinhunt_id: null });
    expect((await post("a/keep", { strokes: KEEP_MIDDLE })).status).toBe(409);
  });
});
