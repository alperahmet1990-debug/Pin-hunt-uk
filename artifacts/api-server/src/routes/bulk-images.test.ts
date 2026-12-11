import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Gates for the bulk image matcher routes. All upstreams are mocked.
const state = vi.hoisted(() => ({ isAppCreator: true, inserted: [] as unknown[], pageCalls: [] as unknown[], items: [] as Array<Record<string, unknown>>, catalogue: [] as string[], wordSearches: [] as string[] }));

vi.mock("@workspace/pin-repository", async (importOriginal) => {
  const real = await importOriginal<typeof import("@workspace/pin-repository")>();
  const pin = (id: string) => ({ id, title: `Pin ${id}`, collection: "Beauty and the Beast", brand: "Disney", characters: ["Lumiere"], categories: [], imageUrl: undefined });
  return {
    ...real,
    createSupabasePinRepository: () => ({
      searchPinsPage: async (q: string, f: unknown) => { state.pageCalls.push({ q, f }); return { pins: [pin("PHUK-10000001"), pin("PHUK-10000002")], total: 45 }; },
      searchPins: async (q: string) => { state.wordSearches.push(q); return [pin("PHUK-10000003")]; },
      getPinByPinhuntId: async (id: string) => pin(id),
      getPinsByIds: async (ids: string[]) => ids.filter((id) => state.catalogue.includes(id)).map(pin),
    }),
    createSupabaseUserRepository: () => ({ getPinAndPopReferences: async () => ({}) }),
  };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "creator-1" } }, error: null }) },
    from: (table: string) => table === "bulk_image_items" ? itemsTable() : ({
      select: () => ({
        eq: () => ({
          // Pin & Pop link lookups (services/pinAndPopIdSearch.ts): no linked pins here.
          limit: async () => ({ data: [], error: null }),
          eq: () => ({ limit: async () => ({ data: [], error: null }) }),
          single: async () => ({ data: { is_app_creator: state.isAppCreator }, error: null }),
          maybeSingle: async () => ({ data: table === "bulk_image_batches" ? { id: "B", status: "open" } : null, error: null }),
        }),
        in: async () => ({ data: [], error: null }),
      }),
      insert: (row: unknown) => {
        state.inserted.push({ table, row });
        return { select: () => ({ single: async () => ({ data: { id: "batch-1", ...(row as object) }, error: null }) }) };
      },
    }),
  }),
}));

/** Just enough of bulk_image_items for "Match again": load one, conditional update. */
function itemsTable() {
  const filters: Array<[string, unknown]> = [];
  const inFilters: Array<[string, unknown[]]> = [];
  let patch: Record<string, unknown> | null = null;
  const rows = () => state.items.filter((r) => filters.every(([k, v]) => r[k] === v) && inFilters.every(([k, vs]) => vs.includes(r[k])));
  const q = {
    select: () => q,
    update: (p: Record<string, unknown>) => { patch = p; return q; },
    eq: (k: string, v: unknown) => { filters.push([k, v]); return q; },
    in: (k: string, vs: unknown[]) => { inFilters.push([k, vs]); return q; },
    order: () => q,
    limit: () => q,
    // A copy, as a real database returns: later writes to the row don't reach what was read.
    maybeSingle: async () => ({ data: rows()[0] ? { ...rows()[0] } : null, error: null }),
    then: (resolve: (v: unknown) => void) => {
      const hit = rows();
      if (patch) for (const r of hit) Object.assign(r, patch);
      resolve({ data: patch ? hit.map((r) => ({ id: r.id })) : hit, error: null });
    },
  };
  return q;
}

import app from "../app";
import { parsePinAndPopRef, summarise } from "./bulk-images";

const create = (body: Record<string, unknown>) =>
  request(app).post("/api/admin/bulk-images/batches").set("Authorization", "Bearer t").send(body);

const valid = { title: "Paris haul", supplierName: "PinHunt team", permissionBasis: "own_photos", permissionPublicDisplay: true };

