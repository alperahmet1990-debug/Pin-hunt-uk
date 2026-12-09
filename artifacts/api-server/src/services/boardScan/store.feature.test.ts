import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
