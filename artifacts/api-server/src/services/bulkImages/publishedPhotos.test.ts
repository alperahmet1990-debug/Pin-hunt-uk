import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { PinRepository } from "@workspace/pin-repository";
import { createFakeDb } from "./fakeDb.test-helper";
import { BUCKET } from "./pipeline";
import { publicPathFor, publishItem } from "./publish";
import { recordPublished } from "./publishQueue";
import { isOwnPublicUrl, listPublishedPhotos, photoProblems, takeDownPhoto, TakeDownError, countPublishedPhotos } from "./publishedPhotos";

const url = (pin: string, item: string, suffix = "") => `https://cdn.test/storage/v1/object/public/pin-catalogue/${pin}/bulk-${item}${suffix}.jpg`;

describe("isOwnPublicUrl", () => {
  it("knows the first publish, the -crop recrop and a re-cleaned -<hash> file, and nothing else", () => {
    expect(isOwnPublicUrl(url("p", "a"), "p", "a")).toBe(true);
    expect(isOwnPublicUrl(url("p", "a", "-crop"), "p", "a")).toBe(true);
    expect(isOwnPublicUrl(url("p", "a", "-0123abcd"), "p", "a")).toBe(true);
    expect(isOwnPublicUrl(url("p", "ab"), "p", "a")).toBe(false);
    expect(isOwnPublicUrl(url("q", "a"), "p", "a")).toBe(false);
    expect(isOwnPublicUrl("https://cdn.test/other.jpg", "p", "a")).toBe(false);
    expect(isOwnPublicUrl(null, "p", "a")).toBe(false);
  });
});

describe("photoProblems (same rules as published-photo-recrop-audit.sql)", () => {
  const base = { original_path: "B/a/original.jpg", width: 1200, height: 1200 };
  it("flags no box as uncropped, a box over 60% as wide, and a pin under 480 px as too small", () => {
    expect(photoProblems({ ...base, description: null })).toEqual(["uncropped"]);
    expect(photoProblems({ ...base, description: { box: [0, 0, 0.9, 0.9] } })).toEqual(["wide_box"]);
    expect(photoProblems({ ...base, description: { box: [0.3, 0.3, 0.6, 0.6] } })).toEqual(["too_small"]);
    expect(photoProblems({ ...base, description: { box: [0.1, 0.1, 0.7, 0.7] } })).toEqual([]);
    expect(photoProblems({ ...base, width: 400, height: 300, description: null })).toEqual(["uncropped", "too_small"]);
  });
  it("trusts an admin crop (its size isn't stored)", () => {
    expect(photoProblems({ ...base, original_path: "B/a/cropped-1733.jpg", description: null })).toEqual([]);
  });
});

function setup() {
  const fake = createFakeDb({
    bulk_image_batches: [{ id: "B1", supplier_name: "DisneyPinLocators23" }],
    bulk_image_items: [
      // Live, uncropped (card and stand in frame).
      { id: "a", batch_id: "B1", status: "published", matched_pinhunt_id: "PHUK-A", original_path: "B1/a/original.jpg", width: 1200, height: 1200, description: null, published_at: "2026-12-07T10:00:00Z", published_pin_image_id: "ia", replaced_image_url: null },
      // Live, fine, and replaced a contributor's photo when it went up.
      { id: "b", batch_id: "B1", status: "published", matched_pinhunt_id: "PHUK-B", original_path: "B1/b/original.jpg", width: 1200, height: 1200, description: { box: [0.1, 0.1, 0.7, 0.7] }, published_at: "2026-12-07T09:00:00Z", published_pin_image_id: "ib", replaced_image_url: "https://cdn.test/contributed-b.jpg" },
      // Published, but someone has replaced the pin's photo since: not listed, never touched.
      { id: "c", batch_id: "B1", status: "published", matched_pinhunt_id: "PHUK-C", original_path: "B1/c/original.jpg", width: 1200, height: 1200, description: null, published_at: "2026-12-07T08:00:00Z" },
      // Being cleaned again after an admin crop: the pin still shows the old one.
      { id: "d", batch_id: "B1", status: "cleaned", matched_pinhunt_id: "PHUK-D", original_path: "B1/d/cropped-1.jpg", cleaned_path: "B1/d/cleaned-2.jpg", width: 1200, height: 1200, description: null, published_at: "2026-12-06T08:00:00Z" },
      // Never published.
      { id: "e", batch_id: "B1", status: "cleaned", matched_pinhunt_id: "PHUK-E", original_path: "B1/e/original.jpg", description: null, published_at: null },
    ],
    pins: [
      { id: "pa", pinhunt_id: "PHUK-A", title: "Zootopia Spinner", image_url: url("pa", "a") },
      { id: "pb", pinhunt_id: "PHUK-B", title: "Jungle Book", image_url: url("pb", "b") },
      { id: "pc", pinhunt_id: "PHUK-C", title: "Other", image_url: "https://cdn.test/other.jpg" },
      { id: "pd", pinhunt_id: "PHUK-D", title: "Olie", image_url: url("pd", "d") },
      { id: "pe", pinhunt_id: "PHUK-E", title: "Never", image_url: null },
    ],
    pin_images: [
      { id: "ia", pin_id: "pa", source: "pinhunt_bulk_upload", source_record_id: "a", status: "approved", image_url: url("pa", "a") },
      { id: "ib", pin_id: "pb", source: "pinhunt_bulk_upload", source_record_id: "b", status: "approved", image_url: url("pb", "b") },
    ],
  });
  const pins = fake.tables.pins;
  const pinRepo = {
    updatePin: vi.fn(async () => ({})),
    setPinImageIfCurrent: vi.fn(async (pinhuntId: string, imageUrl: string | null, expected: string | null) => {
      const p = pins.find((r) => r.pinhunt_id === pinhuntId);
      if (!p || (p.image_url ?? null) !== expected) return false;
      p.image_url = imageUrl;
      p.needs_front_image = imageUrl === null;
      return true;
    }),
  } as unknown as PinRepository;
  return { fake, pinRepo };
}

