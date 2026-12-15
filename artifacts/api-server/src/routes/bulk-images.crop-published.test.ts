import request from "supertest";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createFakeDb as CreateFakeDb } from "../services/bulkImages/fakeDb.test-helper";

// POST /crop on a published photo (Published photos → Crop & clean again):
// the item goes back to clean-up, and the pin keeps showing the old photo
// until the new one is published.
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

describe("POST /admin/bulk-images/items/:id/crop on a published photo", () => {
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
      }],
      pins: [{ id: "pa", pinhunt_id: "PHUK-A", image_url: PIN_URL, needs_front_image: false }],
      pin_images: [{ id: "ia", pin_id: "pa", source: "pinhunt_bulk_upload", source_record_id: "a", status: "approved", image_url: PIN_URL }],
    });
    const photo = await sharp({ create: { width: 200, height: 200, channels: 3, background: "#0a0" } }).jpeg().toBuffer();
    await state.fake.db.storage.from(BUCKET).upload("B1/a/original.jpg", photo);
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("sends the item back to clean-up and leaves the pin and its photo record untouched", async () => {
    const res = await request(app).post("/api/admin/bulk-images/items/a/crop")
      .set("Authorization", "Bearer t").send({ box: [0.1, 0.1, 0.9, 0.9] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "confirmed", canRematch: false });

    const item = state.fake!.tables.bulk_image_items[0];
    expect(item).toMatchObject({ status: "confirmed", cleaned_path: null, cleaned_sha256: null, published_image_url: PIN_URL });
    expect(String(item.original_path)).toMatch(/^B1\/a\/cropped-\d+\.jpg$/);

    expect(state.fake!.tables.pins[0]).toEqual({ id: "pa", pinhunt_id: "PHUK-A", image_url: PIN_URL, needs_front_image: false });
    expect(state.fake!.tables.pin_images[0]).toMatchObject({ status: "approved", image_url: PIN_URL });
  });

  it("straightens the first upload by the turn given, and saves the turn with the crop", async () => {
    const res = await request(app).post("/api/admin/bulk-images/items/a/crop")
      .set("Authorization", "Bearer t").send({ box: [0, 0, 1, 1], on: "source", rotate: 45 });
    expect(res.status).toBe(200);
    const item = state.fake!.tables.bulk_image_items[0];
    const meta = await sharp(state.fake!.files.get(`${BUCKET}/${String(item.original_path)}`)!).metadata();
    // A 200px square turned 45° needs about 283px each way, corners filled white.
    expect(meta.width).toBeGreaterThan(270);
    expect((item.description as { adminCrop?: { rotate?: number } }).adminCrop).toMatchObject({ rotate: 45 });
  });

  it("turns away a turn that isn't a number, or one sent by an older app", async () => {
    const bad = await request(app).post("/api/admin/bulk-images/items/a/crop")
      .set("Authorization", "Bearer t").send({ box: [0.1, 0.1, 0.9, 0.9], on: "source", rotate: "sideways" });
    expect(bad.status).toBe(400);
    const old = await request(app).post("/api/admin/bulk-images/items/a/crop")
      .set("Authorization", "Bearer t").send({ box: [0.1, 0.1, 0.9, 0.9], rotate: 5 });
    expect(old.status).toBe(400);
    expect(state.fake!.tables.bulk_image_items[0].status).toBe("published");
  });
});
