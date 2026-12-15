import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Review eBay additions routes and the pause on bulk confirming/publishing:
// auth gates and HTTP shape. The service is mocked
// (services/bulkImages/additionsReview.test.ts covers its rules).
const state = vi.hoisted(() => ({
  isAppCreator: true,
  loadPhotoQueue: vi.fn(), loadPinQueue: vi.fn(),
  confirmPhoto: vi.fn(), confirmPhotos: vi.fn(), removePhoto: vi.fn(), confirmPin: vi.fn(), removePin: vi.fn(), undoDecision: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "creator-1" } }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { id: "B1", is_app_creator: state.isAppCreator }, error: null }) }) }) }),
    storage: {
      from: () => ({
        createSignedUrls: async (paths: string[]) => ({ data: paths.map((p) => ({ path: p, signedUrl: `https://signed/${p}` })), error: null }),
      }),
    },
  }),
}));

vi.mock("../services/bulkImages/additionsReview", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/bulkImages/additionsReview")>();
  return {
    ...real,
    loadPhotoQueue: state.loadPhotoQueue, loadPinQueue: state.loadPinQueue,
    confirmPhoto: state.confirmPhoto, confirmPhotos: state.confirmPhotos, removePhoto: state.removePhoto,
    confirmPin: state.confirmPin, removePin: state.removePin, undoDecision: state.undoDecision,
  };
});

import app from "../app";
import { ReviewError, ReviewTableMissingError } from "../services/bulkImages/additionsReview";

const auth = (r: request.Test) => r.set("Authorization", "Bearer t");
const get = (path: string) => auth(request(app).get(`/api/admin/bulk-images${path}`));
const post = (path: string, body: object = {}) => auth(request(app).post(`/api/admin/bulk-images${path}`)).send(body);

const photo = (id: string, over: object = {}) => ({
  itemId: id, batchId: "B1", seller: "DisneyPinLocators23", pinhuntId: `PHUK-${id}`, pinTitle: id, pinImageUrl: `https://cdn/${id}.jpg`,
  live: true, hasEarlierPhoto: false, publishedAt: "2026-12-07T10:00:00Z", listingTitle: "Listing", listingUrl: "https://www.ebay.com/itm/1",
  state: "to_review", note: null, reviewedAt: null, ...over,
});
const QUEUE = {
  published: [photo("a"), photo("b", { seller: "QualityPins4U" }), photo("c", { state: "confirmed" })],
  waiting: [{ itemId: "w", batchId: "B1", seller: "DisneyPinLocators23", status: "cleaned", pinhuntId: "PHUK-W", pinTitle: "Tiana", pinHasPhoto: false, listingTitle: null, listingUrl: null, confirmedAt: null, cleanedPath: "B1/w/cleaned.jpg", originalPath: "B1/w/original.jpg" }],
};
const PINS = [
  { pinId: "n1", pinhuntId: "PHUK-N1", title: "Witch Minnie", imageUrl: null, collection: null, releaseYear: 2025, createdAt: "2026-12-05", listingUrl: "https://www.ebay.com/itm/9", listingTitle: null, hidden: false, state: "to_review", note: null, reviewedAt: null },
];