describe("listPublishedPhotos", () => {
  it("lists photos their pin still shows, newest first, flagged only by default", async () => {
    const { fake } = setup();
    const flagged = await listPublishedPhotos(fake.db, { flaggedOnly: true });
    // "d" has no flags after its crop, but is still being fixed: it stays until the new photo is published.
    expect(flagged.photos.map((p) => p.item.id)).toEqual(["a", "d"]);
    expect(flagged.photos[0]).toMatchObject({ problems: ["uncropped"], state: "live", supplier: "DisneyPinLocators23", pin: { pinhuntId: "PHUK-A" } });
    expect(flagged.nextOffset).toBeNull();

    const all = await listPublishedPhotos(fake.db, { flaggedOnly: false });
    expect(all.photos.map((p) => [p.item.id, p.state])).toEqual([["a", "live"], ["b", "live"], ["d", "ready"]]);
  });

  it("pages by items read", async () => {
    const { fake } = setup();
    const first = await listPublishedPhotos(fake.db, { flaggedOnly: false, limit: 1 });
    expect(first.photos.map((p) => p.item.id)).toEqual(["a"]);
    const second = await listPublishedPhotos(fake.db, { flaggedOnly: false, limit: 1, offset: first.nextOffset! });
    expect(second.photos.map((p) => p.item.id)).toEqual(["b"]);
  });
});

describe("countPublishedPhotos", () => {
  it("counts every matcher photo that went live and isn't taken down, without reading rows", async () => {
    const { fake } = setup();
    // a, b, c (published) and d (being cleaned again); e never went live.
    expect(await countPublishedPhotos(fake.db)).toBe(4);
  });
});

describe("takeDownPhoto", () => {
  it("clears the pin (asking for a first photo again), rejects the photo record and skips the item", async () => {
    const { fake, pinRepo } = setup();
    expect(await takeDownPhoto(fake.db, pinRepo, "a", "backing card and stand")).toEqual({ restoredImageUrl: null });
    expect(fake.tables.pins[0]).toMatchObject({ image_url: null, needs_front_image: true });
    expect(fake.tables.pin_images[0].status).toBe("rejected");
    expect(fake.tables.pin_images[1].status).toBe("approved");
    expect(fake.tables.bulk_image_items[0]).toMatchObject({ status: "skipped" });
    expect(String(fake.tables.bulk_image_items[0].review_notes)).toMatch(/^Taken down \d{4}-\d\d-\d\d: backing card and stand$/);
  });

  it("puts back the photo the pin had before", async () => {
    const { fake, pinRepo } = setup();
    expect(await takeDownPhoto(fake.db, pinRepo, "b", "soft")).toEqual({ restoredImageUrl: "https://cdn.test/contributed-b.jpg" });
    expect(fake.tables.pins[1]).toMatchObject({ image_url: "https://cdn.test/contributed-b.jpg", needs_front_image: false });
  });

  it("can take down a photo that is waiting to be re-published", async () => {
    const { fake, pinRepo } = setup();
    await takeDownPhoto(fake.db, pinRepo, "d", "clipped");
    expect(fake.tables.pins[3].image_url).toBeNull();
  });

  it("refuses when the pin shows another photo, the item isn't published, or it doesn't exist", async () => {
    const { fake, pinRepo } = setup();
    await expect(takeDownPhoto(fake.db, pinRepo, "c", "x")).rejects.toMatchObject({ status: 409 });
    await expect(takeDownPhoto(fake.db, pinRepo, "e", "x")).rejects.toMatchObject({ status: 409 });
    await expect(takeDownPhoto(fake.db, pinRepo, "zz", "x")).rejects.toBeInstanceOf(TakeDownError);
    expect(fake.tables.pins[2].image_url).toBe("https://cdn.test/other.jpg");
    expect(fake.tables.bulk_image_items[2].status).toBe("published");
  });

  it("refuses without a compare-and-set, and changes nothing", async () => {
    const { fake } = setup();
    const pinRepo = { updatePin: vi.fn(async () => ({})) } as unknown as PinRepository;
    await expect(takeDownPhoto(fake.db, pinRepo, "a", "x")).rejects.toThrow(/only if it is still the same one/);
    expect(pinRepo.updatePin).not.toHaveBeenCalled();
    expect(fake.tables.bulk_image_items[0].status).toBe("published");
    expect(fake.tables.pins[0].image_url).toBe(url("pa", "a"));
  });

  it("puts a failed item back with its stage and error when the swap loses the race", async () => {
    const { fake, pinRepo } = setup();
    Object.assign(fake.tables.bulk_image_items[3], { status: "failed", failed_stage: "clean", error: "Pixian timed out" });
    vi.mocked(pinRepo.setPinImageIfCurrent!).mockResolvedValueOnce(false);
    await expect(takeDownPhoto(fake.db, pinRepo, "d", "x")).rejects.toMatchObject({ status: 409 });
    expect(fake.tables.bulk_image_items[3]).toMatchObject({ status: "failed", failed_stage: "clean", error: "Pixian timed out" });
  });

  it("changes nothing if the pin's photo changes between the check and the swap", async () => {
    const { fake, pinRepo } = setup();
    vi.mocked(pinRepo.setPinImageIfCurrent!).mockResolvedValueOnce(false);
    await expect(takeDownPhoto(fake.db, pinRepo, "a", "x")).rejects.toMatchObject({ status: 409 });
    expect(fake.tables.bulk_image_items[0].status).toBe("published");
    expect(fake.tables.pin_images[0].status).toBe("approved");
  });
});

