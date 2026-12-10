import request from "supertest";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createFakeDb as CreateFakeDb } from "../services/bulkImages/fakeDb.test-helper";

// Editing a bulk photo's crop: the box is drawn on the first upload and saved,
// so the editor reopens on it and a too-tight crop can be widened again.
const state = vi.hoisted(() => ({ fake: null as null | ReturnType<typeof CreateFakeDb> }));

vi.mock("@workspace/pin-repository", async (importOriginal) => {
  const real = await importOriginal<typeof import("@workspace/pin-repository")>();
  return {
    ...real,
    createSupabasePinRepository: () => ({ getPinByPinhuntId: async () => null, getPinsByIds: async () => [] }),
    createSupabaseUserRepository: () => ({ getPinAndPopReferences: async () => ({}) }),
  };
});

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

const crop = (body: object) => request(app).post("/api/admin/bulk-images/items/a/crop").set("Authorization", "Bearer t").send(body);
const item = () => state.fake!.tables.bulk_image_items[0];
const adminBox = () => (item().description as { adminCrop: { box: number[] } }).adminCrop.box;
const exists = async (path: string) => !!(await state.fake!.db.storage.from(BUCKET).download(path)).data;
const stored = async (path: string) => {
  const { data } = await state.fake!.db.storage.from(BUCKET).download(path);
  return sharp(Buffer.from(await data!.arrayBuffer())).metadata();
};

