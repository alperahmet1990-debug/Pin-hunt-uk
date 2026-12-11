import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// GET /api/pins/:pinId/asking-prices (#912). Supabase is mocked; the route
// must only read stored rows (no provider calls, no writes).

const sb = vi.hoisted(() => ({
  pin: { data: { id: "pin-uuid" } as unknown, error: null as unknown },
  listings: [] as Array<Record<string, unknown>>,
  listingsError: null as unknown,
  reads: [] as Array<{ key: string; table: string; filters: string[] }>,
  writes: 0,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, key: string) => ({
    auth: {
      getUser: async (token: string) => token === "good-token"
        ? { data: { user: { id: "user-1" } }, error: null }
        : { data: { user: null }, error: { message: "bad jwt" } },
    },
    from: (table: string) => {
      const read = { key, table, filters: [] as string[] };
      sb.reads.push(read);
      const write = () => { sb.writes++; return Promise.resolve({ error: null }); };
      const q: Record<string, unknown> = {
        select: (cols: string) => { read.filters.push(`select ${cols}`); return q; },
        or: (f: string) => { read.filters.push(`or ${f.replace(/gt\.[^,)]+/, "gt.now")}`); return q; },
        eq: (c: string, v: unknown) => { read.filters.push(`${c}=${v}`); return q; },
        in: (c: string, v: unknown[]) => { read.filters.push(`${c} in ${v.join(",")}`); return q; },
        gt: (c: string) => { read.filters.push(`${c}>now`); return q; },
        is: (c: string, v: unknown) => { read.filters.push(`${c} is ${v}`); return q; },
        order: () => q,
        limit: () => q,
        maybeSingle: async () => sb.pin,
        then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: sb.listings, error: sb.listingsError }).then(ok),
        insert: write, upsert: write, update: write, delete: write,
      };
      return q;
    },
  }),
}));

import app from "../app";
import { resetAskingClientForTests } from "./market-valuations";

const future = new Date(Date.now() + 7 * 864e5).toISOString();
const listing = (price: number, source = "ebay_browse:ebay_gb_active", currency = "GBP") => ({
  source_id: source, price, currency, price_kind: "active", accepted: true, expires_at: future,
  last_seen_at: "2026-12-05T10:00:00Z", end_state: "active", ended_at: null,
});

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
  vi.stubEnv("MARKET_VALUATION_V2_ENABLED", "false");
  // On for the behaviour tests; the flag's own tests are at the end.
  vi.stubEnv("MARKET_ASKING_RANGE_ENABLED", "true");
  vi.stubEnv("MARKET_SOURCES_DISABLED_DISPLAY", "");
  resetAskingClientForTests();
  sb.pin = { data: { id: "pin-uuid" }, error: null };
  sb.listings = [];
  sb.listingsError = null;
  sb.reads = [];
  sb.writes = 0;
});
afterEach(() => vi.unstubAllEnvs());

const get = (pin = "PHUK-1", token = "good-token") => request(app).get(`/api/pins/${pin}/asking-prices`).set("Authorization", `Bearer ${token}`);

