import { describe, expect, it, vi } from "vitest";
import type { PinRepository } from "@workspace/pin-repository";
import { createFakeDb } from "./fakeDb.test-helper";
import {
  confirmPhoto, confirmPhotos, confirmPin, loadPhotoQueue, loadPinQueue, MAX_KEEP_MANY, pagePhotos, pagePins, parseItemIds, photoCounts, pinCounts,
  removePhoto, removePin, ReviewError, ReviewTableMissingError, SELLER_SAMPLES, sellerSummaries, undoDecision, type PhotoQueue, type ReviewPhoto, type WaitingPhoto,
} from "./additionsReview";

const url = (pin: string, item: string) => `https://cdn.test/storage/v1/object/public/pin-catalogue/${pin}/bulk-${item}.jpg`;
const ADMIN = "admin-1";

function setup(opts: { missingTables?: string[] } = {}) {
  const fake = createFakeDb({
    bulk_image_batches: [
      { id: "B1", supplier_name: "DisneyPinLocators23" },
      { id: "B2", supplier_name: "QualityPins4U" },
      { id: "OWN", supplier_name: "Alicia" },
      { id: "UP", supplier_name: "SampleSellerFiles" },
    ],
    bulk_image_items: [
      // Seller photos, live on their pins.
      { id: "a", batch_id: "B1", status: "published", matched_pinhunt_id: "PHUK-A", original_path: "B1/a/original.jpg", published_at: "2026-12-07T10:00:00Z", published_pin_image_id: "ia", replaced_image_url: null },
      { id: "b", batch_id: "B2", status: "published", matched_pinhunt_id: "PHUK-B", original_path: "B2/b/original.jpg", published_at: "2026-12-08T10:00:00Z", published_pin_image_id: "ib", replaced_image_url: "https://cdn.test/earlier-b.jpg" },
      // Seller photo published, but the pin shows something else now: nothing to review.
      { id: "c", batch_id: "B1", status: "published", matched_pinhunt_id: "PHUK-C", original_path: "B1/c/original.jpg", published_at: "2026-12-06T10:00:00Z" },
      // Seller photos confirmed but never published: waiting to go live.
      { id: "w1", batch_id: "B1", status: "cleaned", matched_pinhunt_id: "PHUK-W", original_path: "B1/w1/original.jpg", cleaned_path: "B1/w1/cleaned.jpg", published_at: null, confirmed_at: "2026-12-09T09:00:00Z" },
      { id: "w2", batch_id: "B2", status: "confirmed", matched_pinhunt_id: "PHUK-W", original_path: "B2/w2/original.jpg", published_at: null, confirmed_at: "2026-12-09T08:00:00Z" },
      // Seller photo still being matched: not part of any queue.
      { id: "s", batch_id: "B1", status: "suggested", matched_pinhunt_id: null, original_path: "B1/s/original.jpg", published_at: null },
      // The maintainer's own board photo, published: not a seller photo, never listed.
      { id: "own", batch_id: "OWN", status: "published", matched_pinhunt_id: "PHUK-O", original_path: "OWN/own/original.jpg", published_at: "2026-12-08T11:00:00Z" },
      // A seller's own uploaded file (not an eBay listing), published: not reviewed here.
      { id: "up", batch_id: "UP", status: "published", matched_pinhunt_id: "PHUK-O", original_path: "UP/up/original.jpg", published_at: "2026-12-08T12:00:00Z" },
    ],
    seller_photos: [
      { id: "sp-a", item_id: "L-a", bulk_item_id: "a" },
      { id: "sp-b", item_id: "L-b", bulk_item_id: "b" },
      { id: "sp-c", item_id: "L-c", bulk_item_id: "c" },
      { id: "sp-w1", item_id: "L-w1", bulk_item_id: "w1" },
      { id: "sp-w2", item_id: "L-w2", bulk_item_id: "w2" },
      { id: "sp-s", item_id: "L-s", bulk_item_id: "s" },
      { id: "sp-x", item_id: "L-x", bulk_item_id: null },
      { id: "sp-up", item_id: "L-up", bulk_item_id: "up" },
    ],
    seller_items: [
      { id: "L-a", source: "ebay_active", title: "Disney Zootopia Spinner LE 500 pin", listing_url: "https://www.ebay.com/itm/1", pin_name: "Spinner", release_year: 2016, edition_type: "Limited Edition", edition_size: 500 },
      { id: "L-b", source: "ebay_ended", title: "Jungle Book Baloo pin", listing_url: "https://www.ebay.com/itm/2" },
      { id: "L-c", source: "ebay_active", title: null, listing_url: null },
      { id: "L-w1", source: "ebay_active", title: "Tiana pin", listing_url: "https://www.ebay.com/itm/3" },
      { id: "L-w2", source: "ebay_active", title: null, listing_url: null },
      { id: "L-s", source: "ebay_active", title: null, listing_url: null },
      { id: "L-up", source: "seller_upload", title: "My own photo", listing_url: null },
    ],
    pins: [
      { id: "pa", pinhunt_id: "PHUK-A", title: "Zootopia Spinner", image_url: url("pa", "a") },
      { id: "pb", pinhunt_id: "PHUK-B", title: "Jungle Book", image_url: url("pb", "b") },
      { id: "pc", pinhunt_id: "PHUK-C", title: "Other", image_url: "https://cdn.test/someone-else.jpg" },
      { id: "pw", pinhunt_id: "PHUK-W", title: "Tiana", image_url: null },
      { id: "po", pinhunt_id: "PHUK-O", title: "Own", image_url: url("po", "own") },
      // Pins made from seller listings.
      { id: "n1", pinhunt_id: "PHUK-N1", title: "Witch Minnie", image_url: null, status: "active", verification_status: "verified", catalogue_status: "active", is_searchable: true, created_at: "2026-12-05T10:00:00Z", external_identifiers: { bulkImageItemId: "x1", sellerListingUrl: "https://www.ebay.com/itm/9", sellerListingTitle: "Witch Minnie LE 2000" } },
      { id: "n2", pinhunt_id: "PHUK-N2", title: "Pumpkin Mickey", image_url: null, status: "active", verification_status: "verified", catalogue_status: "trusted", is_searchable: true, created_at: "2026-12-05T11:00:00Z", external_identifiers: { bulkImageItemId: "x2", sellerListingUrl: "https://www.ebay.com/itm/10" } },
      // A draft still waiting in its batch: reviewed there, not here.
      { id: "n3", pinhunt_id: "PHUK-N3", title: "Draft", status: "pending_review", verification_status: "needs_source_verification", is_searchable: true, created_at: "2026-12-05T12:00:00Z", external_identifiers: { bulkImageItemId: "x3", sellerListingUrl: "https://www.ebay.com/itm/11" } },
      // A Pin & Pop pin: not made from a listing.
      { id: "pp", pinhunt_id: "PHUK-PP", title: "Pin & Pop pin", status: "active", is_searchable: true, created_at: "2026-11-01T00:00:00Z", external_identifiers: { pin_and_pop: "123" } },
    ],
    pin_images: [
      { id: "ia", pin_id: "pa", source: "pinhunt_bulk_upload", source_record_id: "a", status: "approved" },
      { id: "ib", pin_id: "pb", source: "pinhunt_bulk_upload", source_record_id: "b", status: "approved" },
    ],
    catalogue_addition_reviews: [],
  }, opts);
  const pins = fake.tables.pins;
  const pinRepo = {
    setPinImageIfCurrent: vi.fn(async (pinhuntId: string, imageUrl: string | null, expected: string | null) => {
      const p = pins.find((r) => r.pinhunt_id === pinhuntId);
      if (!p || (p.image_url ?? null) !== expected) return false;
      p.image_url = imageUrl;
      return true;
    }),
  } as unknown as PinRepository;
  return { fake, db: fake.db, pinRepo };
}

