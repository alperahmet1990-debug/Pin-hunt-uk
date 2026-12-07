import { describe, expect, it, vi } from "vitest";
import type { PinRepository } from "@workspace/pin-repository";
import { createFakeDb } from "./fakeDb.test-helper";
import { publicPathOf, statusAfterUnpublish, unpublishItem } from "./unpublish";

const OURS = "https://cdn.test/storage/v1/object/public/pin-catalogue/uuid-1/bulk-item-1.jpg";
const OLD = "https://cdn.test/old-photo.jpg";

function setup(opts: { pinImage: string | null; replaced?: string | null; others?: Record<string, unknown>[] }) {
  const item = {
    id: "item-1", batch_id: "B", status: "published", matched_pinhunt_id: "PHUK-00000001",
    candidates: [{ pinhuntId: "PHUK-00000001" }], published_image_url: OURS,
    replaced_image_url: opts.replaced ?? null, published_pin_image_id: "img-1", review_notes: null,
  };
  const fake = createFakeDb({
    pins: [{ id: "uuid-1", pinhunt_id: "PHUK-00000001", image_url: opts.pinImage }],
    pin_images: [
      { id: "img-1", source: "pinhunt_bulk_upload", source_record_id: "item-1", pin_id: "uuid-1" },
      { id: "img-other", source: "pinhunt_bulk_upload", source_record_id: "item-9", pin_id: "uuid-9" },
    ],
    bulk_image_items: [item, ...(opts.others ?? [])],
  });
  fake.files.set("pin-catalogue/uuid-1/bulk-item-1.jpg", Buffer.from("x"));
  // Compare-and-set like the Supabase repository's.
  const pinRepo = {
    setPinImageIfCurrent: vi.fn(async (_id: string, url: string | null, expected: string | null) => {
      const pin = fake.tables.pins[0];
      if ((pin.image_url ?? null) !== expected) return false;
      pin.image_url = url;
      return true;
    }),
    updatePin: vi.fn(),
  } as unknown as PinRepository;
  const deps = { db: fake.db, pinRepo, now: () => new Date("2026-12-07T10:00:00Z") };
  return { item, fake, pinRepo, deps };
}

describe("unpublishItem", () => {
  it("puts the replaced photo back, removes the provenance row and public copy, and returns the photo to Publish", async () => {
    const { item, fake, deps } = setup({ pinImage: OURS, replaced: OLD });
    const out = await unpublishItem(item, "publish", deps);
    expect(out).toEqual({ status: "cleaned", pinPhoto: "restored", restoredImageUrl: OLD });
    expect(fake.tables.pins[0].image_url).toBe(OLD);
    expect(fake.tables.pin_images.map((r) => r.id)).toEqual(["img-other"]);
    expect(fake.files.has("pin-catalogue/uuid-1/bulk-item-1.jpg")).toBe(false);
    expect(fake.tables.bulk_image_items[0]).toMatchObject({
      status: "cleaned", published_image_url: null, replaced_image_url: null, published_pin_image_id: null, published_at: null,
    });
    expect(fake.tables.bulk_image_items[0].review_notes).toBe("Unpublished from PHUK-00000001 on 2026-12-07 (previous photo put back).");
  });

  it("leaves the pin without a photo when it had none before", async () => {
    const { item, fake, deps } = setup({ pinImage: OURS });
    const out = await unpublishItem(item, "review", deps);
    expect(out.pinPhoto).toBe("cleared");
    expect(fake.tables.pins[0].image_url).toBeNull();
    // Back to Review with its candidates: the match can be changed.
    expect(fake.tables.bulk_image_items[0].status).toBe("suggested");
  });

  it("leaves the pin alone when its photo has been changed since", async () => {
    const { item, fake, pinRepo, deps } = setup({ pinImage: "https://cdn.test/hand-picked.jpg", replaced: OLD });
    const out = await unpublishItem(item, "skip", deps);
    expect(out.pinPhoto).toBe("unchanged");
    expect(pinRepo.setPinImageIfCurrent).not.toHaveBeenCalled();
    expect(fake.tables.pins[0].image_url).toBe("https://cdn.test/hand-picked.jpg");
    expect(fake.tables.bulk_image_items[0].status).toBe("skipped");
    expect(fake.files.has("pin-catalogue/uuid-1/bulk-item-1.jpg")).toBe(false);
  });

  it("doesn't put back a replaced matcher photo that has been unpublished since", async () => {
    const other = "https://cdn.test/storage/v1/object/public/pin-catalogue/uuid-1/bulk-item-0.jpg";
    const { item, fake, deps } = setup({
      pinImage: OURS, replaced: other,
      others: [{ id: "item-0", status: "cleaned", published_image_url: null }],
    });
    const out = await unpublishItem(item, "publish", deps);
    expect(out.pinPhoto).toBe("cleared");
    expect(fake.tables.pins[0].image_url).toBeNull();
  });

  it("does put back a replaced matcher photo that is still published", async () => {
    const other = "https://cdn.test/storage/v1/object/public/pin-catalogue/uuid-1/bulk-item-0.jpg";
    const { item, fake, deps } = setup({
      pinImage: OURS, replaced: other,
      others: [{ id: "item-0", status: "published", published_image_url: other }],
    });
    expect((await unpublishItem(item, "publish", deps)).pinPhoto).toBe("restored");
    expect(fake.tables.pins[0].image_url).toBe(other);
  });

  it("refuses a photo that isn't published, changing nothing", async () => {
    const { item, fake, deps } = setup({ pinImage: OURS });
    await expect(unpublishItem({ ...item, status: "cleaned" }, "publish", deps)).rejects.toMatchObject({ code: "not_published" });
    expect(fake.tables.pins[0].image_url).toBe(OURS);
    expect(fake.tables.pin_images).toHaveLength(2);
  });

  it("is safe to run again after a partial failure", async () => {
    const { item, fake, deps } = setup({ pinImage: OURS, replaced: OLD });
    // First run got as far as the pin and the row, then the item update was lost.
    fake.tables.pins[0].image_url = OLD;
    fake.tables.pin_images = fake.tables.pin_images.filter((r) => r.id !== "img-1");
    const out = await unpublishItem(item, "publish", deps);
    expect(out.pinPhoto).toBe("unchanged");
    expect(fake.tables.pins[0].image_url).toBe(OLD);
    expect(fake.tables.bulk_image_items[0].status).toBe("cleaned");
  });

  it("keeps earlier review notes", async () => {
    const { item, fake, deps } = setup({ pinImage: OURS });
    await unpublishItem({ ...item, review_notes: "Seller said LE 300." }, "publish", deps);
    expect(fake.tables.bulk_image_items[0].review_notes).toBe(
      "Seller said LE 300.\nUnpublished from PHUK-00000001 on 2026-12-07 (pin left without a photo).",
    );
  });
});

describe("helpers", () => {
  it("publicPathOf", () => {
    expect(publicPathOf(OURS)).toBe("uuid-1/bulk-item-1.jpg");
    expect(publicPathOf(`${OURS}?v=2`)).toBe("uuid-1/bulk-item-1.jpg");
    expect(publicPathOf("https://example.com/x.jpg")).toBeNull();
    expect(publicPathOf(null)).toBeNull();
  });
  it("statusAfterUnpublish", () => {
    expect(statusAfterUnpublish({ candidates: [] }, "review")).toBe("unmatched");
    expect(statusAfterUnpublish({ candidates: [1] }, "review")).toBe("suggested");
    expect(statusAfterUnpublish({}, "publish")).toBe("cleaned");
    expect(statusAfterUnpublish({}, "skip")).toBe("skipped");
  });
});
