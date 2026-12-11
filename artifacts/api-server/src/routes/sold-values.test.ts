import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// POST /api/pins/sold-values (#915): one batched read for a list of pin tiles.

const sb = vi.hoisted(() => ({
  pins: [] as Array<{ id: string; pinhunt_id: string }>,
  rows: [] as Array<Record<string, unknown>>,
  rowsError: null as unknown,
  reads: [] as Array<{ table: string; filters: string[] }>,
  writes: 0,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: async (token: string) => token === "good-token"
        ? { data: { user: { id: "user-1" } }, error: null }
        : { data: { user: null }, error: { message: "bad jwt" } },
    },
    from: (table: string) => {
      const read = { table, filters: [] as string[] };
      sb.reads.push(read);
      const write = () => { sb.writes++; return Promise.resolve({ error: null }); };
      const q: Record<string, unknown> = {
        select: () => q,
        in: (c: string, v: unknown[]) => { read.filters.push(`${c} in ${v.join(",")}`); return q; },
        eq: (c: string, v: unknown) => { read.filters.push(`${c}=${v}`); return q; },
        then: (ok: (r: unknown) => unknown) => Promise.resolve(table === "pins"
          ? { data: sb.pins.filter(p => read.filters.some(f => f.includes(p.pinhunt_id))), error: null }
          : { data: sb.rows, error: sb.rowsError }).then(ok),
        insert: write, upsert: write, update: write, delete: write,
      };
      return q;
    },
  }),
}));

import app from "../app";
import { resetSoldValuesLimitForTests, SOLD_VALUES_PER_MINUTE } from "./market-valuations";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const U3 = "33333333-3333-4333-8333-333333333333";
const row = (pin_id: string, over: Record<string, unknown> = {}) => ({
  pin_id, market: "UK", currency: "GBP", low: 8, fair: "12.40", high: 15, sold_count: 6, active_count: 0,
  confidence_score: 70, confidence_band: "high", sources: [], method_version: "v2.1",
  calculated_at: "2026-12-01T00:00:00Z", expires_at: "2099-01-01T00:00:00Z", ...over,
});

const post = (body: unknown, token: string | null = "good-token") => {
  const r = request(app).post("/api/pins/sold-values").send(body as object);
  return token ? r.set("Authorization", `Bearer ${token}`) : r;
};

beforeEach(() => {
  vi.stubEnv("MARKET_VALUATION_V2_ENABLED", "true");
  vi.stubEnv("MARKET_VALUATION_PUBLISHED_MARKETS", "UK,US");
  vi.stubEnv("SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon");
  sb.pins = [{ id: U1, pinhunt_id: "PHUK-1" }, { id: U2, pinhunt_id: "PHUK-2" }, { id: U3, pinhunt_id: "PHUK-3" }];
  sb.rows = [];
  sb.rowsError = null;
  sb.reads = [];
  sb.writes = 0;
  resetSoldValuesLimitForTests();
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/pins/sold-values", () => {
  it("needs a signed-in user and the v2 flag", async () => {
    expect((await post({ pinIds: ["PHUK-1"], market: "UK" }, null)).status).toBe(401);
    vi.stubEnv("MARKET_VALUATION_V2_ENABLED", "false");
    expect((await post({ pinIds: ["PHUK-1"], market: "UK" })).status).toBe(404);
  });

  it("limits each user to SOLD_VALUES_PER_MINUTE requests a minute", async () => {
    for (let i = 0; i < SOLD_VALUES_PER_MINUTE; i++) expect((await post({ pinIds: ["PHUK-1"], market: "UK" })).status).toBe(200);
    const res = await post({ pinIds: ["PHUK-1"], market: "UK" });
    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: "too_many_requests" });
  });

  it("rejects a bad market, no ids, too many ids or a bad id", async () => {
    expect((await post({ pinIds: ["PHUK-1"], market: "FR" })).status).toBe(400);
    expect((await post({ pinIds: [], market: "UK" })).status).toBe(400);
    expect((await post({ pinIds: Array.from({ length: 101 }, (_, i) => `P-${i}`), market: "UK" })).status).toBe(400);
    expect((await post({ pinIds: ["bad id!"], market: "UK" })).status).toBe(400);
  });

  it("returns sold values by public id in one read per table, and nothing for pins without one", async () => {
    sb.rows = [
      row(U1),
      row(U2, { sold_count: 0, fair: 10 }),          // asking-only: not a sold value
      row(U3, { method_version: "v2.0" }),             // not region-verified
    ];
    const res = await post({ pinIds: ["PHUK-1", "PHUK-2", "PHUK-3", "PHUK-9"], market: "UK" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ market: "UK", values: { "PHUK-1": { currency: "GBP", fair: 12.4, soldCount: 6 } } });
    expect(sb.reads.map(r => r.table)).toEqual(["pins", "market_valuations"]);
    expect(sb.reads[1].filters).toEqual(expect.arrayContaining(["market=UK"]));
    expect(sb.writes).toBe(0);
  });

  it("MARKET_VALUATION_MIN_BAND leaves out values below it (#914)", async () => {
    sb.rows = [row(U1), row(U2, { confidence_band: "medium" }), row(U3, { confidence_band: "low", sold_count: 1 })];
    const ids = { pinIds: ["PHUK-1", "PHUK-2", "PHUK-3"], market: "UK" };
    expect(Object.keys((await post(ids)).body.values)).toEqual(["PHUK-1", "PHUK-2", "PHUK-3"]);
    vi.stubEnv("MARKET_VALUATION_MIN_BAND", "medium");
    resetSoldValuesLimitForTests();
    expect(Object.keys((await post(ids)).body.values)).toEqual(["PHUK-1", "PHUK-2"]);
  });

  it("leaves out values built from a valuation-disabled source (pending licence clarification)", async () => {
    sb.rows = [row(U1), row(U2, { sources: [{ source_id: "ebay_browse:ebay_gb_active", count: 4, latest_date: "2026-12-04" }] })];
    const ids = { pinIds: ["PHUK-1", "PHUK-2"], market: "UK" };
    expect(Object.keys((await post(ids)).body.values)).toEqual(["PHUK-1", "PHUK-2"]);
    vi.stubEnv("MARKET_SOURCES_DISABLED_VALUATION", "ebay_browse:ebay_gb_active");
    resetSoldValuesLimitForTests();
    expect(Object.keys((await post(ids)).body.values)).toEqual(["PHUK-1"]);
  });

  it("ignores another market's rows", async () => {
    sb.rows = [row(U1, { market: "US", currency: "USD" })];
    expect((await post({ pinIds: ["PHUK-1"], market: "UK" })).body.values).toEqual({});
  });

  it("returns nothing for an unpublished market without reading values", async () => {
    vi.stubEnv("MARKET_VALUATION_PUBLISHED_MARKETS", "UK");
    const res = await post({ pinIds: ["PHUK-1"], market: "US" });
    expect(res.body).toEqual({ market: "US", values: {} });
    expect(sb.reads).toEqual([]);
  });

  it("500 when the read fails; empty when the table isn't there yet", async () => {
    sb.rowsError = { code: "XX000" };
    expect((await post({ pinIds: ["PHUK-1"], market: "UK" })).status).toBe(500);
    sb.rowsError = { code: "42P01" };
    expect((await post({ pinIds: ["PHUK-1"], market: "UK" })).body.values).toEqual({});
  });
});