describe("GET /api/pins/:pinId/asking-prices", () => {
  it("needs a signed-in user", async () => {
    expect((await request(app).get("/api/pins/PHUK-1/asking-prices")).status).toBe(401);
    expect((await get("PHUK-1", "bad")).status).toBe(401);
  });

  it("returns per-market asking ranges, labelled as asking, even with the v2 sold values off", async () => {
    sb.listings = [listing(8), listing(10), listing(12), listing(14), listing(20, "ebay_browse:ebay_us_active", "USD")];
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      pinId: "PHUK-1",
      asking: [{ kind: "asking", market: "UK", currency: "GBP", sourceId: "ebay_browse:ebay_gb_active", sourceIds: ["ebay_browse:ebay_gb_active"], sources: [{ sourceId: "ebay_browse:ebay_gb_active", marketplace: "ebay", label: "Listed on eBay UK", count: 4 }], low: 8, median: 11, high: 14, count: 4, latestSeenDate: "2026-12-05" }],
    });
    expect(JSON.stringify(res.body)).not.toMatch(/fair|sold|value/i);
  });

  it("returns an empty list with fewer than 4 listings", async () => {
    sb.listings = [listing(8), listing(10), listing(12)];
    expect((await get()).body.asking).toEqual([]);
  });

  it("finds the pin as the caller sees it, then reads only stored active eBay rows with the service role", async () => {
    sb.listings = [listing(8)];
    await get();
    const pinRead = sb.reads.find((r) => r.table === "pins")!;
    const listingRead = sb.reads.find((r) => r.table === "market_listings")!;
    expect(pinRead.key).toBe("anon-key");
    expect(listingRead.key).toBe("service-key");
    expect(listingRead.filters).toEqual(expect.arrayContaining([
      "pin_id=pin-uuid", "source_id in ebay_browse:ebay_gb_active,ebay_browse:ebay_us_active",
      "price_kind=active", "accepted=true", "expires_at>now", "ended_at is null",
    ]));
    expect(sb.writes).toBe(0);
  });

  it("makes no provider calls", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    sb.listings = [listing(8), listing(9), listing(10), listing(11)];
    await get();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("404s for a pin the caller can't see or a bad id; 500 on a read failure", async () => {
    sb.pin = { data: null, error: null };
    expect((await get()).status).toBe(404);
    expect((await get("bad id!")).status).toBe(404);
    sb.pin = { data: { id: "pin-uuid" }, error: null };
    sb.listingsError = { message: "boom" };
    expect((await get()).status).toBe(500);
  });

  it("503 without the service role", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    resetAskingClientForTests();
    expect((await get()).status).toBe(503);
  });
});

// Pending licence clarification (11 Dec 2026): MARKET_ASKING_RANGE_ENABLED,
// default off, and the 'display' source control.
describe("asking range flag and display controls", () => {
  const four = () => [listing(8), listing(10), listing(12), listing(14)];

  it("off by default: 200 with an empty list, and nothing is read", async () => {
    delete process.env.MARKET_ASKING_RANGE_ENABLED;
    sb.listings = four();
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pinId: "PHUK-1", asking: [] });
    expect(sb.reads).toEqual([]);
  });

  it("only the exact string \"true\" turns it on", async () => {
    sb.listings = four();
    for (const v of ["", "1", "TRUE", "yes", " true"]) {
      vi.stubEnv("MARKET_ASKING_RANGE_ENABLED", v);
      expect((await get()).body.asking).toEqual([]);
    }
    vi.stubEnv("MARKET_ASKING_RANGE_ENABLED", "true");
    expect((await get()).body.asking).toHaveLength(1);
  });

  it("off still needs a signed-in user and a valid id", async () => {
    vi.stubEnv("MARKET_ASKING_RANGE_ENABLED", "");
    expect((await request(app).get("/api/pins/PHUK-1/asking-prices")).status).toBe(401);
    expect((await get("bad id!")).status).toBe(404);
  });

  it("off answers without the service role too (no 503 the app would treat as an error)", async () => {
    vi.stubEnv("MARKET_ASKING_RANGE_ENABLED", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    resetAskingClientForTests();
    expect((await get()).status).toBe(200);
  });

  it("on: a display-disabled source is left out and not read", async () => {
    vi.stubEnv("MARKET_SOURCES_DISABLED_DISPLAY", "ebay_browse:ebay_gb_active");
    const us = (p: number) => listing(p, "ebay_browse:ebay_us_active", "USD");
    sb.listings = [...four(), us(20), us(22), us(24), us(30)];
    const res = await get();
    expect(res.body.asking.map((r: { market: string }) => r.market)).toEqual(["US"]);
    const listingRead = sb.reads.find((r) => r.table === "market_listings")!;
    expect(listingRead.filters).toContain("source_id in ebay_browse:ebay_us_active");
  });

  it("on: a provider prefix hides every eBay Browse range, with no listing read", async () => {
    vi.stubEnv("MARKET_SOURCES_DISABLED_DISPLAY", "ebay_browse:*");
    sb.listings = four();
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.asking).toEqual([]);
    expect(sb.reads.some((r) => r.table === "market_listings")).toBe(false);
  });
});

