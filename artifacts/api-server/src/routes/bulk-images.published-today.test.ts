import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Published today route: auth gates and the HTTP shape.
// The service is mocked (services/bulkImages/publishedToday.test.ts covers its rules).
const state = vi.hoisted(() => ({ isAppCreator: true, list: vi.fn() }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "creator-1" } }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { is_app_creator: state.isAppCreator }, error: null }) }) }) }),
  }),
}));
vi.mock("../services/bulkImages/publishedToday", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/bulkImages/publishedToday")>();
  return { ...real, listPublishedToday: state.list };
});

import app from "../app";

const get = () => request(app).get("/api/admin/bulk-images/published-today").set("Authorization", "Bearer t");

describe("published today route", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.isAppCreator = true;
    state.list.mockReset();
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("404 when the matcher is off, 401 without a token, 403 for anyone but the App Creator", async () => {
    delete process.env.BULK_IMAGE_MATCHER_ENABLED;
    expect((await get()).status).toBe(404);
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    expect((await request(app).get("/api/admin/bulk-images/published-today")).status).toBe(401);
    state.isAppCreator = false;
    expect((await get()).status).toBe(403);
    expect(state.list).not.toHaveBeenCalled();
  });

  it("returns today's photos and counts per source", async () => {
    const body = {
      date: "2026-12-09", since: "2026-12-09T00:00:00.000Z", truncated: false, total: 2,
      counts: { matcher: 1, board_scan: 1, admin: 0, contributor: 0, other: 0 },
      photos: [{ key: "bulk:b1", source: "matcher", pinhuntId: "PHUK-1" }, { key: "image:i1", source: "board_scan", pinhuntId: "PHUK-2" }],
    };
    state.list.mockResolvedValue(body);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(body);
    expect(state.list).toHaveBeenCalledTimes(1);
  });

  it("500 with a message when the lookup fails", async () => {
    state.list.mockRejectedValue(new Error("pin photos: boom"));
    const res = await get();
    expect(res.status).toBe(500);
  });
});
