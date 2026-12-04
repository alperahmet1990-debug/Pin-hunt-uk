/**
 * The "production now/after" counts only feed log lines, so they must never
 * stop the scheduled sync. From 1 Dec 2026 the exact count of pins hit the
 * statement timeout (HTTP 500) and failed every daily run before any work.
 */
import { describe, expect, it } from "vitest";
import { count } from "./import-pinandpop-production.mjs";
import { createRestClient } from "./lib/rest-client.mjs";

function fakeDb(respond) {
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    const prefer = new Headers(init.headers).get("Prefer") ?? "";
    seen.push({ url: String(url), prefer });
    return respond(prefer);
  };
  return { db: createRestClient("http://db.test", "service-key", fetchImpl), seen };
}

const counted = (n) => new Response(null, { status: 200, headers: { "Content-Range": `*/${n}` } });

describe("count (production sync log counts)", () => {
  it("returns the exact count when it works", async () => {
    const { db, seen } = fakeDb(() => counted(117620));
    expect(await count(db, "pins")).toBe(117620);
    expect(seen).toHaveLength(1);
    expect(seen[0].prefer).toContain("count=exact");
  });

  it("falls back to the estimate when the exact count fails", async () => {
    const { db, seen } = fakeDb((prefer) => (prefer.includes("count=exact") ? new Response(null, { status: 500 }) : counted(117000)));
    const logs = [];
    expect(await count(db, "pins", undefined, (m) => logs.push(m))).toBe("~117000");
    expect(seen.map((s) => s.prefer)).toEqual([expect.stringContaining("count=exact"), expect.stringContaining("count=estimated")]);
    expect(logs).toEqual([]);
  });

  it("returns null and warns, never throws, when both fail", async () => {
    const { db } = fakeDb(() => new Response(null, { status: 500 }));
    const logs = [];
    await expect(count(db, "pins", undefined, (m) => logs.push(m))).resolves.toBeNull();
    expect(logs).toEqual([expect.stringContaining("couldn't count pins (500)")]);
  });

  it("survives a network error", async () => {
    const db = createRestClient("http://db.test", "service-key", async () => { throw new Error("socket hang up"); });
    const logs = [];
    await expect(count(db, "pin_images", undefined, (m) => logs.push(m))).resolves.toBeNull();
    expect(logs[0]).toContain("socket hang up");
  });

  it("keeps the filter on both attempts", async () => {
    const { db, seen } = fakeDb(() => new Response(null, { status: 500 }));
    await count(db, "pins", (q) => q.eq("catalogue_source", "pin_and_pop"));
    expect(seen).toHaveLength(2);
    for (const s of seen) expect(s.url).toContain("catalogue_source=eq.pin_and_pop");
  });
});
