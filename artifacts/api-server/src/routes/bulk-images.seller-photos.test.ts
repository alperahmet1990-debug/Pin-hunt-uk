import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Seller photos routes: auth gates, input checks and the query passed on.
// The service is mocked (services/bulkImages/sellerPhotos.test.ts covers its helpers).
const state = vi.hoisted(() => ({ isAppCreator: true, sellers: vi.fn(), photos: vi.fn() }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "creator-1" } }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { is_app_creator: state.isAppCreator }, error: null }) }) }) }),
  }),
}));
vi.mock("../services/bulkImages/sellerPhotos", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/bulkImages/sellerPhotos")>();
  return { ...real, listSellers: state.sellers, listSellerPhotos: state.photos };
});

import app from "../app";

const SELLER = "69666c41-3611-4423-800d-ed29cd977d10";
const get = (path: string) => request(app).get(`/api/admin/bulk-images/${path}`).set("Authorization", "Bearer t");

describe("seller photos routes", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.isAppCreator = true;
    state.sellers.mockReset().mockResolvedValue([]);
    state.photos.mockReset().mockResolvedValue({ total: 0, offset: 0, nextOffset: null, photos: [] });
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("404 when the matcher is off, 403 for anyone but the App Creator", async () => {
    delete process.env.BULK_IMAGE_MATCHER_ENABLED;
    expect((await get("seller-photos/sellers")).status).toBe(404);
    expect((await get(`seller-photos?seller=${SELLER}`)).status).toBe(404);
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.isAppCreator = false;
    expect((await get("seller-photos/sellers")).status).toBe(403);
    expect((await get(`seller-photos?seller=${SELLER}`)).status).toBe(403);
    expect(state.sellers).not.toHaveBeenCalled();
    expect(state.photos).not.toHaveBeenCalled();
  });

  it("lists sellers", async () => {
    state.sellers.mockResolvedValue([{ id: SELLER, name: "Dream499", total: 3 }]);
    const res = await get("seller-photos/sellers");
    expect(res.status).toBe(200);
    expect(res.body.sellers[0].name).toBe("Dream499");
  });

  it("needs a seller id, and passes only valid filters on", async () => {
    expect((await get("seller-photos")).status).toBe(400);
    expect((await get("seller-photos?seller=nope")).status).toBe(400);
    const res = await get(`seller-photos?seller=${SELLER}&status=queued&check=bogus&main=1&q=%25stitch%25&offset=120`);
    expect(res.status).toBe(200);
    expect(state.photos.mock.calls[0][1]).toEqual({ sellerId: SELLER, status: "queued", check: null, mainOnly: true, q: "stitch", offset: 120 });
  });
});
