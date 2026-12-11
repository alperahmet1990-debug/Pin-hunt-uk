import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// isAdminUser reads profiles.is_admin with the service key and fails closed.
const result: { data: unknown; error: unknown; throws: Error | null } = { data: null, error: null, throws: null };
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => {
        if (result.throws) throw result.throws;
        return { data: result.data, error: result.error };
      } }) }),
    }),
  }),
}));

describe("isAdminUser with a service key", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    result.throws = null;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    vi.restoreAllMocks();
  });

  it("is true for a profile with is_admin", async () => {
    Object.assign(result, { data: { is_admin: true }, error: null });
    const { isAdminUser } = await import("./usage-caps");
    expect(await isAdminUser("user-1")).toBe(true);
  });

  it("is false for a profile without is_admin", async () => {
    Object.assign(result, { data: { is_admin: false }, error: null });
    const { isAdminUser } = await import("./usage-caps");
    expect(await isAdminUser("user-1")).toBe(false);
  });

  it("fails closed when the database errors", async () => {
    Object.assign(result, { data: null, error: { message: "timeout" } });
    const { isAdminUser } = await import("./usage-caps");
    expect(await isAdminUser("user-1")).toBe(false);
  });

  it("fails closed when the query itself rejects (throws)", async () => {
    Object.assign(result, { data: { is_admin: true }, error: null, throws: new Error("socket hang up") });
    const { isAdminUser } = await import("./usage-caps");
    await expect(isAdminUser("user-1")).resolves.toBe(false);
  });
});
