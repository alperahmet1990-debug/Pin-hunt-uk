import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReviewDb } from "../services/adminReview/fakeReviewDb.test-helper";

// GET /api/admin/pipeline/status (#931). The database is an in-memory fake; nothing writes.

const state = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import("../services/adminReview/fakeReviewDb.test-helper").createReviewDb> }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: async (token: string) => {
        const id = { "admin-token": "a0000000-0000-4000-8000-000000000001", "creator-token": "a0000000-0000-4000-8000-000000000002", "user-token": "a0000000-0000-4000-8000-000000000003" }[token];
        return id ? { data: { user: { id } }, error: null } : { data: { user: null }, error: { message: "invalid JWT" } };
      },
    },
    from: (table: string) => state.db.from(table),
  }),
}));

import app from "../app";
import { nightlyState } from "./admin-pipeline-status";

const ADMIN = "a0000000-0000-4000-8000-000000000001";
const CREATOR = "a0000000-0000-4000-8000-000000000002";
const USER = "a0000000-0000-4000-8000-000000000003";

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

function world() {
  return {
    profiles: [
      { id: ADMIN, is_admin: true, is_app_creator: false },
      { id: CREATOR, is_admin: true, is_app_creator: true },
      { id: USER, is_admin: false, is_app_creator: false },
    ],
    seller_photos: [
      { id: "p1", created_at: hoursAgo(3), updated_at: hoursAgo(3), error: null, bulk_item_id: "b-1" },
      { id: "p2", created_at: hoursAgo(5), updated_at: hoursAgo(5), error: null, bulk_item_id: "b-2" },
      { id: "p3", created_at: hoursAgo(80), updated_at: hoursAgo(2), error: "download failed" },
      { id: "p4", created_at: hoursAgo(90), updated_at: hoursAgo(90), error: null },
    ],
    bulk_image_items: [
      { id: "b-1", status: "suggested" },
      { id: "b-2", status: "flagged" },
      { id: "b-3", status: "published" },
    ],
    pins: [
      { id: "x1", catalogue_source: "pin_and_pop", created_at: hoursAgo(30) },
      { id: "x2", catalogue_source: "pin_and_pop", created_at: hoursAgo(10) },
      { id: "x3", catalogue_source: "pinhunt_import", created_at: hoursAgo(1) },
    ],
  };
}

const get = (token?: string) => {
  const r = request(app).get("/api/admin/pipeline/status");
  return token ? r.set("Authorization", `Bearer ${token}`) : r;
};

describe("GET /api/admin/pipeline/status", () => {
  beforeEach(() => {
    vi.stubEnv("SUPABASE_URL", "https://supabase.test");
    vi.stubEnv("SUPABASE_ANON_KEY", "anon");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service");
    vi.stubEnv("PINANDPOP_API_TOKEN", "t");
    state.db = createReviewDb(world());
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("rejects a missing or invalid token", async () => {
    expect((await get()).status).toBe(401);
    expect((await get("nope")).status).toBe(401);
  });

  it("rejects non-admins and plain admins", async () => {
    expect((await get("user-token")).status).toBe(403);
    expect((await get("admin-token")).status).toBe(403);
  });

  it("summarises the three parts for the App Creator", async () => {
    vi.stubEnv("BULK_IMAGE_MATCHER_ENABLED", "true");
    const res = await get("creator-token");
    expect(res.status).toBe(200);
    expect(res.body.sellerNightly).toMatchObject({ state: "ok", newPhotos24h: 2, failedPhotos24h: 1 });
    expect(res.body.sellerNightly.lastPhotoAt).toBeTruthy();
    expect(res.body.matchesWaiting).toBe(2);
    expect(res.body.pinAndPop).toMatchObject({ state: "ok", pins: 2, tokenConfigured: true });
    expect(res.body.pinAndPop.lastAddedAt).toBeTruthy();
  });

  it("flags Pin & Pop when no token is set", async () => {
    vi.stubEnv("PINANDPOP_API_TOKEN", "");
    const res = await get("creator-token");
    expect(res.body.pinAndPop.state).toBe("not_configured");
  });

  it("leaves a failing section null and still answers", async () => {
    state.db = createReviewDb(world(), { failTables: ["seller_photos"] });
    const res = await get("creator-token");
    expect(res.status).toBe(200);
    expect(res.body.sellerNightly).toBeNull();
    // The seller queue reads seller_photos too, so it is left out as well.
    expect(res.body.matchesWaiting).toBeNull();
    expect(res.body.pinAndPop).not.toBeNull();
  });
});

describe("nightlyState", () => {
  const now = Date.now();
  it("covers each state", () => {
    expect(nightlyState({ lastPhotoAt: null, newPhotos24h: 0, failedPhotos24h: 0 }, now)).toBe("never");
    expect(nightlyState({ lastPhotoAt: hoursAgo(2), newPhotos24h: 5, failedPhotos24h: 0 }, now)).toBe("ok");
    expect(nightlyState({ lastPhotoAt: hoursAgo(50), newPhotos24h: 0, failedPhotos24h: 0 }, now)).toBe("quiet");
    expect(nightlyState({ lastPhotoAt: hoursAgo(50), newPhotos24h: 0, failedPhotos24h: 3 }, now)).toBe("failed");
  });
});
