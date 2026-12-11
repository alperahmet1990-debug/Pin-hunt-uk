import { describe, expect, it, vi } from "vitest";
import { assertCatalogueMarker, assertCatalogueTarget, connectCatalogue, lookupPins, readOnlyClient } from "./catalogue-target.mjs";
import { createRestClient } from "../../lib/rest-client.mjs";

const STAGING = "aaaaaaaaaaaaaaaaaaaa";
const PROD = "bbbbbbbbbbbbbbbbbbbb";
const envFor = (which, over = {}) => ({
  PINHUNT_ENV: which,
  STAGING_PROJECT_REF: STAGING,
  PRODUCTION_PROJECT_REF: PROD,
  SUPABASE_URL: `https://${which === "staging" ? STAGING : PROD}.supabase.co`,
  SUPABASE_SERVICE_ROLE_KEY: "test-key",
  ...over,
});
const none = new Set();

describe("catalogue guard", () => {
  it("accepts a correctly identified staging or production target", () => {
    expect(assertCatalogueTarget(envFor("staging"), "staging", { production: none })).toMatchObject({ env: "staging", ref: STAGING });
    expect(assertCatalogueTarget(envFor("production"), "production")).toMatchObject({ env: "production", ref: PROD });
  });
  it("refuses anything else, before connecting", () => {
    expect(() => assertCatalogueTarget(envFor("staging"), "prod")).toThrow(/staging or production/);
    expect(() => assertCatalogueTarget(envFor("staging"), "production")).toThrow(/PINHUNT_ENV must be "production"/);
    expect(() => assertCatalogueTarget(envFor("staging", { PRODUCTION_PROJECT_REF: "" }), "staging", { production: none })).toThrow(/must both be set/);
    expect(() => assertCatalogueTarget(envFor("staging", { PRODUCTION_PROJECT_REF: STAGING }), "staging", { production: none })).toThrow(/same project/);
    expect(() => assertCatalogueTarget(envFor("production", { SUPABASE_URL: `https://${STAGING}.supabase.co` }), "production")).toThrow(/SUPABASE_URL/);
    expect(() => assertCatalogueTarget(envFor("staging"), "staging", { production: new Set([STAGING]) })).toThrow(/is a production project/);
    expect(() => assertCatalogueTarget(envFor("staging", { SUPABASE_SERVICE_ROLE_KEY: "" }), "staging", { production: none })).toThrow(/SERVICE_ROLE_KEY/);
  });
  it("never puts the key in an error", () => {
    try { assertCatalogueTarget(envFor("production", { SUPABASE_URL: "https://x.supabase.co" }), "production"); } catch (e) { expect(e.message).not.toContain("test-key"); }
  });
});

const fakeFetch = (handler) => vi.fn(async (url, init = {}) => {
  const body = handler(String(url), init);
  const status = body.status ?? 200;
  return { ok: status < 400, status, headers: { get: (h) => (h === "content-range" ? body.range ?? null : null) }, json: async () => body.json, text: async () => JSON.stringify(body.json) };
});

describe("read-only client", () => {
  it("lets selects through and refuses every write before any request", async () => {
    const fetchImpl = fakeFetch(() => ({ json: [] }));
    const db = readOnlyClient(createRestClient("https://x.supabase.co", "k", fetchImpl));
    await expect(db.from("pins").select("id").eq("a", 1)).resolves.toMatchObject({ error: null });
    expect(() => db.from("pins").insert([{ a: 1 }])).toThrow(/not allowed/);
    expect(() => db.from("pins").select("id").update({ a: 1 })).toThrow(/not allowed/);
    expect(() => db.from("pins").delete()).toThrow(/not allowed/);
    expect(() => db.from("pins").upsert([])).toThrow(/not allowed/);
    await expect(db.rpc("picture_index_nearest", {})).rejects.toThrow(/not allowed/);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][1].method).toBe("GET");
  });
  it("checks the database's own environment marker", async () => {
    await expect(assertCatalogueMarker({ rpc: async () => ({ data: "production", error: null }) }, "production")).resolves.toBeUndefined();
    await expect(assertCatalogueMarker({ rpc: async () => ({ data: "staging", error: null }) }, "production")).rejects.toThrow(/says it is "staging"/);
    await expect(assertCatalogueMarker({ rpc: async () => ({ data: null, error: { message: "401" } }) }, "staging")).rejects.toThrow(/couldn't read/);
  });
  it("connectCatalogue exits on a refused guard without any request", async () => {
    const fetchImpl = vi.fn();
    const exit = vi.fn();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(connectCatalogue({ PINHUNT_ENV: "staging" }, "production", { fetchImpl, exit })).rejects.toThrow();
    expect(exit).toHaveBeenCalledWith(1);
    expect(fetchImpl).not.toHaveBeenCalled();
    err.mockRestore();
  });
});

describe("lookupPins", () => {
  it("reads pins, Pin & Pop references and set sizes with GETs only", async () => {
    const fetchImpl = fakeFetch((url) => {
      if (url.includes("/pins?") && url.includes("pinhunt_id=in")) return { json: [{ id: "u1", pinhunt_id: "PHUK-1", title: "Stitch", collection: "Set A", origin: "Disneyland Paris", image_url: null }] };
      if (url.includes("/pin_images?")) return { json: [{ pin_id: "u1" }] };
      if (url.includes("collection=eq")) return { json: null, range: "0-0/7" };
      return { json: [] };
    });
    const db = readOnlyClient(createRestClient("https://x.supabase.co", "k", fetchImpl));
    const out = await lookupPins(db, ["PHUK-1", "PHUK-2"]);
    expect(out.get("PHUK-1")).toMatchObject({ title: "Stitch", hasPublicImage: false, hasReferenceImage: true, collectionSize: 7, origin: "Disneyland Paris" });
    expect(out.has("PHUK-2")).toBe(false);
    for (const [, init] of fetchImpl.mock.calls) expect(["GET", "HEAD"]).toContain(init.method);
  });
  it("fails loudly when a set size lookup errors, instead of dropping the segment", async () => {
    const fetchImpl = fakeFetch((url) => {
      if (url.includes("/pins?") && url.includes("pinhunt_id=in")) return { json: [{ id: "u1", pinhunt_id: "PHUK-1", title: "Stitch", collection: "Set A", origin: null, image_url: null }] };
      if (url.includes("/pin_images?")) return { json: [] };
      if (url.includes("collection=eq")) return { status: 500, json: { message: "boom" } };
      return { json: [] };
    });
    const db = readOnlyClient(createRestClient("https://x.supabase.co", "k", fetchImpl));
    await expect(lookupPins(db, ["PHUK-1"])).rejects.toThrow(/set size lookup failed for "Set A"/);
  });
});
