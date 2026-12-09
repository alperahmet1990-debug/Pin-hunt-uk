import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// POST/DELETE /api/push/tokens (#34). Supabase is mocked: no network.
const CALLER = "0a0a0a0a-1111-4222-8333-444455556666";
const TOKEN = "ExponentPushToken[abcdefghijklmnopqrstuv]";

type Op = { op: string; table: string; payload?: unknown; filters: Array<[string, string, unknown]>; options?: unknown };

const state = vi.hoisted(() => ({
  ops: [] as Op[],
  mine: [] as Array<{ id: string }>,
  failWrites: false,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: async (token: string) => token === "good-token"
        ? { data: { user: { id: CALLER } }, error: null }
        : { data: { user: null }, error: { status: 401, message: "invalid JWT" } },
    },
    from: (table: string) => {
      const op: Op = { op: "", table, filters: [] };
      const result = () => {
        state.ops.push(op);
        if (state.failWrites && op.op !== "select") return { data: null, error: { message: "db down" } };
        return { data: op.op === "select" ? state.mine : null, error: null };
      };
      const chain: Record<string, unknown> = {
        upsert: (payload: unknown, options: unknown) => { op.op = "upsert"; op.payload = payload; op.options = options; return Promise.resolve(result()); },
        select: () => { op.op = "select"; return chain; },
        delete: () => { op.op = "delete"; return chain; },
        eq: (c: string, v: unknown) => { op.filters.push(["eq", c, v]); return chain; },
        in: (c: string, v: unknown) => { op.filters.push(["in", c, v]); return chain; },
        order: () => chain,
        then: (resolve: (v: unknown) => unknown) => resolve(result()),
      };
      return chain;
    },
  }),
}));

import app from "../app";

describe("/api/push/tokens", () => {
  beforeAll(() => vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key"));
  afterAll(() => vi.unstubAllEnvs());
  beforeEach(() => {
    state.ops = [];
    state.mine = [];
    state.failWrites = false;
  });

  for (const method of ["post", "delete"] as const) {
    it(`${method.toUpperCase()}: 401 without a token, and with an invalid one; nothing written`, async () => {
      expect((await request(app)[method]("/api/push/tokens").send({ token: TOKEN, platform: "ios" })).status).toBe(401);
      expect((await request(app)[method]("/api/push/tokens").set("Authorization", "Bearer bad-token").send({ token: TOKEN, platform: "ios" })).status).toBe(401);
      expect(state.ops).toEqual([]);
    });
  }

  it("registers the device for the caller (moving the token if another account had it)", async () => {
    const res = await request(app).post("/api/push/tokens").set("Authorization", "Bearer good-token").send({ token: TOKEN, platform: "ios" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ registered: true });
    const upsert = state.ops.find((o) => o.op === "upsert")!;
    expect(upsert.table).toBe("push_tokens");
    expect(upsert.payload).toMatchObject({ user_id: CALLER, token: TOKEN, platform: "ios" });
    expect(upsert.options).toEqual({ onConflict: "token" });
  });

  it("the user id always comes from the session, never the body", async () => {
    await request(app).post("/api/push/tokens").set("Authorization", "Bearer good-token")
      .send({ token: TOKEN, platform: "android", user_id: "someone-else" });
    expect(state.ops.find((o) => o.op === "upsert")!.payload).toMatchObject({ user_id: CALLER });
  });

  it("keeps an account to 10 devices, dropping the least recently seen", async () => {
    state.mine = Array.from({ length: 12 }, (_, i) => ({ id: `t${i}` }));
    await request(app).post("/api/push/tokens").set("Authorization", "Bearer good-token").send({ token: TOKEN, platform: "ios" });
    const del = state.ops.find((o) => o.op === "delete")!;
    expect(del.filters).toEqual([["in", "id", ["t10", "t11"]]]);
  });

  it("refuses anything that isn't an Expo push token, or an unknown platform", async () => {
    const send = (body: object) => request(app).post("/api/push/tokens").set("Authorization", "Bearer good-token").send(body);
    expect((await send({ token: "abc", platform: "ios" })).status).toBe(400);
    expect((await send({ token: TOKEN, platform: "blackberry" })).status).toBe(400);
    expect((await send({ platform: "ios" })).status).toBe(400);
    expect(state.ops).toEqual([]);
  });

  it("removes only the caller's own token", async () => {
    const res = await request(app).delete("/api/push/tokens").set("Authorization", "Bearer good-token").send({ token: TOKEN });
    expect(res.status).toBe(200);
    expect(state.ops).toEqual([{ op: "delete", table: "push_tokens", filters: [["eq", "token", TOKEN], ["eq", "user_id", CALLER]] }]);
  });

  it("a database failure is a plain 500, with no details", async () => {
    state.failWrites = true;
    const res = await request(app).post("/api/push/tokens").set("Authorization", "Bearer good-token").send({ token: TOKEN, platform: "ios" });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain("db down");
  });
});