describe("publishing a re-cleaned photo", () => {
  const permitted = { permission_public_display: true, permission_recorded_at: "2026-11-12T00:00:00Z" };
  const photo = () => sharp({ create: { width: 40, height: 40, channels: 3, background: "#0f0" } }).jpeg().toBuffer();

  it("uses a new public file, moves the photo record to it, and keeps what the pin had before", async () => {
    const first = url("p1", "it");
    const fake = createFakeDb({
      pins: [{ id: "p1", pinhunt_id: "PHUK-1", image_url: first }],
      pin_images: [{ id: "row-1", pin_id: "p1", source: "pinhunt_bulk_upload", source_record_id: "it", status: "approved", image_url: first, content_hash: "old" }],
      bulk_image_items: [{ id: "it", status: "cleaned", replaced_image_url: "https://cdn.test/contributed.jpg", published_image_url: first }],
    });
    const item = {
      id: "it", batch_id: "B", status: "cleaned", matched_pinhunt_id: "PHUK-1",
      cleaned_path: "B/it/cleaned-2.jpg", cleaned_sha256: "0123456789abcdef", published_image_url: first,
    };
    await fake.db.storage.from(BUCKET).upload(item.cleaned_path, await photo());
    const pinRepo = { updatePin: vi.fn(async () => ({})) } as unknown as PinRepository;

    // The pin shows this item's own first photo: no "replace?" question.
    const out = await publishItem(item, permitted, "admin", {}, { db: fake.db, pinRepo });
    expect(out.publicUrl).toContain("pin-catalogue/p1/bulk-it-0123456789ab.jpg");
    expect(out.replacedImageUrl).toBeNull();
    expect(pinRepo.updatePin).toHaveBeenCalledWith("PHUK-1", { imageUrl: out.publicUrl, needsFrontImage: false });
    expect(fake.tables.pin_images).toHaveLength(1);
    expect(fake.tables.pin_images[0]).toMatchObject({ image_url: out.publicUrl, content_hash: "0123456789abcdef", status: "approved" });

    await recordPublished(fake.db, "it", out, "admin");
    expect(fake.tables.bulk_image_items[0]).toMatchObject({
      status: "published", published_image_url: out.publicUrl, replaced_image_url: "https://cdn.test/contributed.jpg",
    });
  });

  it("keeps the first publish at bulk-<item>.jpg", () => {
    expect(publicPathFor("p", { id: "x", cleaned_sha256: "abc", published_image_url: null })).toBe("p/bulk-x.jpg");
  });

  it("names a re-clean with no stored hash after its cleaned file, so a retry reuses the path", () => {
    const item = { id: "x", cleaned_sha256: null, published_image_url: url("p", "x"), cleaned_path: "B/x/cleaned-2.jpg" };
    const path = publicPathFor("p", item);
    expect(path).toMatch(/^p\/bulk-x-[0-9a-f]{12}\.jpg$/);
    expect(publicPathFor("p", { ...item })).toBe(path);
    expect(publicPathFor("p", { ...item, cleaned_path: "B/x/cleaned-3.jpg" })).not.toBe(path);
  });
});
