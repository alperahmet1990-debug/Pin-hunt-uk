import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { createRateLimiter } from "../services/market/price-request/rate-limit";
import {
  NOT_FOUND_CACHE_SECONDS,
  SHARED_LIST_CACHE_SECONDS,
  createSharedListRouter,
  rowsToSharedList,
  type SharedList,
  type SharedListSource,
} from "./shared-list";

// #147: opt-in public ISO / For Trade pages for people without the app.

const LIST: SharedList = {
  username: "pinfan",
  avatarUrl: "https://cdn.example/avatar.png",
  pins: [
    { pinhuntId: "PHUK-00000001", title: "Castle Sparkle", setName: "Park Icons", imageUrl: "https://cdn.example/1.png" },
    { pinhuntId: "PHUK-00000002", title: "Teacup <Spin>", setName: "Classics 2024", imageUrl: null },
  ],
};

function appWith(source: SharedListSource, limit = 100) {
  const app = express();
  app.use(createSharedListRouter(source, createRateLimiter(limit, 60_000)));
  return app;
}

describe("GET /u/:username/:list", () => {
  it("renders an opted-in list as plain HTML with link-preview tags, noindex and a short cache", async () => {
    const source = vi.fn<SharedListSource>().mockResolvedValue(LIST);
    const res = await request(appWith(source)).get("/u/pinfan/trade");
    expect(res.status).toBe(200);
    expect(source).toHaveBeenCalledWith("pinfan", "trade");
    expect(res.headers["content-type"]).toMatch(/text\/html/);
    expect(res.headers["cache-control"]).toBe(`public, max-age=${SHARED_LIST_CACHE_SECONDS}`);
    expect(SHARED_LIST_CACHE_SECONDS).toBeLessThanOrEqual(300);
    expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(res.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(res.text).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(res.text).toContain(`<meta property="og:title" content="@pinfan&#39;s For Trade pins">`);
    expect(res.text).toContain('<meta property="og:image" content="https://cdn.example/1.png">');
    expect(res.text).toContain("Castle Sparkle");
    expect(res.text).toContain("Park Icons");
    expect(res.text).toContain('href="pinhunt://"');
    // No JavaScript at all.
    expect(res.text).not.toMatch(/<script/i);
  });

  it("escapes pin text", async () => {
    const res = await request(appWith(async () => LIST)).get("/u/pinfan/iso");
    expect(res.text).toContain("Teacup &lt;Spin&gt;");
    expect(res.text).not.toContain("Teacup <Spin>");
    expect(res.text).toContain("@pinfan&#39;s ISO pins");
  });

  it("uses at most 4 pin images for the link preview", async () => {
    const pins = Array.from({ length: 6 }, (_, i) => ({ pinhuntId: `P${i}`, title: `Pin ${i}`, setName: "S", imageUrl: `https://cdn.example/${i}.png` }));
    const res = await request(appWith(async () => ({ ...LIST, pins }))).get("/u/pinfan/trade");
    expect(res.text.match(/property="og:image"/g)).toHaveLength(4);
  });

  it("says an opted-in list with no pins is empty instead of 404", async () => {
    const res = await request(appWith(async () => ({ ...LIST, pins: [] }))).get("/u/pinfan/iso");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Nothing here yet.");
  });

  it("answers the same 404 for an unknown username and an opted-out list", async () => {
    const res = await request(appWith(async () => null)).get("/u/nobody/trade");
    expect(res.status).toBe(404);
    expect(res.headers["cache-control"]).toBe(`public, max-age=${NOT_FOUND_CACHE_SECONDS}`);
    expect(res.text).toContain("This list isn't shared, or the link is wrong.");
    expect(res.text).not.toContain("nobody");
  });

  it("404s without a lookup for any other list or a malformed username", async () => {
    const source = vi.fn<SharedListSource>().mockResolvedValue(LIST);
    const app = appWith(source);
    for (const path of ["/u/pinfan/owned", "/u/pinfan/wanted", "/u/a/trade", "/u/has%20space/trade", "/u/waytoolongusername12345/iso", "/u/x'y/iso"]) {
      const res = await request(app).get(path);
      expect([path, res.status]).toEqual([path, 404]);
    }
    expect(source).not.toHaveBeenCalled();
  });

  it("rate-limits per client IP with 429", async () => {
    const app = appWith(async () => LIST, 2);
    const from = (ip: string) => request(app).get("/u/pinfan/trade").set("X-Forwarded-For", ip);
    expect((await from("203.0.113.1")).status).toBe(200);
    expect((await from("203.0.113.1")).status).toBe(200);
    const limited = await from("203.0.113.1");
    expect(limited.status).toBe(429);
    expect(limited.headers["cache-control"]).toBe("no-store");
    // Another client is not affected.
    expect((await from("203.0.113.2")).status).toBe(200);
  });

  it("uses the proxy-added (last) X-Forwarded-For entry, so a forged first entry doesn't dodge the limit", async () => {
    const app = appWith(async () => LIST, 1);
    expect((await request(app).get("/u/pinfan/trade").set("X-Forwarded-For", "1.1.1.1, 203.0.113.9")).status).toBe(200);
    expect((await request(app).get("/u/pinfan/trade").set("X-Forwarded-For", "2.2.2.2, 203.0.113.9")).status).toBe(429);
  });

  it("answers 503 without details when the lookup fails", async () => {
    const res = await request(appWith(async () => { throw new Error("relation does not exist"); })).get("/u/pinfan/trade");
    expect(res.status).toBe(503);
    expect(res.headers["cache-control"]).toBe("no-store");
    expect(res.text).not.toContain("relation");
  });
});

describe("rowsToSharedList", () => {
  it("is null when the database returned nothing (not shared)", () => {
    expect(rowsToSharedList([])).toBeNull();
  });

  it("keeps an empty opted-in list (one row with null pin columns)", () => {
    expect(rowsToSharedList([{ username: "pinfan", avatar_url: null, pinhunt_id: null, title: null, set_name: null, image_url: null }]))
      .toEqual({ username: "pinfan", avatarUrl: null, pins: [] });
  });

  it("drops image URLs that aren't https", () => {
    const list = rowsToSharedList([
      { username: "pinfan", avatar_url: "javascript:alert(1)", pinhunt_id: "P1", title: "A", set_name: "S", image_url: "http://x/1.png" },
    ]);
    expect(list?.avatarUrl).toBeNull();
    expect(list?.pins[0].imageUrl).toBeNull();
  });
});
