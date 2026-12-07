import { afterEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ fail: false, isAdmin: false, count: 0 }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => {
    const query: Record<string, unknown> = {};
    const chain = () => query;
    Object.assign(query, {
      select: chain, eq: chain, gte: chain, not: chain, order: chain, limit: chain,
      maybeSingle: async () => (db.fail
        ? { data: null, error: { message: "relation does not exist" } }
        : { data: { is_admin: db.isAdmin }, error: null }),
      then: (resolve: (v: unknown) => void) => resolve(db.fail
        ? { count: null, error: { message: "relation does not exist" } }
        : { count: db.count, error: null }),
    });
    return { from: () => query };
  },
}));

import { dailyLimit, imageHash, withinDailyCap, withinPhotoCap } from "./usage-caps";

afterEach(() => {
  vi.unstubAllEnvs();
  db.fail = false;
  db.isAdmin = false;
  db.count = 0;
});

describe("usage caps", () => {
  it("hashes photos to stable sha256 hex", () => {
    expect(imageHash("AAAA")).toMatch(/^[0-9a-f]{64}$/);
    expect(imageHash("AAAA")).toBe(imageHash("AAAA"));
    expect(imageHash("AAAA")).not.toBe(imageHash("AAAB"));
  });

  it("uses defaults, overridable by env", () => {
    expect(dailyLimit("scan")).toBe(60);
    vi.stubEnv("CONTRIBUTOR_DAILY_SCANS", "5");
    expect(dailyLimit("scan")).toBe(5);
    vi.stubEnv("CONTRIBUTOR_DAILY_SCANS", "nonsense");
    expect(dailyLimit("scan")).toBe(60);
  });

  it("refuses photos, and allows everything else, when the service key isn't set", async () => {
    vi.stubEnv("SUPABASE_URL", "");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    expect(await withinPhotoCap("user-1")).toBe(false);
    expect(await withinDailyCap("user-1", "scan")).toBe(true);
  });

  describe("with a database", () => {
    const withDb = () => {
      vi.stubEnv("SUPABASE_URL", "https://example.test");
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");
    };

    it("allows under the cap and refuses at it", async () => {
      withDb();
      db.count = 59;
      expect(await withinDailyCap("user-1", "scan")).toBe(true);
      db.count = 60;
      expect(await withinDailyCap("user-1", "scan")).toBe(false);
    });

    it("never caps admins", async () => {
      withDb();
      db.isAdmin = true;
      db.count = 10_000;
      expect(await withinDailyCap("user-1", "photo_cleanup")).toBe(true);
    });

    it("fails open when the table is missing (047 not applied)", async () => {
      withDb();
      db.fail = true;
      expect(await withinDailyCap("user-1", "submission")).toBe(true);
    });

    describe("contributed photos (#916)", () => {
      it("allows 20 a day by default and refuses the 21st", async () => {
        withDb();
        expect(dailyLimit("photo")).toBe(20);
        db.count = 19;
        expect(await withinPhotoCap("user-1")).toBe(true);
        db.count = 20;
        expect(await withinPhotoCap("user-1")).toBe(false);
      });

      it("takes its limit from CONTRIBUTOR_DAILY_PHOTOS", async () => {
        withDb();
        vi.stubEnv("CONTRIBUTOR_DAILY_PHOTOS", "3");
        db.count = 3;
        expect(await withinPhotoCap("user-1")).toBe(false);
      });

      it("never caps admins", async () => {
        withDb();
        db.isAdmin = true;
        db.count = 500;
        expect(await withinPhotoCap("user-1")).toBe(true);
      });

      it("fails closed when it can't count", async () => {
        withDb();
        db.fail = true;
        expect(await withinPhotoCap("user-1")).toBe(false);
      });
    });
  });
});