const NO_MATCH = { confidence: null, band: null, verified: false, method: null, confirmedAt: null };
const NO_LISTING = { pinName: null, year: null, edition: null };

describe("seller photo queue", () => {
  it("lists live seller photos newest first, with seller and listing, and leaves out everything else", async () => {
    const { db } = setup();
    const q = await loadPhotoQueue(db);
    expect(q.published.map((p) => p.itemId)).toEqual(["b", "a"]);
    expect(q.published[0]).toMatchObject({
      seller: "QualityPins4U", pinhuntId: "PHUK-B", pinTitle: "Jungle Book", live: true, hasEarlierPhoto: true,
      listingTitle: "Jungle Book Baloo pin", listingUrl: "https://www.ebay.com/itm/2", state: "to_review",
    });
    expect(q.waiting.map((w) => [w.itemId, w.status])).toEqual([["w1", "cleaned"], ["w2", "confirmed"]]);
    expect(photoCounts(q)).toEqual({ to_review: 2, confirmed: 0, removed: 0, waiting: 2, bySeller: { QualityPins4U: 1, DisneyPinLocators23: 1 } });
    // eBay listings only: the seller's own uploaded file ("up") and the maintainer's own photo are left out.
    expect(sellerSummaries(q).map((r) => r.seller)).not.toContain("SampleSellerFiles");
  });

  it("each photo says how it was matched and what its listing said", async () => {
    const { db, fake } = setup();
    Object.assign(fake.tables.bulk_image_items.find((i) => i.id === "a")!, {
      match_method: "suggested_top", match_band: "confident", match_verified: true, confirmed_at: "2026-12-07T09:00:00Z",
      candidates: [{ pinhuntId: "PHUK-A", confidence: 0.96 }, { pinhuntId: "PHUK-Z", confidence: 0.4 }], pixian_calls: 1,
    });
    Object.assign(fake.tables.pins.find((p) => p.id === "pa")!, { edition_type: "Limited Edition", limited_edition_size: 500 });
    const a = (await loadPhotoQueue(db)).published.find((p) => p.itemId === "a")!;
    expect(a.match).toEqual({ confidence: 96, band: "confident", verified: true, method: "suggested_top", confirmedAt: "2026-12-07T09:00:00Z" });
    expect(a.listing).toEqual({ pinName: "Spinner", year: 2016, edition: "Limited Edition 500" });
    expect(a).toMatchObject({ pinEdition: "Limited Edition 500", status: "published", pixianCalls: 1, newCleanPath: null });
    // Picked by search: no confidence to show.
    const b = (await loadPhotoQueue(db)).published.find((p) => p.itemId === "b")!;
    expect(b.match).toMatchObject({ confidence: null, verified: false });
  });

  it("a live photo cropped again shows its new clean once it is ready, and stays live until published", async () => {
    const { db, fake } = setup();
    Object.assign(fake.tables.bulk_image_items.find((i) => i.id === "a")!, { status: "cleaned", cleaned_path: "B1/a/cleaned-2.png" });
    const a = (await loadPhotoQueue(db)).published.find((p) => p.itemId === "a")!;
    expect(a).toMatchObject({ live: true, status: "cleaned", newCleanPath: "B1/a/cleaned-2.png", state: "to_review" });
  });

  it("pages and filters by seller and state", async () => {
    const { db } = setup();
    const q = await loadPhotoQueue(db);
    expect(pagePhotos(q, { state: "to_review", limit: 1 })).toMatchObject({ total: 2, nextOffset: 1, photos: [{ itemId: "b" }] });
    expect(pagePhotos(q, { state: "to_review", offset: 1, limit: 1 })).toMatchObject({ nextOffset: null, photos: [{ itemId: "a" }] });
    expect(pagePhotos(q, { state: "to_review", seller: "DisneyPinLocators23" }).photos.map((p) => p.itemId)).toEqual(["a"]);
    expect(pagePhotos(q, { state: "confirmed" }).total).toBe(0);
  });

  it("confirm moves a photo out of the queue and leaves the pin alone; undo puts it back", async () => {
    const { db, fake } = setup();
    await confirmPhoto(db, "a", ADMIN);
    expect(fake.tables.catalogue_addition_reviews).toMatchObject([{ kind: "photo", ref_id: "a", decision: "confirmed", reviewed_by: ADMIN }]);
    let q = await loadPhotoQueue(db);
    expect(photoCounts(q)).toMatchObject({ to_review: 1, confirmed: 1 });
    expect(fake.tables.pins.find((p) => p.id === "pa")!.image_url).toBe(url("pa", "a"));
    // Confirming twice keeps one decision.
    await confirmPhoto(db, "a", ADMIN);
    expect(fake.tables.catalogue_addition_reviews).toHaveLength(1);

    await undoDecision(db, "photo", "a");
    q = await loadPhotoQueue(db);
    expect(photoCounts(q)).toMatchObject({ to_review: 2, confirmed: 0 });
    expect(fake.tables.catalogue_addition_reviews).toHaveLength(0);
  });

  it("remove takes the photo down (earlier photo back, row rejected) and records why", async () => {
    const { db, fake, pinRepo } = setup();
    const res = await removePhoto(db, pinRepo, "b", ADMIN, "Backing card or stand");
    expect(res).toEqual({ restoredImageUrl: "https://cdn.test/earlier-b.jpg" });
    expect(fake.tables.pins.find((p) => p.id === "pb")!.image_url).toBe("https://cdn.test/earlier-b.jpg");
    expect(fake.tables.pin_images.find((r) => r.id === "ib")!.status).toBe("rejected");
    expect(fake.tables.bulk_image_items.find((r) => r.id === "b")!.status).toBe("skipped");
    expect(fake.tables.catalogue_addition_reviews).toMatchObject([{ kind: "photo", ref_id: "b", decision: "removed", note: "Backing card or stand" }]);
    const q = await loadPhotoQueue(db);
    // Still listed under Removed (no longer live), gone from To review.
    expect(pagePhotos(q, { state: "removed" }).photos).toMatchObject([{ itemId: "b", live: false }]);
    expect(pagePhotos(q, { state: "to_review" }).photos.map((p) => p.itemId)).toEqual(["a"]);
    // A taken-down photo can't be undone from the review screen.
    await expect(undoDecision(db, "photo", "b")).rejects.toThrow(/reopen it in its batch/);
  });

  it("refuses photos that aren't seller photos, removals without a reason, and confirming one not yet published", async () => {
    const { db, pinRepo } = setup();
    await expect(confirmPhoto(db, "own", ADMIN)).rejects.toMatchObject({ status: 404 });
    await expect(removePhoto(db, pinRepo, "own", ADMIN, "Wrong pin")).rejects.toMatchObject({ status: 404 });
    await expect(removePhoto(db, pinRepo, "a", ADMIN, "  ")).rejects.toMatchObject({ status: 400 });
    await expect(confirmPhoto(db, "w1", ADMIN)).rejects.toMatchObject({ status: 409 });
    await expect(confirmPhoto(db, "a", ADMIN)).resolves.toBeUndefined();
  });

  it("changes nothing on the pin when the review table is missing", async () => {
    const { db, fake, pinRepo } = setup({ missingTables: ["catalogue_addition_reviews"] });
    await expect(loadPhotoQueue(db)).rejects.toBeInstanceOf(ReviewTableMissingError);
    await expect(removePhoto(db, pinRepo, "a", ADMIN, "Wrong pin")).rejects.toBeInstanceOf(ReviewTableMissingError);
    expect(fake.tables.pins.find((p) => p.id === "pa")!.image_url).toBe(url("pa", "a"));
    expect(pinRepo.setPinImageIfCurrent).not.toHaveBeenCalled();
  });
});