// Source attribution (RIGHTS.md §1a) and the raw-listing flag (§2/§3):
// labels and counts always; listings with original links only with
// MARKET_COMPS_PUBLIC_ENABLED exactly "true".
describe("asking sources: labels always, original listing links behind the raw-listing flag", () => {
  const sg = (source: string, price: number, currency: string, url: string) => ({
    source_id: source, external_id: `${source}-${price}`, title: "Hatbox Ghost pin", price, currency, price_kind: "active", accepted: true,
    expires_at: null, last_seen_at: "2026-12-09T10:00:00Z", end_state: "active", ended_at: null, listing_url: url,
  });
  const rows = () => [
    sg("soldgraph:ebay_gb_active", 10, "GBP", "https://www.ebay.co.uk/itm/111?var=1"),
    sg("soldgraph:ebay_gb_active", 12, "GBP", "https://www.ebay.co.uk/itm/222"),
    sg("soldgraph:vinted_gb_active", 11, "GBP", "https://www.vinted.co.uk/items/333-pin"),
    sg("soldgraph:vinted_gb_active", 15, "GBP", "https://www.vinted.co.uk/items/444-pin"),
  ];
  beforeEach(() => {
    vi.stubEnv("MARKET_SOURCES_ENABLED_ACTIVE", "soldgraph:ebay_gb_active,soldgraph:vinted_gb_active");
    vi.stubEnv("MARKET_ASKING_SOURCES", "soldgraph:ebay_gb_active,soldgraph:vinted_gb_active");
    vi.stubEnv("MARKET_ASKING_ESTIMATE_MARKETS", "UK");
  });

  it("flag off: ranges and estimates name each source with counts; no listings, no links, and links are not read", async () => {
    vi.stubEnv("MARKET_COMPS_PUBLIC_ENABLED", "false");
    sb.listings = rows();
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.asking[0].sources.map((s: { label: string; count: number }) => [s.label, s.count])).toEqual([["Listed on eBay UK", 2], ["Listed on Vinted UK", 2]]);
    expect(res.body.estimates[0]).toMatchObject({ market: "UK", basis: "asking_estimate", nSupporting: 4 });
    expect(res.body.estimates[0].evidenceSources.map((s: { label: string }) => s.label)).toEqual(["Listed on eBay UK", "Listed on Vinted UK"]);
    expect(res.body.asking[0]).not.toHaveProperty("listings");
    expect(res.body.estimates[0]).not.toHaveProperty("listings");
    expect(JSON.stringify(res.body)).not.toMatch(/https?:|Hatbox/);
    for (const r of sb.reads.filter((x) => x.table === "market_listings")) expect(r.filters.join(" ")).not.toMatch(/listing_url/);
  });

  it("flag on: supporting listings with the source label and a link to the original listing (path only)", async () => {
    vi.stubEnv("MARKET_COMPS_PUBLIC_ENABLED", "true");
    sb.listings = rows();
    const res = await get();
    expect(res.status).toBe(200);
    const links = (xs: Array<{ label: string; link: string | null }>) => xs.map((l) => [l.label, l.link]);
    expect(links(res.body.asking[0].listings)).toEqual([
      ["Listed on eBay UK", "https://www.ebay.co.uk/itm/111"],
      ["Listed on Vinted UK", "https://www.vinted.co.uk/items/333-pin"],
      ["Listed on eBay UK", "https://www.ebay.co.uk/itm/222"],
      ["Listed on Vinted UK", "https://www.vinted.co.uk/items/444-pin"],
    ]);
    expect(links(res.body.estimates[0].listings)).toHaveLength(4);
    expect(JSON.stringify(res.body)).not.toMatch(/Hatbox|seller|title/i);
    for (const r of sb.reads.filter((x) => x.table === "market_listings")) expect(r.filters.join(" ")).toMatch(/listing_url/);
  });

  it("the raw-listing flag never turns the asking range on by itself", async () => {
    vi.stubEnv("MARKET_COMPS_PUBLIC_ENABLED", "true");
    vi.stubEnv("MARKET_ASKING_RANGE_ENABLED", "");
    sb.listings = rows();
    const res = await get();
    expect(res.body).toEqual({ pinId: "PHUK-1", asking: [] });
    expect(sb.reads.some((r) => r.table === "market_listings")).toBe(false);
  });
});
