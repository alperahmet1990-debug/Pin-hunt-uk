import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Undo for a Yes (#1067): auth gate, input checks and HTTP shape.
// The service is mocked (services/bulkImages/unconfirm.test.ts covers its rules).
const state = vi.hoisted(() => ({
  isAppCreator: true,
  batch: { id: "B1" } as { id: string } | null,
  unconfirmItems: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "creator-1" } }, error: null }) },
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          single: async () => ({ data: { id: "creator-1", is_app_creator: state.isAppCreator }, error: null }),
          maybeSingle: async () => ({ data: table === "bulk_image_batches" ? state.batch : null, error: null }),
        }),
      }),
    }),
  }),
}));

vi.mock("../services/bulkImages/unconfirm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/bulkImages/unconfirm")>()),
  unconfirmItems: state.unconfirmItems,
}));

import app from "../app";

const ID = "0b9a3c5e-1f2d-4c3b-9a8e-7d6c5b4a3f21";
const ID2 = "1c8b2d4f-2e3d-4b5a-8f7e-6d5c4b3a2f10";
const post = (path: string, body: object = {}) =>
  request(app).post(`/api/admin/bulk-images${path}`).set("Authorization", "Bearer t").send(body);

describe("undo a Yes", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.isAppCreator = true;
    state.batch = { id: "B1" };
    state.unconfirmItems.mockReset();
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; });

  it("puts one photo back to be checked", async () => {
    state.unconfirmItems.mockResolvedValue({ undone: [{ id: ID, status: "suggested" }], unchanged: [], refused: [] });
    const res = await post(`/items/${ID}/unconfirm`);
    expect(res.status).toBe(200);
    expect(res.body.undone).toEqual([{ id: ID, status: "suggested" }]);
    expect(state.unconfirmItems).toHaveBeenCalledWith(expect.anything(), [ID]);
  });

  it("says why a published photo can't be undone (409), and 404 for an unknown one", async () => {
    state.unconfirmItems.mockResolvedValueOnce({ undone: [], unchanged: [], refused: [{ id: ID, status: "published" }] });
    const res = await post(`/items/${ID}/unconfirm`);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/published.*Take it down/);
    state.unconfirmItems.mockResolvedValueOnce({ undone: [], unchanged: [], refused: [{ id: ID, status: null }] });
    expect((await post(`/items/${ID}/unconfirm`)).status).toBe(404);
    expect((await post(`/items/not-an-id/unconfirm`)).status).toBe(404);
  });

  it("undoes several photos of one batch and reports each", async () => {
    const out = { undone: [{ id: ID, status: "suggested" }], unchanged: [], refused: [{ id: ID2, status: "published" }] };
    state.unconfirmItems.mockResolvedValue(out);
    const res = await post("/batches/B1/unconfirm", { itemIds: [ID, ID2] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual(out);
    expect(state.unconfirmItems).toHaveBeenCalledWith(expect.anything(), [ID, ID2], "B1");
  });

  it("refuses bad itemIds (400) and an unknown batch (404) before changing anything", async () => {
    for (const itemIds of [undefined, [], "x", [1], ["../x"]]) {
      expect((await post("/batches/B1/unconfirm", { itemIds })).status).toBe(400);
    }
    state.batch = null;
    expect((await post("/batches/B9/unconfirm", { itemIds: [ID] })).status).toBe(404);
    expect(state.unconfirmItems).not.toHaveBeenCalled();
  });

  it("is for the App Creator only", async () => {
    state.isAppCreator = false;
    expect((await post(`/items/${ID}/unconfirm`)).status).toBe(403);
    expect((await post("/batches/B1/unconfirm", { itemIds: [ID] })).status).toBe(403);
    expect(state.unconfirmItems).not.toHaveBeenCalled();
  });
});