describe("by seller (#1062)", () => {
  it("each photo carries its earlier photo, set, year and stored file for the large view", async () => {
    const { db, fake } = setup();
    fake.tables.pins.find((p) => p.id === "pb")!.collection = "Jungle Book Classics";
    fake.tables.pins.find((p) => p.id === "pb")!.release_year = 2019;
    fake.tables.bulk_image_items.find((r) => r.id === "b")!.cleaned_path = "B2/b/cleaned.jpg";
    const q = await loadPhotoQueue(db);
    const b = q.published.find((p) => p.itemId === "b")!;
    expect(b).toMatchObject({ earlierImageUrl: "https://cdn.test/earlier-b.jpg", pinSet: "Jungle Book Classics", pinYear: 2019, photoPath: "B2/b/cleaned.jpg" });
    // No earlier photo, no cleaned file: the original is used.
    expect(q.published.find((p) => p.itemId === "a")).toMatchObject({ earlierImageUrl: null, photoPath: "B1/a/original.jpg" });
  });

  it("one row per seller with counts and sample photos, most left to check first", () => {
    const photo = (id: string, seller: string | null, state: ReviewPhoto["state"], live = true): ReviewPhoto => ({
      itemId: id, batchId: "B", seller, pinhuntId: `PHUK-${id}`, pinTitle: id, pinImageUrl: `https://cdn.test/${id}.jpg`, live,
      hasEarlierPhoto: false, earlierImageUrl: null, pinSet: null, pinYear: null, photoPath: null, publishedAt: null,
      listingTitle: null, listingUrl: null, state, note: null, reviewedAt: null,
      pinEdition: null, match: NO_MATCH, listing: NO_LISTING, status: "published", pixianCalls: 0, newCleanPath: null,
    });
    const q: PhotoQueue = {
      waiting: [],
      published: [
        photo("a1", "SampleSellerA", "to_review"), photo("a2", "SampleSellerA", "confirmed"), photo("a3", "SampleSellerA", "removed", false),
        ...Array.from({ length: 8 }, (_, i) => photo(`b${i}`, "SampleSellerB", "to_review")),
        photo("u1", null, "confirmed"),
        photo("k1", "Unknown", "confirmed"),
      ],
    };
    const rows = sellerSummaries(q);
    // No seller is its own row (null), never merged with a seller that happens to be called "Unknown".
    expect(rows.map((r) => [r.seller, r.to_review, r.confirmed, r.removed])).toEqual([
      ["SampleSellerB", 8, 0, 0], ["SampleSellerA", 1, 1, 1], ["Unknown", 0, 1, 0], [null, 0, 1, 0],
    ]);
    expect(rows[0].samples).toHaveLength(SELLER_SAMPLES);
    // Samples are photos still to check that the pin shows.
    expect(rows[1].samples).toEqual(["https://cdn.test/a1.jpg"]);
    expect(rows[3].samples).toEqual([]);
    // Each row's photos can be paged: by name, or null for no seller; leaving it out is every seller.
    expect(pagePhotos(q, { state: "confirmed", seller: null }).photos.map((p) => p.itemId)).toEqual(["u1"]);
    expect(pagePhotos(q, { state: "confirmed", seller: "Unknown" }).photos.map((p) => p.itemId)).toEqual(["k1"]);
    expect(pagePhotos(q, { state: "confirmed" }).total).toBe(3);
  });

  it("a seller's row counts their photos waiting to go live, and a seller with only those still gets a row", () => {
    const photo = (id: string, seller: string | null, state: ReviewPhoto["state"]): ReviewPhoto => ({
      itemId: id, batchId: "B", seller, pinhuntId: `PHUK-${id}`, pinTitle: id, pinImageUrl: `https://cdn.test/${id}.jpg`, live: true,
      hasEarlierPhoto: false, earlierImageUrl: null, pinSet: null, pinYear: null, photoPath: null, publishedAt: null,
      listingTitle: null, listingUrl: null, state, note: null, reviewedAt: null,
      pinEdition: null, match: NO_MATCH, listing: NO_LISTING, status: "published", pixianCalls: 0, newCleanPath: null,
    });
    const waiting = (id: string, seller: string | null): WaitingPhoto => ({
      itemId: id, batchId: "B", seller, status: "cleaned", pinhuntId: `PHUK-${id}`, pinTitle: id, pinHasPhoto: false,
      listingTitle: null, listingUrl: null, confirmedAt: null, cleanedPath: null, originalPath: `B/${id}/original.jpg`,
      pinSet: null, pinYear: null, pinEdition: null, pinImageUrl: null, match: NO_MATCH, listing: NO_LISTING,
    });
    const rows = sellerSummaries({
      published: [photo("a1", "SampleSellerA", "to_review"), photo("a2", "SampleSellerA", "confirmed")],
      waiting: [waiting("w1", "SampleSellerA"), ...["w2", "w3", "w4"].map((id) => waiting(id, "SampleSellerB")), waiting("w5", null)],
    });
    // Most left to do (to check + waiting) first; waiting photos are never samples.
    expect(rows.map((r) => [r.seller, r.to_review, r.confirmed, r.removed, r.waiting])).toEqual([
      ["SampleSellerB", 0, 0, 0, 3], ["SampleSellerA", 1, 1, 0, 1], [null, 0, 0, 0, 1],
    ]);
    expect(rows[0].samples).toEqual([]);
  });

  it("Keep N: keeps each photo the same way as one at a time and reports the ones it couldn't", async () => {
    const { db, fake } = setup();
    const r = await confirmPhotos(db, ["a", "b", "w1", "own"], ADMIN);
    expect(r.confirmed).toEqual(["a", "b"]);
    expect(r.failed).toEqual([
      { itemId: "w1", error: "This photo isn't published yet: publish or reject it instead." },
      { itemId: "own", error: "That isn't a seller photo." },
    ]);
    expect(fake.tables.catalogue_addition_reviews.map((d) => [d.ref_id, d.decision])).toEqual([["a", "confirmed"], ["b", "confirmed"]]);
    // Pins are untouched.
    expect(fake.tables.pins.find((p) => p.id === "pa")!.image_url).toBe(url("pa", "a"));
  });

  it("Keep N stops at once when decisions can't be saved", async () => {
    const { db } = setup({ missingTables: ["catalogue_addition_reviews"] });
    await expect(confirmPhotos(db, ["a", "b"], ADMIN)).rejects.toBeInstanceOf(ReviewTableMissingError);
  });

  it("Keep N accepts 1 to 100 photo ids only", () => {
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    expect(parseItemIds([id(1), id(2), id(1)])).toEqual([id(1), id(2)]);
    expect(parseItemIds(Array.from({ length: MAX_KEEP_MANY }, (_, i) => id(i)))).toHaveLength(MAX_KEEP_MANY);
    for (const bad of [undefined, "x", [], [1], ["../x"], [id(1), "nope"], Array.from({ length: MAX_KEEP_MANY + 1 }, (_, i) => id(i))]) {
      expect(parseItemIds(bad)).toBeNull();
    }
  });
});

