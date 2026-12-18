import request from "supertest";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { createFakeDb as CreateFakeDb } from "../services/bulkImages/fakeDb.test-helper";

// GET/POST /items/:id/addback (Admin → eBay Seller Photos → Add back).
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
const api = (path: string) => `/api/admin/bulk-images/items/${path}`;
const post = (path: string, body: object) => request(app).post(api(path)).set("Authorization", "Bearer t").send(body);
const get = (path: string) => request(app).get(api(path)).set("Authorization", "Bearer t");
const item = () => state.fake!.tables.bulk_image_items[0] as Record<string, unknown>;
const file = (p: unknown) => state.fake!.files.get(`${BUCKET}/${String(p)}`);
const pixel = async (img: Buffer, x: number, y: number) => {
  const { data, info } = await sharp(img).raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
};

// A pin on a black card with a black hat (lost by Pixian); the clean-up has the disc only.
async function photoWithPin(): Promise<Buffer> {
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500">
    <rect width="600" height="500" fill="#000"/><circle cx="300" cy="300" r="120" fill="#f0e040"/>
    <rect x="230" y="230" width="140" height="120" rx="30" fill="#3070c0"/>
    <circle cx="270" cy="280" r="14" fill="#fff"/><circle cx="330" cy="280" r="14" fill="#fff"/>
    <path d="M200 260 L240 120 L300 200 L360 120 L400 260 Z" fill="#111" stroke="#c9a040" stroke-width="4"/></svg>`)).jpeg({ quality: 95 }).toBuffer();
}
async function pixianLike(photo: Buffer): Promise<Buffer> {
  const m = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500">
    <rect width="600" height="500" fill="#000"/><circle cx="300" cy="300" r="120" fill="#fff"/></svg>`)).greyscale().raw().toBuffer();
  const { data } = await sharp(photo).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(600 * 500 * 3);
  for (let i = 0; i < 600 * 500; i++) for (let c = 0; c < 3; c++) out[i * 3 + c] = m[i] > 128 ? data[i * 3 + c] : 255;
  const cut = await sharp(out, { raw: { width: 600, height: 500, channels: 3 } })
    .extract({ left: 180, top: 180, width: 240, height: 240 }).resize(912, 912).png().toBuffer();
  return sharp(cut).extend({ left: 144, right: 144, top: 144, bottom: 144, background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
}

function seed(over: Record<string, unknown> = {}) {
  state.fake = createFakeDb({
    profiles: [{ id: "creator-1", is_app_creator: true }],
    bulk_image_items: [{
      id: "a", batch_id: "B1", status: "published", failed_stage: null, matched_pinhunt_id: "PHUK-A",
      original_path: "B1/a/cropped-5.jpg", cleaned_path: "B1/a/cleaned-1.jpg", cleaned_sha256: "abc",
      pixian_calls: 1, published_image_url: PIN_URL, published_at: "2026-12-07T10:00:00Z", candidates: [],
      description: { hint: { title: "Stitch" } }, ...over,
    }],
    pins: [{ id: "pa", pinhunt_id: "PHUK-A", image_url: PIN_URL, needs_front_image: false }],
  });
}

// The hat at (248, 152) on the photo is at about 3.8 × (p − 180) + 144 on the clean-up.
const HAT = [(3.8 * (248 - 180) + 144) / 1200, (3.8 * (152 - 180) + 144) / 1200] as [number, number];

describe("add back on Pixian's clean-up", () => {
  let photo: Buffer;
  beforeEach(async () => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    delete process.env.PIXIAN_API_ID;
    delete process.env.PIXIAN_API_SECRET;
    seed();
    photo = await photoWithPin();
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/cropped-5.jpg", photo);
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/cleaned-1.jpg", await pixianLike(photo));
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("GET lines the photo up and gives the editor the clean-up and the photo behind it", async () => {
    const res = await get("a/addback");
    expect(res.status).toBe(200);
    expect(res.body.score).toBeGreaterThan(0.8);
    expect(res.body.cleanedUrl).toBeTruthy();
    expect(res.body.behindUrl).toBeTruthy();
    const behind = file("B1/a/addback-behind.jpg")!;
    expect((await pixel(behind, Math.round(HAT[0] * 1200), Math.round(HAT[1] * 1200))).every((c) => c < 60)).toBe(true);
  }, 30_000);

  it("POST brings the hat back as a new cleaned file; the pin keeps its photo; Undo all erasing goes back", async () => {
    const res = await post("a/addback", { strokes: [{ r: 0.012, points: [HAT] }] });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "cleaned", erased: true });
    expect(String(item().cleaned_path)).toMatch(/^B1\/a\/addback-\d+\.jpg$/);
    expect(item()).toMatchObject({ status: "cleaned", pixian_calls: 1, published_image_url: PIN_URL,
      description: { hint: { title: "Stitch" }, eraseBase: "B1/a/cleaned-1.jpg" } });
    const out = file(item().cleaned_path)!;
    expect((await pixel(out, Math.round(HAT[0] * 1200), Math.round(HAT[1] * 1200))).every((c) => c < 60)).toBe(true);
    expect(state.fake!.tables.pins[0]).toMatchObject({ image_url: PIN_URL });
    // Adding back again replaces the last file and builds on it.
    const first = item().cleaned_path;
    await new Promise((r) => setTimeout(r, 2));
    expect((await post("a/addback", { strokes: [{ r: 0.01, points: [[0.5, 0.5]], cut: true }] })).status).toBe(200);
    expect(file(first)).toBeUndefined();
    const second = file(item().cleaned_path)!;
    expect((await pixel(second, Math.round(HAT[0] * 1200), Math.round(HAT[1] * 1200))).every((c) => c < 60)).toBe(true);
    expect((await pixel(second, 600, 600)).every((c) => c > 240)).toBe(true);
    expect((await post("a/erase", { restore: true })).status).toBe(200);
    expect(item().cleaned_path).toBe("B1/a/cleaned-1.jpg");
  }, 60_000);

  it("lines up a small pin in a big photo that was cut round the pin before Pixian", async () => {
    // A 2400×2000 photo on brown card; the pin (disc R=120 at 1500,1100) is a tenth of it, with a black hat.
    const R = 120, cx = 1500, cy = 1100;
    const pin = (bg: string, hat: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="2000">
      <rect width="2400" height="2000" fill="${bg}"/>${bg === "#fff" ? "" : Array.from({ length: 40 }, (_, i) =>
        `<rect x="${(i * 157) % 2400}" y="${(i * 263) % 2000}" width="300" height="6" fill="#7a5a3a"/>`).join("")}
      <circle cx="${cx}" cy="${cy}" r="${R}" fill="#f0c020"/><rect x="${cx - 60}" y="${cy - 50}" width="120" height="110" rx="25" fill="#e06020"/>
      <circle cx="${cx - 30}" cy="${cy - 10}" r="12" fill="#111"/><circle cx="${cx + 30}" cy="${cy - 10}" r="12" fill="#111"/>
      <rect x="${cx - 72}" y="${cy - 156}" width="144" height="72" fill="${hat}"/></svg>`;
    const full = await sharp(Buffer.from(pin("#8a6a48", "#111"))).jpeg({ quality: 92 }).toBuffer();
    const cleanFull = await sharp(Buffer.from(pin("#fff", "#fff"))).png().toBuffer();
    const pixian = await sharp(await sharp(cleanFull).extract({ left: cx - R, top: cy - R, width: 2 * R, height: 2 * R }).resize(912, 912).png().toBuffer())
      .extend({ left: 144, right: 144, top: 144, bottom: 144, background: "#ffffff" }).jpeg({ quality: 92 }).toBuffer();
    seed({ original_path: "B1/a/original.jpg", description: { box: [(cx - R) / 2400, (cy - 1.5 * R) / 2000, (cx + R) / 2400, (cy + R) / 2000] } });
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/original.jpg", full);
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/cleaned-1.jpg", pixian);
    const res = await get("a/addback");
    expect(res.status).toBe(200);
    expect(res.body.score).toBeGreaterThan(0.8);
    const behind = file("B1/a/addback-behind.jpg")!;
    // The hat (white on the clean-up) is black behind it; the face is where it is on the clean-up.
    expect((await pixel(behind, 600, 150)).every((c) => c < 60)).toBe(true);
    const eye = await pixel(behind, Math.round(600 - 30 * 3.8), Math.round(144 + (R - 10) * 3.8));
    expect(eye.every((c) => c < 80)).toBe(true);
  }, 60_000);

  it("lines up a photo stored with its camera turn (EXIF) not yet applied, as Pixian applies it", async () => {
    // Stored sideways with orientation 6 (turn 90° clockwise to view); Pixian cleaned the upright photo.
    const sideways = await sharp(photo).rotate(-90).withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();
    expect((await sharp(sideways).metadata()).orientation).toBe(6);
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/cropped-5.jpg", sideways);
    const res = await get("a/addback");
    expect(res.status).toBe(200);
    expect(res.body.score).toBeGreaterThan(0.8);
    const behind = file("B1/a/addback-behind.jpg")!;
    expect((await pixel(behind, Math.round(HAT[0] * 1200), Math.round(HAT[1] * 1200))).every((c) => c < 60)).toBe(true);
  }, 60_000);

  it("refuses a photo with no Pixian clean-up, one still cleaning, no strokes, and one that doesn't line up", async () => {
    expect((await post("a/addback", { strokes: [] })).status).toBe(400);
    seed({ cleaned_path: "B1/a/cropped-5.jpg" }); // Crop & watermark: the crop is the cleaned photo
    expect((await get("a/addback")).body.error).toMatch(/wasn't cleaned up by Pixian/);
    seed({ status: "cleaning" });
    expect((await get("a/addback")).body.error).toMatch(/still being cleaned/);
    seed();
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/cropped-5.jpg", photo);
    // A clean-up of some other picture: stripes that aren't in the photo.
    const other = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200">
      <rect width="1200" height="1200" fill="#fff"/>${Array.from({ length: 12 }, (_, i) =>
        `<rect x="${200 + i * 66}" y="200" width="30" height="800" fill="${i % 2 ? "#e02020" : "#20a040"}"/>`).join("")}</svg>`)).jpeg().toBuffer();
    await state.fake!.db.storage.from(BUCKET).upload("B1/a/cleaned-1.jpg", other);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await get("a/addback");
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/couldn't be lined up/);
    expect(res.body.error).toMatch(/\(Best match \d+ of 100\.\)$/);
    // The server log says what was tried and how close each came.
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(
      /^\[addback\] a: not lined up; photo 600x500 orientation 1, clean-up 1200x1200, box no, tried whole -?\d\.\d\d$/));
    warn.mockRestore();
  }, 60_000);
});
