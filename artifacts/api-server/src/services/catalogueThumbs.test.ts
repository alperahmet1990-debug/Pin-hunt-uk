import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeDb } from "./bulkImages/fakeDb.test-helper";
import { LONG_CACHE, catalogueObjectPath, makeThumb, removeThumbs, thumbPath, uploadThumbs } from "./catalogueThumbs";
import { backfillOne, backfillStatus, countCataloguePhotos, resetBackfillStatus, runBackfill, startBackfill } from "./catalogueThumbsBackfill";

const img = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: "#0a0" } }).jpeg().toBuffer();
const size = async (b: Buffer) => { const m = await sharp(b).metadata(); return [m.width, m.height]; };
const PUBLIC = "https://x.supabase.co/storage/v1/object/public/pin-catalogue/";

afterEach(() => { resetBackfillStatus(); vi.restoreAllMocks(); });

describe("catalogueObjectPath", () => {
  it("reads the bucket path of a pin-catalogue URL, without its ?v=", () => {
    expect(catalogueObjectPath(`${PUBLIC}uuid/bulk-1.jpg`)).toBe("uuid/bulk-1.jpg");
    expect(catalogueObjectPath(`${PUBLIC}pins/PHUK-1/front.jpg?v=123`)).toBe("pins/PHUK-1/front.jpg");
  });
  it("ignores other hosts and buckets, small copies, and nothing", () => {
    expect(catalogueObjectPath("https://i.ebayimg.com/images/g/x/s-l1600.jpg")).toBeNull();
    expect(catalogueObjectPath("https://x.supabase.co/storage/v1/object/public/pin-submissions/a.jpg")).toBeNull();
    expect(catalogueObjectPath(`${PUBLIC}thumbs/256/uuid/bulk-1.jpg`)).toBeNull();
    expect(catalogueObjectPath(null)).toBeNull();
  });
});

describe("makeThumb / uploadThumbs", () => {
  it("shrinks to fit the width, keeps the shape, and never enlarges", async () => {
    expect(await size(await makeThumb(await img(1280, 960), 256))).toEqual([256, 192]);
    expect(await size(await makeThumb(await img(1280, 960), 512))).toEqual([512, 384]);
    expect(await size(await makeThumb(await img(200, 200), 512))).toEqual([200, 200]);
  });

  it("stores 256 and 512 px copies next to the photo, with a year's cache", async () => {
    const fake = createFakeDb();
    const done = await uploadThumbs(fake.db.storage, "uuid/bulk-1.jpg", await img(1000, 1000));
    expect(done).toEqual([256, 512]);
    for (const w of [256, 512] as const) {
      expect(await size(fake.files.get(`pin-catalogue/${thumbPath("uuid/bulk-1.jpg", w)}`)!)).toEqual([w, w]);
      expect(fake.uploadOpts.get(`pin-catalogue/thumbs/${w}/uuid/bulk-1.jpg`)).toMatchObject({ cacheControl: LONG_CACHE, contentType: "image/jpeg" });
    }
  });

  it("is best effort: an unreadable image stores nothing and doesn't throw", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = createFakeDb();
    expect(await uploadThumbs(fake.db.storage, "uuid/x.jpg", Buffer.from("not an image"))).toEqual([]);
    expect(fake.files.size).toBe(0);
  });

  it("removes both copies", async () => {
    const fake = createFakeDb();
    await uploadThumbs(fake.db.storage, "uuid/bulk-1.jpg", await img(600, 600));
    await removeThumbs(fake.db.storage, "uuid/bulk-1.jpg");
    expect(fake.files.size).toBe(0);
  });
});

describe("backfill", () => {
  async function setup() {
    const fake = createFakeDb({
      pins: [
        { id: "p1", image_url: `${PUBLIC}p1/bulk-a.jpg` },
        { id: "p2", image_url: `${PUBLIC}pins/PHUK-2/front.jpg?v=9` },
        { id: "p3", image_url: "https://i.ebayimg.com/images/g/x/s-l1600.jpg" }, // not ours: left alone
        { id: "p4", image_url: null },
        { id: "p5", image_url: `${PUBLIC}p5/gone.jpg` }, // file missing
      ],
    });
    await fake.db.storage.from("pin-catalogue").upload("p1/bulk-a.jpg", await img(900, 900));
    await fake.db.storage.from("pin-catalogue").upload("pins/PHUK-2/front.jpg", await img(700, 700));
    return fake;
  }

  it("counts pins whose photo is in the bucket", async () => {
    expect(await countCataloguePhotos((await setup()).db)).toBe(3);
  });

  it("makes the missing copies, skips photos that have them, and never changes the photo or the pin", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = await setup();
    const before = fake.files.get("pin-catalogue/p1/bulk-a.jpg");
    const pinsBefore = JSON.stringify(fake.tables.pins);

    const first = await runBackfill(fake.db);
    expect(first).toMatchObject({ running: false, total: 3, checked: 3, made: 2, skipped: 0, failed: 1, error: null });
    expect(fake.files.has("pin-catalogue/thumbs/256/p1/bulk-a.jpg")).toBe(true);
    expect(fake.files.has("pin-catalogue/thumbs/512/pins/PHUK-2/front.jpg")).toBe(true);
    expect(fake.files.get("pin-catalogue/p1/bulk-a.jpg")).toBe(before);
    expect(JSON.stringify(fake.tables.pins)).toBe(pinsBefore);

    // A second run doesn't download what it already did: with the photos gone,
    // they still count as skipped, not failed.
    fake.files.delete("pin-catalogue/p1/bulk-a.jpg");
    fake.files.delete("pin-catalogue/pins/PHUK-2/front.jpg");
    const again = await runBackfill(fake.db);
    expect(again).toMatchObject({ checked: 3, made: 0, skipped: 2, failed: 1 });
  });

  it("backfillOne skips a photo with both copies without downloading it", async () => {
    const fake = await setup();
    expect(await backfillOne(fake.db, "p1/bulk-a.jpg")).toBe("made");
    fake.files.delete("pin-catalogue/p1/bulk-a.jpg");
    expect(await backfillOne(fake.db, "p1/bulk-a.jpg")).toBe("skipped");
  });

  it("runs one at a time", async () => {
    const fake = await setup();
    const a = startBackfill(fake.db);
    const b = startBackfill(fake.db);
    expect(a.started).toBe(true);
    expect(b.started).toBe(false);
    expect(b.status.running).toBe(true);
    await vi.waitFor(() => expect(backfillStatus().running).toBe(false));
    expect(backfillStatus().checked).toBe(3);
  });
});
