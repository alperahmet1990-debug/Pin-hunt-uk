import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Published photos routes: auth gates and the HTTP shape. The service is mocked
// (services/bulkImages/publishedPhotos.test.ts covers its rules).
const state = vi.hoisted(() => ({ isAppCreator: true, list: vi.fn(), takeDown: vi.fn(), count: vi.fn(), signed: 0 }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "creator-1" } }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { is_app_creator: state.isAppCreator }, error: null }) }) }) }),
    storage: {
      from: () => ({
        createSignedUrls: async (paths: string[]) => { state.signed += 1; return { data: paths.map((p) => ({ path: p, signedUrl: `https://signed/${p}` })), error: null }; },
      }),
    },
  }),
}));

vi.mock("../services/bulkImages/publishedPhotos", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/bulkImages/publishedPhotos")>();
  return { ...real, listPublishedPhotos: state.list, takeDownPhoto: state.takeDown, countPublishedPhotos: state.count };
});

import app from "../app";
import { TakeDownError } from "../services/bulkImages/publishedPhotos";

const get = (q = "") => request(app).get(`/api/admin/bulk-images/published${q}`).set("Authorization", "Bearer t");
const takeDown = (body: unknown) => request(app).post("/api/admin/bulk-images/items/a/take-down").set("Authorization", "Bearer t").send(body as object);

describe("published photos routes", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.isAppCreator = true;
    state.list.mockReset();
    state.takeDown.mockReset();
    state.count.mockReset();
    state.signed = 0;
    state.count.mockResolvedValue(0);
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("404 when the matcher is off, 403 for anyone but the App Creator", async () => {
    delete process.env.BULK_IMAGE_MATCHER_ENABLED;
    expect((await get()).status).toBe(404);
    expect((await takeDown({ reason: "x" })).status).toBe(404);
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.isAppCreator = false;
    expect((await get()).status).toBe(403);
    expect((await takeDown({ reason: "x" })).status).toBe(403);
    expect(state.takeDown).not.toHaveBeenCalled();
  });

  it("lists flagged photos by default, all on request, with signed originals and the clean waiting to go up", async () => {
    state.list.mockResolvedValue({
      nextOffset: 40,
      photos: [
        {
          item: { id: "a", batch_id: "B", status: "published", original_path: "B/a/original.jpg", cleaned_path: "B/a/cleaned-1.jpg", pixian_calls: 1, replaced_image_url: null, published_at: "2026-12-07T10:00:00Z" },
          pin: { id: "pa", pinhuntId: "PHUK-A", title: "Zootopia", imageUrl: "https://cdn/a.jpg" },
          supplier: "Seller", problems: ["uncropped"], state: "live",
        },
        {
          item: { id: "d", batch_id: "B", status: "cleaned", original_path: "B/d/cropped-1.jpg", cleaned_path: "B/d/cleaned-2.jpg", replaced_image_url: "https://cdn/old.jpg" },
          pin: { id: "pd", pinhuntId: "PHUK-D", title: "Olie", imageUrl: "https://cdn/d.jpg" },
          supplier: "Seller", problems: [], state: "ready",
        },
      ],
    });
    const res = await get("?offset=20");
    expect(res.status).toBe(200);
    expect(state.list).toHaveBeenCalledWith(expect.anything(), { flaggedOnly: true, offset: 20 });
    expect(res.body.nextOffset).toBe(40);
    expect(res.body.photos[0]).toMatchObject({
      id: "a", state: "live", problems: ["uncropped"], pinhuntId: "PHUK-A", imageUrl: "https://cdn/a.jpg",
      originalUrl: "https://signed/B/a/original.jpg", cleanedUrl: null, pixian_calls: 1, hasEarlierPhoto: false,
    });
    expect(res.body.photos[1]).toMatchObject({ id: "d", state: "ready", cleanedUrl: "https://signed/B/d/cleaned-2.jpg", hasEarlierPhoto: true });

    await get("?filter=all");
    expect(state.list).toHaveBeenLastCalledWith(expect.anything(), { flaggedOnly: false, offset: 0 });
  });

  it("countOnly=1 returns just the total, without listing photos or signing URLs", async () => {
    state.count.mockResolvedValue(1474);
    const res = await get("?filter=all&countOnly=1");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ total: 1474 });
    expect(state.count).toHaveBeenCalledTimes(1);
    expect(state.list).not.toHaveBeenCalled();
    expect(state.signed).toBe(0);

    // Best effort: a failed count is an empty body, still without the list.
    state.count.mockRejectedValue(new Error("boom"));
    const failed = await get("?filter=all&countOnly=1");
    expect(failed.status).toBe(200);
    expect(failed.body).toEqual({});
    expect(state.list).not.toHaveBeenCalled();
    expect(state.signed).toBe(0);

    // Same guards as the list.
    state.isAppCreator = false;
    expect((await get("?filter=all&countOnly=1")).status).toBe(403);
  });

  it("take down needs a reason, and passes the service's refusals through", async () => {
    expect((await takeDown({})).status).toBe(400);
    expect((await takeDown({ reason: "   " })).status).toBe(400);
    expect(state.takeDown).not.toHaveBeenCalled();

    state.takeDown.mockResolvedValueOnce({ restoredImageUrl: null });
    const ok = await takeDown({ reason: "backing card" });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ status: "skipped", restoredImageUrl: null });
    expect(state.takeDown).toHaveBeenCalledWith(expect.anything(), expect.anything(), "a", "backing card");

    state.takeDown.mockRejectedValueOnce(new TakeDownError("The pin no longer shows this photo, so nothing was changed.", 409));
    const refused = await takeDown({ reason: "x" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/no longer shows/);
  });

  it("gives the total that went live on the first page only", async () => {
    state.list.mockResolvedValue({ nextOffset: null, photos: [] });
    state.count.mockResolvedValue(1474);
    const first = await get("?filter=all");
    expect(first.status).toBe(200);
    expect(first.body.total).toBe(1474);
    const later = await get("?filter=all&offset=200");
    expect(later.body).not.toHaveProperty("total");
    expect(state.count).toHaveBeenCalledTimes(1);
  });

  it("still lists the photos, without a total, when the count fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.list.mockResolvedValue({
      nextOffset: null,
      photos: [{
        item: { id: "a", batch_id: "B", status: "published", original_path: "B/a/original.jpg", cleaned_path: null, published_at: "2026-12-07T10:00:00Z" },
        pin: { id: "pa", pinhuntId: "PHUK-A", title: "Zootopia", imageUrl: "https://cdn/a.jpg" },
        supplier: "Seller", problems: [], state: "live",
      }],
    });
    state.count.mockRejectedValue(new Error("bulk_image_items: timeout"));
    const res = await get("?filter=all");
    expect(res.status).toBe(200);
    expect(res.body.photos).toHaveLength(1);
    expect(res.body.photos[0]).toMatchObject({ id: "a", pinhuntId: "PHUK-A" });
    expect(res.body).not.toHaveProperty("total");
    expect(state.count).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("gives no total on the Needs fixing list, and doesn't count", async () => {
    state.list.mockResolvedValue({ nextOffset: null, photos: [] });
    state.count.mockResolvedValue(1474);
    const flagged = await get("?filter=flagged");
    expect(flagged.status).toBe(200);
    expect(flagged.body).not.toHaveProperty("total");
    const byDefault = await get("");
    expect(byDefault.body).not.toHaveProperty("total");
    expect(state.count).not.toHaveBeenCalled();
  });
});