describe("bulk image matcher routes", () => {
  beforeEach(() => {
    process.env.SUPABASE_URL = "https://x.supabase.co";
    process.env.SUPABASE_ANON_KEY = "anon";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
    process.env.BULK_IMAGE_MATCHER_ENABLED = "true";
    state.isAppCreator = true;
    state.inserted = [];
    state.pageCalls = [];
    state.catalogue = [];
    state.wordSearches = [];
  });
  afterEach(() => { delete process.env.BULK_IMAGE_MATCHER_ENABLED; delete process.env.BULK_AUTOMATION_ENABLED; });

  it("is off (404) unless explicitly enabled", async () => {
    delete process.env.BULK_IMAGE_MATCHER_ENABLED;
    expect((await create(valid)).status).toBe(404);
  });

  it("is App Creator only", async () => {
    state.isAppCreator = false;
    expect((await create(valid)).status).toBe(403);
    expect((await request(app).get("/api/admin/bulk-images/batches")).status).toBe(401);
  });

  it("requires the supplier and permission basis before a batch exists", async () => {
    expect((await create({ ...valid, supplierName: "" })).status).toBe(400);
    expect((await create({ ...valid, permissionBasis: "found_online" })).status).toBe(400);
    const res = await create(valid);
    expect(res.status).toBe(201);
    expect(state.inserted[0]).toMatchObject({
      table: "bulk_image_batches",
      row: { supplier_name: "PinHunt team", permission_basis: "own_photos", permission_public_display: true, permission_recorded_by: "creator-1" },
    });
  });

  it("stores the batch's set, cleaned, when one is given", async () => {
    await create({ ...valid, sets: "  Beauty and the Beast , beauty and the beast" });
    expect(state.inserted[0]).toMatchObject({ row: { stats: { setHints: ["Beauty and the Beast"] } } });
    await create(valid);
    expect((state.inserted[1] as { row: Record<string, unknown> }).row.stats).toBeUndefined();
  });

  it("browses a set 30 at a time, narrowed by the search box, and says when there are more", async () => {
    const res = await request(app).get("/api/admin/bulk-images/search").query({ set: "Beauty and the Beast", q: "lum", offset: 30 }).set("Authorization", "Bearer t");
    expect(res.status).toBe(200);
    expect(state.pageCalls).toEqual([{ q: "lum", f: { status: "active", collection: "Beauty and the Beast", limit: 30, offset: 30 } }]);
    expect(res.body).toMatchObject({ total: 45, more: true });
    expect(res.body.results.map((r: { pinhuntId: string }) => r.pinhuntId)).toEqual(["PHUK-10000001", "PHUK-10000002"]);
    // Without a set: the plain search, as before.
    const plain = await request(app).get("/api/admin/bulk-images/search").query({ q: "lumiere" }).set("Authorization", "Bearer t");
    expect(plain.body).toMatchObject({ more: false, results: [{ pinhuntId: "PHUK-10000003" }] });
  });

  it("finds a pin by its Pin & Pop id: just the number, a named id, or a pasted page", async () => {
    const search = (q: string) => request(app).get("/api/admin/bulk-images/search").query({ q }).set("Authorization", "Bearer t");
    state.catalogue = ["PHUK-10102829"];

    // Just the number: that pin first, then the word search (numbers are in some titles).
    const bare = await search("102829");
    expect(bare.status).toBe(200);
    expect(bare.body.results.map((r: { pinhuntId: string }) => r.pinhuntId)).toEqual(["PHUK-10102829", "PHUK-10000003"]);
    expect(bare.body.pinAndPopLink).toEqual({ id: "102829", found: true, pageUrl: "https://pinandpop.com/pins/102829" });
    expect(state.wordSearches).toEqual(["102829"]);

    // Named or pasted: that pin only.
    for (const q of ["P&P 102829", "Pin & Pop #102829", "https://pinandpop.com/pins/102829"]) {
      const res = await search(q);
      expect(res.body.results.map((r: { pinhuntId: string }) => r.pinhuntId)).toEqual(["PHUK-10102829"]);
      expect(res.body.pinAndPopLink).toMatchObject({ id: "102829", found: true });
    }
    expect(state.wordSearches).toEqual(["102829"]);
    // "#102829" is just the number too.
    expect((await search("#102829")).body.results[0]).toMatchObject({ pinhuntId: "PHUK-10102829" });

    // A named id with no pin says so; a number with no pin is just words, no Pin & Pop claim.
    expect((await search("P&P 555")).body).toMatchObject({ results: [], pinAndPopLink: { id: "555", found: false } });
    const words = await search("#1783");
    expect(words.body.results.map((r: { pinhuntId: string }) => r.pinhuntId)).toEqual(["PHUK-10000003"]);
    expect(words.body.pinAndPopLink).toBeUndefined();
  });

  it("still finds a pin by its PinHunt id, and searches a number inside a set as words", async () => {
    state.catalogue = ["PHUK-00000042"];
    const res = await request(app).get("/api/admin/bulk-images/search").query({ q: "PHUK-00000042" }).set("Authorization", "Bearer t");
    expect(res.body.results.map((r: { pinhuntId: string }) => r.pinhuntId)).toEqual(["PHUK-00000042"]);
    expect(res.body.pinAndPopLink).toBeUndefined();
    await request(app).get("/api/admin/bulk-images/search").query({ set: "Beauty and the Beast", q: "12" }).set("Authorization", "Bearer t");
    expect(state.pageCalls).toEqual([{ q: "12", f: { status: "active", collection: "Beauty and the Beast", limit: 30, offset: 0 } }]);
    // …but a pasted Pin & Pop page or named id inside a set still finds that pin, as before.
    state.catalogue = ["PHUK-10102829"];
    for (const q of ["https://pinandpop.com/pins/102829", "P&P 102829"]) {
      const inSet = await request(app).get("/api/admin/bulk-images/search").query({ set: "Beauty and the Beast", q }).set("Authorization", "Bearer t");
      expect(inSet.body.results.map((r: { pinhuntId: string }) => r.pinhuntId)).toEqual(["PHUK-10102829"]);
      expect(inSet.body.pinAndPopLink).toMatchObject({ id: "102829", found: true });
    }
    expect(state.pageCalls).toHaveLength(1);
  });

  it("Match again sends an undecided photo back to be matched, and refuses confirmed or busy ones", async () => {
    state.items = [
      { id: "u1", batch_id: "B", status: "unmatched", match_attempts: 1, error: null },
      { id: "c1", batch_id: "B", status: "confirmed", match_attempts: 1 },
      { id: "m1", batch_id: "B", status: "matching", match_attempts: 1 },
    ];
    const again = (id: string) => request(app).post(`/api/admin/bulk-images/items/${id}/rematch`).set("Authorization", "Bearer t");
    const res = await again("u1");
    expect(res.status).toBe(200);
    expect(state.items[0]).toMatchObject({ status: "uploaded", match_attempts: 0 });
    expect((await again("c1")).status).toBe(409);
    expect(state.items[1].status).toBe("confirmed");
    expect((await again("m1")).body.error).toMatch(/already being matched/);
    expect((await again("nope")).status).toBe(404);
  });

  it("Use anyway waives the size check only for a size-check failure, and only on an unchanged row", async () => {
    state.items = [
      { id: "s1", batch_id: "B", status: "failed", failed_stage: "clean", error: "Photo too small: …", description: { box: [0, 0, 1, 1] }, updated_at: "t1" },
      { id: "m1", batch_id: "B", status: "failed", failed_stage: "match", error: "x", description: null, updated_at: "t1" },
      { id: "r1", batch_id: "B", status: "failed", failed_stage: "clean", error: "timeout", description: null, updated_at: "t1" },
    ];
    const retry = (id: string, body: Record<string, unknown> = {}) =>
      request(app).post(`/api/admin/bulk-images/items/${id}/retry`).set("Authorization", "Bearer t").send(body);
    expect((await retry("s1", { allowSmall: true })).body.status).toBe("confirmed");
    expect(state.items[0]).toMatchObject({
      status: "confirmed", error: null,
      description: { box: [0, 0, 1, 1], allowSmallPhoto: true, allowSmallBy: "creator-1" },
    });
    expect(typeof (state.items[0].description as { allowSmallAt?: unknown }).allowSmallAt).toBe("string");
    // Another failure: retried as usual, the size check stays on.
    await retry("m1", { allowSmall: true });
    expect(state.items[1]).toMatchObject({ status: "uploaded", description: null });
    await retry("r1", { allowSmall: true });
    expect(state.items[2]).toMatchObject({ status: "confirmed", description: null });
  });

  it("Use anyway refuses (409) when the photo changed after it was read", async () => {
    const row = { id: "s2", batch_id: "B", status: "failed", failed_stage: "clean", error: "Photo too small: …", description: null, updated_at: "t1" };
    state.items = [row];
    // Changed between the read and the conditional write (e.g. an admin crop elsewhere):
    // the route's copy holds t1 (first read), the stored row is t2 from then on.
    let reads = 0;
    Object.defineProperty(row, "updated_at", { get: () => (reads++ === 0 ? "t1" : "t2"), enumerable: true, configurable: true });
    const res = await request(app).post("/api/admin/bulk-images/items/s2/retry").set("Authorization", "Bearer t").send({ allowSmall: true });
    expect(res.status).toBe(409);
    expect(state.items[0]).toMatchObject({ status: "failed", description: null });
  });

  it("Use anyway refuses (409) with a clear message when the row has no updated_at", async () => {
    state.items = [{ id: "s3", batch_id: "B", status: "failed", failed_stage: "clean", error: "Photo too small: …", description: null }];
    const res = await request(app).post("/api/admin/bulk-images/items/s3/retry").set("Authorization", "Bearer t").send({ allowSmall: true });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no change time/);
    expect(state.items[0]).toMatchObject({ status: "failed", description: null });
  });

  it("Confirm confident confirms only the photos sent, never the batch's other confident ones", async () => {
    process.env.BULK_AUTOMATION_ENABLED = "true"; // paused by default (bulk-images.review.test.ts)
    const confident = { batch_id: "B", status: "suggested", match_band: "confident", match_verified: true, cleaned_path: null, description: null, candidates: [{ pinhuntId: "PHUK-10000001" }] };
    state.items = [
      { id: "a", ...confident },
      { id: "b", ...confident },
      { id: "g", ...confident, description: { pinCount: 3 } },
      { id: "x", ...confident, batch_id: "OTHER" },
    ];
    const res = await request(app).post("/api/admin/bulk-images/batches/B/confirm-confident")
      .set("Authorization", "Bearer t").send({ itemIds: ["a", "g", "x"] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ confirmed: 1, left: 1 });
    expect(state.items.map((r) => [r.id, r.status])).toEqual([["a", "confirmed"], ["b", "suggested"], ["g", "suggested"], ["x", "suggested"]]);
    expect(state.items[0]).toMatchObject({ matched_pinhunt_id: "PHUK-10000001", confirmed_by: "creator-1" });
  });

  it("skips a photo file already uploaded to an earlier batch, so it isn't matched twice", async () => {
    const sha = "a".repeat(64);
    state.items = [{ id: "old", batch_id: "A", status: "published", original_sha256: sha, bulk_image_batches: { title: "Traders" } }];
    const upload = (sourceSha256: string) => request(app).post("/api/admin/bulk-images/batches/B/items")
      .set("Authorization", "Bearer t").send({ imageBase64: Buffer.from("not an image").toString("base64"), filename: "pin.jpg", sourceSha256 });
    const again = await upload(sha);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ duplicate: true, earlierBatch: { id: "A", title: "Traders" } });
    expect(state.items).toHaveLength(1);
    // A file never seen before goes on to be read (and this one isn't an image).
    expect((await upload("b".repeat(64))).status).toBe(400);
  });

  it("Stop matching skips only the batch's photos still waiting to be matched", async () => {
    state.items = [
      { id: "w1", batch_id: "B", status: "uploaded" },
      { id: "w2", batch_id: "B", status: "uploaded" },
      { id: "now", batch_id: "B", status: "matching" },
      { id: "s1", batch_id: "B", status: "suggested" },
      { id: "c1", batch_id: "B", status: "confirmed" },
      { id: "other", batch_id: "C", status: "uploaded" },
    ];
    const res = await request(app).post("/api/admin/bulk-images/batches/B/stop-matching").set("Authorization", "Bearer t");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ stopped: 2 });
    expect(state.items.map((r) => [r.id, r.status])).toEqual([
      ["w1", "skipped"], ["w2", "skipped"], ["now", "matching"], ["s1", "suggested"], ["c1", "confirmed"], ["other", "uploaded"],
    ]);
  });

  it("a Yes on a photo sent back to be matched says so (code rematching), not a bare status", async () => {
    state.items = [{ id: "r1", batch_id: "B", status: "uploaded" }, { id: "p1", batch_id: "B", status: "published" }];
    const yes = (id: string) => request(app).post(`/api/admin/bulk-images/items/${id}/confirm`).set("Authorization", "Bearer t").send({ pinhuntId: "PHUK-10000001" });
    const busy = await yes("r1");
    expect(busy.status).toBe(409);
    expect(busy.body).toMatchObject({ code: "rematching", error: expect.stringMatching(/being matched again/) });
    const skip = await request(app).post("/api/admin/bulk-images/items/r1/skip").set("Authorization", "Bearer t");
    expect(skip.status).toBe(409);
    expect(skip.body.code).toBe("rematching");
    const published = await yes("p1");
    expect(published.status).toBe(409);
    expect(published.body).toEqual({ error: "This photo is published and can't be confirmed right now." });
    expect(state.items.map((r) => r.status)).toEqual(["uploaded", "published"]);
  });

  it("public display defaults to not permitted", async () => {
    await create({ ...valid, permissionPublicDisplay: "yes" });
    expect(state.inserted[0]).toMatchObject({ row: { permission_public_display: false } });
  });
});