describe("review eBay additions routes", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    delete process.env.BULK_AUTOMATION_ENABLED;
    state.isAppCreator = true;
    for (const f of [state.loadPhotoQueue, state.loadPinQueue, state.confirmPhoto, state.confirmPhotos, state.removePhoto, state.confirmPin, state.removePin, state.undoDecision]) f.mockReset();
    state.loadPhotoQueue.mockResolvedValue(QUEUE);
    state.loadPinQueue.mockResolvedValue(PINS);
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; delete process.env.BULK_AUTOMATION_ENABLED; });

  it("404 when the matcher is off, 403 for anyone but the App Creator", async () => {
    delete process.env.BULK_IMAGE_MATCHER_ENABLED;
    expect((await get("/review/summary")).status).toBe(404);
    expect((await post("/review/photos/a/remove", { reason: "x" })).status).toBe(404);
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.isAppCreator = false;
    expect((await get("/review/summary")).status).toBe(403);
    expect((await post("/review/pins/n1/remove", { reason: "x" })).status).toBe(403);
    expect(state.removePhoto).not.toHaveBeenCalled();
    expect(state.removePin).not.toHaveBeenCalled();
  });

  it("summary counts photos by state and seller, pins, and says bulk actions are paused", async () => {
    const res = await get("/review/summary");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      photos: { to_review: 2, confirmed: 1, removed: 0, waiting: 1, bySeller: { DisneyPinLocators23: 1, QualityPins4U: 1 } },
      pins: { to_review: 1, confirmed: 0, removed: 0 },
      bulkAutomationPaused: true,
    });
  });

  it("pages photos by state and seller; waiting photos come with signed pictures", async () => {
    let res = await get("/review/photos?state=to_review&seller=QualityPins4U");
    expect(res.body).toMatchObject({ total: 1, nextOffset: null, photos: [{ itemId: "b" }] });
    res = await get("/review/photos?state=confirmed");
    expect(res.body.photos.map((p: { itemId: string }) => p.itemId)).toEqual(["c"]);
    // noSeller=1: only photos with no seller (none here), not every seller (#1062).
    res = await get("/review/photos?state=to_review&noSeller=1");
    expect(res.body).toMatchObject({ total: 0, photos: [] });
    res = await get("/review/photos?state=nonsense");
    expect(res.body.total).toBe(2);

    res = await get("/review/waiting");
    expect(res.body).toMatchObject({ total: 1, photos: [{ itemId: "w", originalUrl: "https://signed/B1/w/original.jpg", cleanedUrl: "https://signed/B1/w/cleaned.jpg" }] });
    expect(res.body.photos[0].originalPath).toBeUndefined();
    // One seller's waiting photos, for that seller's page.
    res = await get("/review/waiting?seller=DisneyPinLocators23");
    expect(res.body).toMatchObject({ total: 1, photos: [{ itemId: "w" }] });
    res = await get("/review/waiting?seller=QualityPins4U");
    expect(res.body).toMatchObject({ total: 0, photos: [] });
    res = await get("/review/waiting?noSeller=1");
    expect(res.body).toMatchObject({ total: 0, photos: [] });

    res = await get("/review/pins?state=to_review");
    expect(res.body).toMatchObject({ total: 1, pins: [{ pinhuntId: "PHUK-N1" }] });
  });

  it("a photo cropped again comes with its new clean, and a failed Pin & Pop lookup just leaves that image out", async () => {
    state.loadPhotoQueue.mockResolvedValue({ ...QUEUE, published: [photo("a", { status: "cleaned", newCleanPath: "B1/a/cleaned-2.png" }), photo("b")] });
    const res = await get("/review/photos?state=to_review");
    expect(res.status).toBe(200);
    expect(res.body.photos[0]).toMatchObject({ itemId: "a", photoUrl: "https://cdn/a.jpg", newCleanUrl: "https://signed/B1/a/cleaned-2.png", pinAndPop: null });
    expect(res.body.photos[0].newCleanPath).toBeUndefined();
    expect(res.body.photos[1]).toMatchObject({ newCleanUrl: null });
  });

  it("confirm and remove call the service with the admin and reason; refusals keep their status", async () => {
    expect((await post("/review/photos/a/confirm")).body).toEqual({ state: "confirmed" });
    expect(state.confirmPhoto).toHaveBeenCalledWith(expect.anything(), "a", "creator-1");

    state.removePhoto.mockResolvedValueOnce({ restoredImageUrl: null });
    const rm = await post("/review/photos/a/remove", { reason: "  Wrong pin  " });
    expect(rm.body).toEqual({ state: "removed", restoredImageUrl: null });
    expect(state.removePhoto).toHaveBeenCalledWith(expect.anything(), expect.anything(), "a", "creator-1", "Wrong pin");

    expect((await post("/review/pins/n1/confirm")).status).toBe(200);
    expect((await post("/review/pins/n1/remove", { reason: "Not real" })).body).toEqual({ state: "removed" });
    expect(state.removePin).toHaveBeenCalledWith(expect.anything(), "n1", "creator-1", "Not real");

    state.confirmPin.mockRejectedValueOnce(new ReviewError("That pin wasn't made from a seller listing.", 404));
    expect((await post("/review/pins/pp/confirm")).status).toBe(404);
    state.loadPhotoQueue.mockRejectedValueOnce(new ReviewTableMissingError());
    const missing = await get("/review/summary");
    expect(missing.status).toBe(503);
    expect(missing.body.error).toMatch(/migration 115/);
  });

  it("by seller (#1062): one row per seller; photos carry the seller photo even once it is off the pin", async () => {
    state.loadPhotoQueue.mockResolvedValueOnce({
      waiting: [],
      published: [
        photo("x", { seller: "SampleSellerA", earlierImageUrl: "https://cdn/earlier-x.jpg", photoPath: "B1/x/cleaned.jpg" }),
        photo("y", { seller: "SampleSellerA", state: "removed", live: false, pinImageUrl: "https://cdn/earlier-y.jpg", photoPath: "B1/y/original.jpg" }),
      ],
    });
    let res = await get("/review/photos?state=to_review");
    expect(res.body.photos[0]).toMatchObject({ itemId: "x", photoUrl: "https://cdn/x.jpg", earlierImageUrl: "https://cdn/earlier-x.jpg" });
    expect(res.body.photos[0].photoPath).toBeUndefined();

    state.loadPhotoQueue.mockResolvedValueOnce({ waiting: [], published: [photo("y", { seller: "SampleSellerA", state: "removed", live: false, pinImageUrl: "https://cdn/earlier-y.jpg", photoPath: "B1/y/original.jpg" })] });
    res = await get("/review/photos?state=removed");
    // Off the pin: a signed link to the stored file, not the pin's (earlier) photo.
    expect(res.body.photos[0]).toMatchObject({ itemId: "y", photoUrl: "https://signed/B1/y/original.jpg" });

    res = await get("/review/sellers");
    expect(res.status).toBe(200);
    expect(res.body.sellers.map((s: { seller: string; to_review: number }) => [s.seller, s.to_review])).toEqual([["DisneyPinLocators23", 1], ["QualityPins4U", 1]]);

    // Waiting photos are counted per seller, and a seller with only waiting photos still gets a row.
    state.loadPhotoQueue.mockResolvedValueOnce({
      published: [photo("x", { seller: "SampleSellerA" })],
      waiting: [
        { itemId: "w1", batchId: "B1", seller: "SampleSellerA", status: "cleaned", pinhuntId: "PHUK-W1", pinTitle: "w1", pinHasPhoto: false, listingTitle: null, listingUrl: null, confirmedAt: null, cleanedPath: null, originalPath: "B1/w1/original.jpg" },
        { itemId: "w2", batchId: "B2", seller: "SampleSellerB", status: "cleaned", pinhuntId: "PHUK-W2", pinTitle: "w2", pinHasPhoto: false, listingTitle: null, listingUrl: null, confirmedAt: null, cleanedPath: null, originalPath: "B2/w2/original.jpg" },
      ],
    });
    res = await get("/review/sellers");
    expect(res.body.sellers.map((s: { seller: string; to_review: number; waiting: number }) => [s.seller, s.to_review, s.waiting]))
      .toEqual([["SampleSellerA", 1, 1], ["SampleSellerB", 0, 1]]);
  });

  it("Keep N sends the ids to the service with the admin, and refuses anything but a short list of photo ids", async () => {
    const ids = ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002"];
    state.confirmPhotos.mockResolvedValueOnce({ confirmed: [ids[0]], failed: [{ itemId: ids[1], error: "That isn't a seller photo." }] });
    const res = await post("/review/photos/confirm-many", { itemIds: ids });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ confirmed: [ids[0]], failed: [{ itemId: ids[1], error: "That isn't a seller photo." }] });
    expect(state.confirmPhotos).toHaveBeenCalledWith(expect.anything(), ids, "creator-1");
    for (const itemIds of [undefined, [], ["a"], "x"]) {
      const bad = await post("/review/photos/confirm-many", { itemIds });
      expect(bad.status).toBe(400);
      expect(bad.body.error).toMatch(/itemIds/);
    }
    expect(state.confirmPhotos).toHaveBeenCalledTimes(1);
    state.isAppCreator = false;
    expect((await post("/review/photos/confirm-many", { itemIds: ids })).status).toBe(403);
  });

  it("undo knows photos and pins only", async () => {
    expect((await post("/review/pins/n1/undo")).body).toEqual({ state: "to_review" });
    expect(state.undoDecision).toHaveBeenCalledWith(expect.anything(), "pin", "n1");
    await post("/review/photos/a/undo");
    expect(state.undoDecision).toHaveBeenLastCalledWith(expect.anything(), "photo", "a");
    expect((await post("/review/boards/x/undo")).status).toBe(404);
  });
});

