import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Small photo copies (#40): GET /admin/catalogue-thumbs and POST .../run.
// Auth and the backfill service are mocked (catalogueThumbs.test.ts covers the service).
const state = vi.hoisted(() => ({
  isAppCreator: true,
  running: false,
  starts: 0,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "creator-1" } }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ single: async () => ({ data: { is_app_creator: state.isAppCreator }, error: null }) }) }) }),
  }),
}));

vi.mock("../services/catalogueThumbsBackfill", () => {
  const status = () => ({ running: state.running, total: state.running ? 40 : null, checked: 0, made: 0, skipped: 0, failed: 0, startedAt: null, finishedAt: null, error: null });
  return {
    backfillStatus: status,
    countCataloguePhotos: async () => 1234,
    startBackfill: () => {
      if (state.running) return { started: false, status: status() };
      state.starts += 1;
      state.running = true;
      return { started: true, status: status() };
    },
  };
});

import app from "../app";

const get = () => request(app).get("/api/admin/catalogue-thumbs").set("Authorization", "Bearer t");
const run = () => request(app).post("/api/admin/catalogue-thumbs/run").set("Authorization", "Bearer t");

describe("catalogue thumbs routes", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    state.isAppCreator = true;
    state.running = false;
    state.starts = 0;
  });

  it("App Creator only", async () => {
    expect((await request(app).get("/api/admin/catalogue-thumbs")).status).toBe(401);
    state.isAppCreator = false;
    expect((await get()).status).toBe(403);
    expect((await run()).status).toBe(403);
    expect(state.starts).toBe(0);
  });

  it("reports how many photos there are and the last run", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ photos: 1234, status: { running: false } });
  });

  it("starts one run; asking again while it runs doesn't start another", async () => {
    const first = await run();
    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({ started: true, status: { running: true } });
    const second = await run();
    expect(second.status).toBe(200);
    expect(second.body.started).toBe(false);
    expect(state.starts).toBe(1);
    // While running, the count is the run's own.
    expect((await get()).body.photos).toBe(40);
  });
});