describe("summarise", () => {
  it("groups statuses for the dashboard", () => {
    const s = summarise([
      { status: "uploaded" }, { status: "matching" }, { status: "suggested" }, { status: "unmatched" },
      { status: "confirmed" }, { status: "cleaned" }, { status: "published" },
      { status: "failed", failed_stage: "clean" }, { status: "skipped" },
    ]);
    expect(s).toMatchObject({
      total: 9, awaitingMatching: 2, awaitingReview: 2, confirmed: 3, cleaned: 2, awaitingPublish: 1, published: 1,
      problems: 3, failedByStage: { match: 0, clean: 1, publish: 0 },
    });
  });
});

describe("parsePinAndPopRef", () => {
  it("reads a pasted Pin & Pop page or a short reference, and nothing else", () => {
    expect(parsePinAndPopRef("https://pinandpop.com/pins/88806")).toBe("88806");
    expect(parsePinAndPopRef("https://www.pinandpop.com/pins/88806/louis-ray-spinner?ref=x")).toBe("88806");
    expect(parsePinAndPopRef("pinandpop.com/pins/12")).toBe("12");
    expect(parsePinAndPopRef("P&P 88806")).toBe("88806");
    expect(parsePinAndPopRef("pin & pop #88806")).toBe("88806");
    expect(parsePinAndPopRef("Louis & Ray Spinner")).toBeNull();
    expect(parsePinAndPopRef("PHUK-10088806")).toBeNull();
    expect(parsePinAndPopRef("https://evil.example/pinandpop.com/pins/1")).toBeNull();
  });
});