describe("isEbayUrl", () => {
  it("accepts https eBay listing addresses on any eBay site, nothing else", async () => {
    const { isEbayUrl } = await import("./additionsReview");
    expect(isEbayUrl("https://www.ebay.com/itm/1")).toBe(true);
    expect(isEbayUrl("https://www.ebay.co.uk/itm/1")).toBe(true);
    expect(isEbayUrl("http://www.ebay.com/itm/1")).toBe(false);
    expect(isEbayUrl("https://notebay.com/itm/1")).toBe(false);
    expect(isEbayUrl("https://ebay.com.evil.example/itm/1")).toBe(false);
    expect(isEbayUrl(null)).toBe(false);
  });
});

describe("new pins from seller listings", () => {
  it("lists live pins made from a listing, newest first; not drafts, not Pin & Pop pins", async () => {
    const { db } = setup();
    const pins = await loadPinQueue(db);
    expect(pins.map((p) => p.pinhuntId)).toEqual(["PHUK-N2", "PHUK-N1"]);
    expect(pins[1]).toMatchObject({ listingUrl: "https://www.ebay.com/itm/9", listingTitle: "Witch Minnie LE 2000", hidden: false, state: "to_review" });
    expect(pinCounts(pins)).toEqual({ to_review: 2, confirmed: 0, removed: 0 });
    expect(pagePins(pins, { state: "to_review", limit: 1 })).toMatchObject({ total: 2, nextOffset: 1 });
  });

  it("remove hides the pin from the catalogue and undo restores exactly what it was", async () => {
    const { db, fake } = setup();
    await removePin(db, "n2", ADMIN, "Not a real release");
    const row = () => fake.tables.pins.find((p) => p.id === "n2")!;
    expect(row()).toMatchObject({ is_searchable: false, catalogue_status: "archived" });
    expect(fake.tables.catalogue_addition_reviews).toMatchObject([{ kind: "pin", ref_id: "n2", decision: "removed", previous: { catalogue_status: "trusted", is_searchable: true } }]);
    expect(pinCounts(await loadPinQueue(db))).toEqual({ to_review: 1, confirmed: 0, removed: 1 });
    await expect(removePin(db, "n2", ADMIN, "again")).rejects.toMatchObject({ status: 409 });
    await expect(confirmPin(db, "n2", ADMIN)).rejects.toMatchObject({ status: 409 });

    await undoDecision(db, "pin", "n2");
    expect(row()).toMatchObject({ is_searchable: true, catalogue_status: "trusted" });
    expect(pinCounts(await loadPinQueue(db))).toEqual({ to_review: 2, confirmed: 0, removed: 0 });
  });

  it("confirm keeps the pin as it is", async () => {
    const { db, fake } = setup();
    await confirmPin(db, "n1", ADMIN);
    expect(fake.tables.pins.find((p) => p.id === "n1")).toMatchObject({ is_searchable: true, catalogue_status: "active" });
    expect(pinCounts(await loadPinQueue(db))).toEqual({ to_review: 1, confirmed: 1, removed: 0 });
  });

  it("only acts on live pins made from a listing", async () => {
    const { db } = setup();
    await expect(confirmPin(db, "pp", ADMIN)).rejects.toMatchObject({ status: 404 });
    await expect(removePin(db, "pp", ADMIN, "x")).rejects.toMatchObject({ status: 404 });
    await expect(removePin(db, "n3", ADMIN, "x")).rejects.toMatchObject({ status: 409 });
    await expect(removePin(db, "n1", ADMIN, "")).rejects.toBeInstanceOf(ReviewError);
    await expect(undoDecision(db, "pin", "n1")).rejects.toMatchObject({ status: 404 });
  });
});
