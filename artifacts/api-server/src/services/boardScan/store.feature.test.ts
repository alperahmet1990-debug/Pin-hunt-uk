import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import { canUseFeature, setBoardDbForTests } from "./store";

// #924: the server's copy of can_access_feature() (migration 039), used to
// keep collector board scanning to the accounts its flag covers.

function fakeDb(flags: Record<string, string>, profiles: Record<string, { is_admin?: boolean; is_contributor?: boolean }>, fail = false) {
  const table = (name: string) => {
    let key = "";
    const chain = {
      select: () => chain,
      eq: (_c: string, v: string) => { key = v; return chain; },
      maybeSingle: async () => {
        if (fail) return { data: null, error: { message: "db down" } };
        if (name === "feature_flags") return { data: key in flags ? { audience: flags[key] } : null, error: null };
        return { data: profiles[key] ?? null, error: null };
      },
    };
    return chain;
  };
  return { from: table } as unknown as SupabaseClient;
}

const profiles = { admin: { is_admin: true }, helper: { is_contributor: true }, collector: {} };

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://proj.supabase.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
});
afterEach(() => {
  setBoardDbForTests(null);
  vi.unstubAllEnvs();
});

describe("canUseFeature", () => {
  it("admin flags: admins only", async () => {
    setBoardDbForTests(fakeDb({ collector_board_scan: "admin" }, profiles));
    expect(await canUseFeature("admin", "collector_board_scan")).toBe(true);
    expect(await canUseFeature("helper", "collector_board_scan")).toBe(false);
    expect(await canUseFeature("collector", "collector_board_scan")).toBe(false);
    expect(await canUseFeature("nobody", "collector_board_scan")).toBe(false);
  });

  it("contributor flags: contributors and admins; public flags: everyone signed in", async () => {
    setBoardDbForTests(fakeDb({ c: "contributor", p: "public" }, profiles));
    expect(await canUseFeature("helper", "c")).toBe(true);
    expect(await canUseFeature("admin", "c")).toBe(true);
    expect(await canUseFeature("collector", "c")).toBe(false);
    expect(await canUseFeature("collector", "p")).toBe(true);
  });

  it("an unknown flag is off; a failed read throws rather than allowing", async () => {
    setBoardDbForTests(fakeDb({}, profiles));
    expect(await canUseFeature("admin", "collector_board_scan")).toBe(false);
    setBoardDbForTests(fakeDb({ collector_board_scan: "public" }, profiles, true));
    await expect(canUseFeature("admin", "collector_board_scan")).rejects.toThrow(/feature flag/);
  });
});

describe("canUseFeature stays in step with the database", () => {
  // If a migration changes can_access_feature() or the audiences a flag can
  // have, this fails until canUseFeature (store.ts) is updated to match.
  const dir = new URL("../../../../../supabase/migrations/", import.meta.url);
  const sql = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort().map((f) => [f, readFileSync(new URL(f, dir), "utf8")] as const);

  it("the audiences are still admin, contributor and public", () => {
    const checks = sql.flatMap(([f, t]) => [...t.matchAll(/audience\s+in\s*\(([^)]*)\)/gi)].map((m) => [f, m[1]] as const));
    expect(checks.length).toBeGreaterThan(0);
    for (const [, list] of checks) {
      expect(list.replace(/[\s']/g, "").split(",").sort()).toEqual(["admin", "contributor", "public"]);
    }
  });

  it("can_access_feature() is defined only in 039, with the rule canUseFeature copies", () => {
    const defs = sql.filter(([, t]) => /function\s+(public\.)?can_access_feature\s*\(/i.test(t)).map(([f]) => f);
    expect(defs).toEqual(["039_access_tiers_and_catalogue_contributions.sql"]);
    const body = sql.find(([f]) => f === defs[0])![1];
    expect(body).toMatch(/when 'public'\s+then auth\.uid\(\) is not null/);
    expect(body).toMatch(/when 'contributor' then is_contributor\(\)/);
    expect(body).toMatch(/when 'admin'\s+then is_admin\(\)/);
  });
});

