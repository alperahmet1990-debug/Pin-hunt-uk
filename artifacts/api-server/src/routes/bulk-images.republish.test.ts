import request from "supertest";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createFakeDb as CreateFakeDb } from "../services/bulkImages/fakeDb.test-helper";

// POST /items/:id/publish on a published photo that was cropped and cleaned
// again (Published photos → "Publish new photo"). The route loads the whole
// item, so publishItem sees its published_image_url: the new photo goes to a
// new public file, and the pin's original "replaced" photo is kept.
const state = vi.hoisted(() => ({ fake: null as null | ReturnType<typeof CreateFakeDb> }));

// The pin repository writes the pin's photo into the fake pins table.
vi.mock("@workspace/pin-repository", async (importOriginal) => {
  const real = await importOriginal<typeof import("@workspace/pin-repository")>();
  return {
    ...real,
    createSupabasePinRepository: () => ({
      updatePin: async (pinhuntId: string, patch: { imageUrl?: string; needsFrontImage?: boolean }) => {
        const pin = state.fake!.tables.pins.find(p => p.pinhunt_id === pinhuntId)!;
        if (patch.imageUrl !== undefined) pin.image_url = patch.imageUrl;
        if (patch.needsFrontImage !== undefined) pin.needs_front_image = patch.needsFrontImage;
      },
    }),
    createSupabaseUserRepository: () => ({ getPinAndPopReferences: async () => ({}) }),
  };
});
// Look-alike indexing of the new photo is background work, not under test here.
vi.mock("../services/pictureIndex/queue", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  queuePublishedPhoto: () => {},
}));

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

const OLD_URL = "https://cdn.test/storage/v1/object/public/pin-catalogue/pa/bulk-a.jpg";
const EARLIER_URL = "https://cdn.test/storage/v1/object/public/pin-catalogue/pa/earlier.jpg";
const NEW_HASH = "0123456789abcdef0123";

describe("POST /admin/bulk-images/items/:id/publish on a re-cleaned published photo", () => {
  beforeEach(async () => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.fake = createFakeDb({
      profiles: [{ id: "creator-1", is_app_creator: true }],
      bulk_image_batches: [{ id: "B1", permission_public_display: true, permission_recorded_at: "2026-12-01T00:00:00Z" }],
      bulk_image_items: [{
        id: "a", batch_id: "B1", status: "cleaned", failed_stage: null, error: null, matched_pinhunt_id: "PHUK-A",
        original_path: "B1/a/cropped-1.jpg", cleaned_path: "B1/a/cleaned-2.jpg", cleaned_sha256: NEW_HASH,
        pixian_calls: 2, published_image_url: OLD_URL, replaced_image_url: EARLIER_URL,
        published_at: "2026-12-07T10:00:00Z", candidates: [],
      }],
      pins: [{ id: "pa", pinhunt_id: "PHUK-A", image_url: OLD_URL, needs_front_image: false }],
      pin_images: [{ id: "ia", pin_id: "pa", source: "pinhunt_bulk_upload", source_record_id: "a", status: "approved", image_url: OLD_URL }],
    });
    const photo = await sharp({ create: { width: 600, height: 600, channels: 3, background: "#0a0" } }).jpeg().toBuffer();
    await state.fake.db.storage.from(BUCKET).upload("B1/a/cleaned-2.jpg", photo);
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("writes the new photo to bulk-<item>-<hash>.jpg and keeps the pin's earlier photo as replaced_image_url", async () => {
    const res = await request(app).post("/api/admin/bulk-images/items/a/publish")
      .set("Authorization", "Bearer t").send({});
    expect(res.status).toBe(200);

    const newPath = `pa/bulk-a-${NEW_HASH.slice(0, 12)}.jpg`;
    expect(String(res.body.publicUrl)).toContain(newPath);
    expect(String(res.body.publicUrl)).not.toBe(OLD_URL);

    const item = state.fake!.tables.bulk_image_items[0];
    expect(item).toMatchObject({ status: "published", replaced_image_url: EARLIER_URL });
    expect(String(item.published_image_url)).toContain(newPath);

    expect(String(state.fake!.tables.pins[0].image_url)).toContain(newPath);
    expect(state.fake!.tables.pin_images).toHaveLength(1);
    expect(state.fake!.tables.pin_images[0]).toMatchObject({ id: "ia", status: "approved" });
    expect(String(state.fake!.tables.pin_images[0].image_url)).toContain(newPath);
  });
});