describe("pause on bulk confirming and publishing", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.isAppCreator = true;
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; delete process.env.BULK_AUTOMATION_ENABLED; });

  it("refuses Publish all, Confirm all confident and applying Auto-confirm unless BULK_AUTOMATION_ENABLED=true", async () => {
    for (const env of [undefined, "false", "1"]) {
      if (env === undefined) delete process.env.BULK_AUTOMATION_ENABLED; else process.env.BULK_AUTOMATION_ENABLED = env;
      for (const [path, body] of [["/batches/B1/publish-all", {}], ["/batches/B1/confirm-confident", { itemIds: ["a"] }], ["/batches/B1/auto-confirm", { apply: true }]] as const) {
        const res = await post(path, body);
        expect(res.status, `${path} with ${env}`).toBe(409);
        expect(res.body.code).toBe("automation_paused");
      }
    }
    // Lifted: Publish all gets past the pause (and stops at the batch's missing permission here).
    process.env.BULK_AUTOMATION_ENABLED = "true";
    const lifted = await post("/batches/B1/publish-all");
    expect(lifted.body.code).not.toBe("automation_paused");
  });

  it("refuses Auto-confirm onlyIds that aren't a list of photo ids, before anything else", async () => {
    for (const onlyIds of ["a", [1], ["../x"]]) {
      const res = await post("/batches/B1/auto-confirm", { apply: true, onlyIds });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/onlyIds/);
    }
  });
});
