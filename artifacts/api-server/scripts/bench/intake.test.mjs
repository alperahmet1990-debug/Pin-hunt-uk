import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanPhoto, intake, parseArgs } from "./intake.mjs";

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-intake-test-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** A small test JPEG with EXIF including GPS. `seed` changes the picture. */
async function photo(seed, { gps = true } = {}) {
  const w = 64;
  const raw = Buffer.alloc(w * w * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = ((i * (seed + 3)) ^ (seed * 97)) & 0xff;
  let img = sharp(raw, { raw: { width: w, height: w, channels: 3 } }).jpeg();
  if (gps) img = img.withExif({ IFD0: { Make: "TestPhone" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "51/1 30/1 0/1" } });
  return img.toBuffer();
}

describe("cleanPhoto", () => {
  it("removes all metadata, GPS included", async () => {
    const buf = await photo(1);
    expect((await sharp(buf).metadata()).exif).toBeTruthy();
    const { clean, hadMetadata } = await cleanPhoto(buf);
    expect(hadMetadata).toBe(true);
    const meta = await sharp(clean).metadata();
    expect(meta.exif).toBeUndefined();
    expect(clean.includes(Buffer.from("GPS"))).toBe(false);
    expect(clean.includes(Buffer.from("TestPhone"))).toBe(false);
  });
});

describe("parseArgs", () => {
  it("reads the folder and options, and refuses mistakes", () => {
    expect(parseArgs(["in", "--catalogue", "production"])).toMatchObject({ folder: "in", catalogue: "production", leakDistance: 6 });
    expect(() => parseArgs([])).toThrow(/photo folder/);
    expect(() => parseArgs(["in", "--catalogue"])).toThrow(/needs a value/);
    expect(() => parseArgs(["in", "--bogus"])).toThrow(/unknown option/);
    expect(() => parseArgs(["in", "--catalogue", "staging", "--catalogue-export", "x.csv"])).toThrow(/not both/);
  });
});

describe("intake", () => {
  it("validates names and labels, de-duplicates, strips metadata, flags leakage, writes manifest + contact sheet", async () => {
    const a = await photo(1);
    fs.writeFileSync(path.join(dir, "PHUK-00000001.jpg"), a);
    fs.writeFileSync(path.join(dir, "PHUK-00000001_copy.jpg"), a); // same bytes
    fs.writeFileSync(path.join(dir, "PHUK-00000002_2.jpg"), await photo(2));
    fs.writeFileSync(path.join(dir, "UNKNOWN_fake.jpg"), await photo(3));
    fs.writeFileSync(path.join(dir, "IMG_0001.jpg"), await photo(4));
    fs.writeFileSync(path.join(dir, "IMG_0002.jpg"), await photo(5));
    fs.writeFileSync(path.join(dir, "PHUK-00000009.jpg"), await photo(6));
    fs.writeFileSync(path.join(dir, "notes.txt"), "hi");
    fs.writeFileSync(path.join(dir, "labels.csv"), "filename,pinhunt_id,segments,conditions,notes\nIMG_0001.jpg,PHUK-00000003,rare,in_hand,from Dream499\nmissing.jpg,PHUK-1,,,\n");
    // Local catalogue: pin 2's picture is the same image as the bench photo (leak).
    const cat = path.join(dir, "..", `${path.basename(dir)}-cat`);
    fs.mkdirSync(cat);
    fs.writeFileSync(path.join(cat, "PHUK-00000002.jpg"), await photo(2, { gps: false }));
    const exportFile = path.join(cat, "export.csv");
    fs.writeFileSync(exportFile, [
      "pinhunt_id,title,collection,brand,origin,edition_type,image_url,collection_size",
      "PHUK-00000001,Stitch Surf,Set A,Disney,Disneyland Paris,Limited Edition,https://example.invalid/1.jpg,2",
      "PHUK-00000002,Mickey,Set B,Loungefly,,Open Edition,https://example.invalid/2.jpg,9",
      "PHUK-00000003,Figment,Set C,Disney,Walt Disney World,,,1",
    ].join("\n"));
    const logs = [];
    const m = await intake({ folder: dir, out: path.join(dir, "_intake"), catalogueExport: exportFile, catalogueImages: cat, leakDistance: 6 }, { log: (s) => logs.push(s) });
    fs.rmSync(cat, { recursive: true, force: true });

    const byId = Object.fromEntries(m.cases.map((c) => [c.id, c]));
    expect(Object.keys(byId).sort()).toEqual(["IMG_0001", "PHUK-00000001", "PHUK-00000002_2", "PHUK-00000009", "UNKNOWN_fake"]);
    expect(m.duplicates).toEqual([{ file: "PHUK-00000001_copy.jpg", sameAs: "PHUK-00000001.jpg" }]);
    expect(m.problems.map((p) => p.file).sort()).toEqual(["IMG_0002.jpg", "labels.csv"]);

    expect(byId["PHUK-00000001"]).toMatchObject({ truthId: "PHUK-00000001", segments: ["limited_edition", "paris"], exclude: false, metadataRemoved: true });
    expect(byId["PHUK-00000002_2"]).toMatchObject({ segments: ["common", "loungefly", "similar_variants"], exclude: true, leakage: { checked: true, flagged: true } });
    expect(byId.IMG_0001).toMatchObject({ truthId: "PHUK-00000003", labelSource: "labels.csv", segments: ["rare", "international", "missing_image"], conditions: ["in_hand"], notes: "from Dream499" });
    expect(byId["PHUK-00000009"]).toMatchObject({ exclude: true, excludeReasons: ["id not found in the catalogue"], catalogue: { exists: false } });
    expect(byId.UNKNOWN_fake).toMatchObject({ truthId: null, unknown: true, segments: [], exclude: false });
    expect(m.counts).toMatchObject({ cases: 5, known: 4, unknown: 1, excluded: 2, duplicates: 1, pins: 4 });
    expect(m.catalogue).toMatchObject({ source: "export", rows: 3 });

    for (const c of m.cases) {
      const out = fs.readFileSync(path.join(dir, "_intake", c.file));
      expect((await sharp(out).metadata()).exif).toBeUndefined();
    }
    expect(fs.readFileSync(path.join(dir, "PHUK-00000001.jpg")).equals(a)).toBe(true); // originals untouched
    const html = fs.readFileSync(path.join(dir, "_intake", "contact-sheet.html"), "utf8");
    expect(html).toContain("photos/PHUK-00000001.jpg");
    expect(html).toContain("catalogue/PHUK-00000002.jpg");
    expect(JSON.parse(fs.readFileSync(path.join(dir, "_intake", "manifest.json"), "utf8")).cases).toHaveLength(5);
    expect(logs.join("\n")).toMatch(/5 photos of 4 pins/);
  });

  it("with no catalogue, checks names only and doesn't exclude anything for it", async () => {
    fs.writeFileSync(path.join(dir, "PHUK-00000005.jpg"), await photo(7));
    const m = await intake({ folder: dir, leakDistance: 6 }, { log: () => {} });
    expect(m.catalogue).toEqual({ source: "none" });
    expect(m.cases[0]).toMatchObject({ catalogue: null, exclude: false, segments: ["common"], leakage: { checked: false } });
    expect(fs.existsSync(path.join(dir, "_intake", "contact-sheet.html"))).toBe(true);
  });
  it("--catalogue with a refused guard stops intake before any network call or photo is written", async () => {
    fs.writeFileSync(path.join(dir, "PHUK-00000005.jpg"), await photo(7));
    const exit = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit called"); });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      // No PINHUNT_ENV or project refs: the target guard refuses.
      await expect(intake({ folder: dir, catalogue: "production", leakDistance: 6 }, { env: {}, log: () => {} })).rejects.toThrow();
      expect(exit).toHaveBeenCalledWith(1);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(fs.readdirSync(path.join(dir, "_intake", "photos"))).toEqual([]);
      expect(fs.existsSync(path.join(dir, "_intake", "manifest.json"))).toBe(false);
    } finally { exit.mockRestore(); err.mockRestore(); fetchSpy.mockRestore(); }
  });
  it("--catalogue refusal stops intake even when exit returns (no-op exit)", async () => {
    fs.writeFileSync(path.join(dir, "PHUK-00000005.jpg"), await photo(7));
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      await expect(intake({ folder: dir, catalogue: "production", leakDistance: 6 }, { env: {}, log: () => {} })).rejects.toThrow();
      expect(exit).toHaveBeenCalledWith(1);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(fs.readdirSync(path.join(dir, "_intake", "photos"))).toEqual([]);
      expect(fs.existsSync(path.join(dir, "_intake", "manifest.json"))).toBe(false);
    } finally { exit.mockRestore(); err.mockRestore(); fetchSpy.mockRestore(); }
  });

  it("--catalogue with the guard passing but the database marker mismatched: no pins lookup, no photos, no manifest", async () => {
    fs.writeFileSync(path.join(dir, "PHUK-00000005.jpg"), await photo(7));
    const ref = "bbbbbbbbbbbbbbbbbbbb";
    const env = { PINHUNT_ENV: "production", STAGING_PROJECT_REF: "aaaaaaaaaaaaaaaaaaaa", PRODUCTION_PROJECT_REF: ref, SUPABASE_URL: `https://${ref}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: "test-key" };
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    // The database says it is staging.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => ({
      ok: true, status: 200, headers: { get: () => null }, json: async () => "staging", text: async () => '"staging"',
    }));
    try {
      await expect(intake({ folder: dir, catalogue: "production", leakDistance: 6 }, { env, log: () => {} })).rejects.toThrow(/says it is "staging"/);
      expect(exit).toHaveBeenCalledWith(1);
      const urls = fetchSpy.mock.calls.map(([u]) => String(u));
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((u) => u.includes("/rpc/pinhunt_environment"))).toBe(true);
      expect(fs.readdirSync(path.join(dir, "_intake", "photos"))).toEqual([]);
      expect(fs.existsSync(path.join(dir, "_intake", "manifest.json"))).toBe(false);
    } finally { exit.mockRestore(); err.mockRestore(); log.mockRestore(); fetchSpy.mockRestore(); }
  });
});