describe("editing a bulk photo's crop", () => {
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
        id: "a", batch_id: "B1", status: "cleaned", failed_stage: null, matched_pinhunt_id: "PHUK-A",
        original_path: "B1/a/original.jpg", cleaned_path: "B1/a/cleaned-1.jpg", cleaned_sha256: "abc",
        pixian_calls: 1, candidates: [],
        description: { characters: ["Stitch"], box: [0.1, 0.1, 0.6, 0.6], hint: { title: "Stitch" } },
      }],
    });
    const photo = await sharp({ create: { width: 400, height: 200, channels: 3, background: "#0a0" } }).jpeg().toBuffer();
    await state.fake.db.storage.from(BUCKET).upload("B1/a/original.jpg", photo);
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("opens the editor on the first upload, starting from the describe box", async () => {
    const res = await request(app).get("/api/admin/bulk-images/items/a").set("Authorization", "Bearer t");
    expect(res.status).toBe(200);
    expect(res.body.crop).toEqual({ sourceUrl: `https://signed.test/${BUCKET}/B1/a/original.jpg`, box: [0.1, 0.1, 0.6, 0.6], saved: false });
  });

  it("saves the box, clears the old clean-up and sends the photo back to be cleaned", async () => {
    const res = await crop({ box: [0.25, 0.5, 0.75, 1], on: "source" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "confirmed", canRematch: false });
    expect(item()).toMatchObject({ status: "confirmed", cleaned_path: null, cleaned_sha256: null });
    expect(item().description).toMatchObject({
      characters: ["Stitch"], hint: { title: "Stitch" },
      adminCrop: { box: [0.25, 0.5, 0.75, 1], by: "creator-1" },
    });
    const meta = await stored(String(item().original_path));
    expect([meta.width, meta.height]).toEqual([200, 100]);

    const detail = await request(app).get("/api/admin/bulk-images/items/a").set("Authorization", "Bearer t");
    expect(detail.body.crop).toMatchObject({ box: [0.25, 0.5, 0.75, 1], saved: true });
  });

  it("can widen a crop again: the new box is cut from the first upload, not the last crop", async () => {
    await crop({ box: [0.4, 0.4, 0.6, 0.6], on: "source" });
    item().status = "cleaned";
    const res = await crop({ box: [0, 0, 1, 1], on: "source" });
    expect(res.status).toBe(200);
    const meta = await stored(String(item().original_path));
    expect([meta.width, meta.height]).toEqual([400, 200]);
    expect(adminBox()).toEqual([0, 0, 1, 1]);
  });

  it("removes the previous crop once the new one is saved, never the first upload", async () => {
    await crop({ box: [0.4, 0.4, 0.6, 0.6], on: "source" });
    const first = String(item().original_path);
    expect(await exists(first)).toBe(true);
    item().status = "cleaned";
    await new Promise((r) => setTimeout(r, 2)); // a new cropped-<ms> name
    expect((await crop({ box: [0, 0, 1, 1], on: "source" })).status).toBe(200);
    expect(await exists(first)).toBe(false);
    expect(await exists(String(item().original_path))).toBe(true);
    expect(await exists("B1/a/original.jpg")).toBe(true);
  });

  it("still saves when the old crop can't be removed, and logs only the item id and the error status", async () => {
    await crop({ box: [0.4, 0.4, 0.6, 0.6], on: "source" });
    item().status = "cleaned";
    const first = String(item().original_path);
    const storage = state.fake!.db.storage;
    const realFrom = storage.from.bind(storage);
    vi.spyOn(storage, "from").mockImplementation(((bucket: string) => ({
      ...realFrom(bucket),
      remove: async () => ({ data: null, error: { message: `Object not found: ${first}`, status: 404 } }),
    })) as never);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await crop({ box: [0, 0, 1, 1], on: "source" });
    const lines = warn.mock.calls.map((c) => c.join(" "));
    vi.restoreAllMocks();
    expect(res.status).toBe(200);
    expect(item().original_path).not.toBe(first);
    expect(lines).toEqual(["[bulk-images] could not remove item a's previous crop (404)"]);
    expect(lines.join("\n")).not.toContain("cropped-");
  });

  it("keeps both files and refuses the crop when the photo changed while it was made", async () => {
    await crop({ box: [0.4, 0.4, 0.6, 0.6], on: "source" });
    item().status = "cleaned";
    const current = String(item().original_path);
    // Another crop is saved between this request's read and its write.
    const loaded = { ...item() };
    const real = state.fake!.db.from.bind(state.fake!.db);
    let reads = 0;
    vi.spyOn(state.fake!.db, "from").mockImplementation(((table: string) => {
      const q = real(table) as unknown as { maybeSingle: () => Promise<{ data: unknown }> };
      if (table === "bulk_image_items" && reads++ === 0) {
        // The first read sees the photo as it was; then the row moves on.
        const maybeSingle = q.maybeSingle.bind(q);
        q.maybeSingle = async () => { const r = await maybeSingle(); item().original_path = "B1/a/cropped-999.jpg"; return { ...r, data: loaded }; };
      }
      return q;
    }) as never);
    const res = await crop({ box: [0, 0, 1, 1], on: "source" });
    vi.restoreAllMocks();
    expect(res.status).toBe(409);
    expect(item().original_path).toBe("B1/a/cropped-999.jpg");
    expect(await exists(current)).toBe(true);
  });

  it("refuses an unchanged box without spending a clean-up", async () => {
    await crop({ box: [0.25, 0.5, 0.75, 1], on: "source" });
    item().status = "cleaned";
    const before = item().original_path;
    const res = await crop({ box: [0.25, 0.5, 0.75, 1], on: "source" });
    expect(res.status).toBe(409);
    expect(item().original_path).toBe(before);
  });

  it("refuses an older app's box that comes out too small on the first upload, before any crop", async () => {
    await crop({ box: [0.4, 0.4, 0.6, 0.6], on: "source" });
    item().status = "cleaned";
    const before = item().original_path;
    // 20% of a 20% crop: 4% of the first upload, under the 10% limit.
    const res = await crop({ box: [0, 0, 0.2, 0.2] });
    expect(res.status).toBe(400);
    expect(item().original_path).toBe(before);
    expect(adminBox()).toEqual([0.4, 0.4, 0.6, 0.6]);
  });

  it("maps an older app's box (drawn on the current crop) onto the first upload", async () => {
    await crop({ box: [0.5, 0, 1, 1], on: "source" });
    item().status = "cleaned";
    const res = await crop({ box: [0, 0, 0.5, 0.5] });
    expect(res.status).toBe(200);
    [0.5, 0, 0.75, 0.5].forEach((v, i) => expect(adminBox()[i]).toBeCloseTo(v));
  });
  it("offers to match an undecided photo again from the new crop, keeping its review state", async () => {
    Object.assign(item(), { status: "suggested", matched_pinhunt_id: null, cleaned_path: null, cleaned_sha256: null, pixian_calls: 0 });
    const res = await crop({ box: [0.2, 0.2, 0.8, 0.8], on: "source" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "suggested", canRematch: true });
    expect(item().status).toBe("suggested");
    expect(adminBox()).toEqual([0.2, 0.2, 0.8, 0.8]);
  });
});
