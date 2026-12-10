import { afterEach, describe, expect, it, vi } from "vitest";
import { bulkServiceTier, FLEX_TIMEOUT_MS, NORMAL_TIMEOUT_MS, resetBulkServiceTierForTests, withBulkServiceTier } from "./serviceTier";
import { BULK_MATCH_DEFAULT_MODEL, SCAN_MODEL } from "./deps";

const ok = { choices: [{ message: { content: "{}" } }] };
const apiError = (status: number, message: string, extra: object = {}) => Object.assign(new Error(message), { status, ...extra });

function client(create: ReturnType<typeof vi.fn>) {
  class Completions { create = create; other() { return "kept"; } }
  return { chat: { completions: new Completions() }, images: { generate: () => "images" } } as never;
}
const bodyOf = (create: ReturnType<typeof vi.fn>, i: number) => create.mock.calls[i][0] as Record<string, unknown>;
const optsOf = (create: ReturnType<typeof vi.fn>, i: number) => create.mock.calls[i][1] as Record<string, unknown>;

afterEach(() => { resetBulkServiceTierForTests(); vi.unstubAllEnvs(); });

describe("bulk matcher service tier", () => {
  it("defaults to flex and can be switched off", () => {
    expect(bulkServiceTier({})).toBe("flex");
    expect(bulkServiceTier({ OPENAI_BULK_SERVICE_TIER: "off" })).toBeNull();
    expect(bulkServiceTier({ OPENAI_BULK_SERVICE_TIER: "default" })).toBeNull();
  });

  it("sends service_tier flex with the flex time limit and no SDK retry", async () => {
    const create = vi.fn(async () => ok);
    const c = withBulkServiceTier(client(create), {}) as unknown as { chat: { completions: { create: (b: object, o?: object) => Promise<unknown>; other: () => string } }; images: { generate: () => string } };
    await c.chat.completions.create({ model: "m" }, { timeout: 45_000, maxRetries: 1 });
    expect(bodyOf(create, 0)).toMatchObject({ model: "m", service_tier: "flex" });
    expect(optsOf(create, 0)).toMatchObject({ timeout: FLEX_TIMEOUT_MS, maxRetries: 0 });
    // Everything else on the client passes through.
    expect(c.chat.completions.other()).toBe("kept");
    expect(c.images.generate()).toBe("images");
  });

  it("returns the client untouched when switched off", () => {
    const raw = client(vi.fn());
    expect(withBulkServiceTier(raw, { OPENAI_BULK_SERVICE_TIER: "off" })).toBe(raw);
  });

  it("retries at the normal tier when flex has no capacity, and keeps trying flex next time", async () => {
    const create = vi.fn()
      .mockRejectedValueOnce(apiError(429, "Resource unavailable"))
      .mockResolvedValue(ok);
    const c = withBulkServiceTier(client(create), {}) as never as { chat: { completions: { create: (b: object, o?: object) => Promise<unknown> } } };
    await expect(c.chat.completions.create({ model: "m" })).resolves.toBe(ok);
    expect(bodyOf(create, 1)).not.toHaveProperty("service_tier");
    expect(optsOf(create, 1)).toMatchObject({ timeout: NORMAL_TIMEOUT_MS });
    await c.chat.completions.create({ model: "m" });
    expect(bodyOf(create, 2)).toMatchObject({ service_tier: "flex" });
  });

  it("retries at the normal tier when the flex call times out", async () => {
    const create = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("Request timed out."), { name: "APIConnectionTimeoutError" }))
      .mockResolvedValue(ok);
    const c = withBulkServiceTier(client(create), {}) as never as { chat: { completions: { create: (b: object) => Promise<unknown> } } };
    await expect(c.chat.completions.create({ model: "m" })).resolves.toBe(ok);
    expect(bodyOf(create, 1)).not.toHaveProperty("service_tier");
  });

  it.each([
    ["a server error", apiError(503, "Service unavailable")],
    ["a connection error", Object.assign(new Error("Connection error."), { name: "APIConnectionError" })],
  ])("retries at the normal tier after %s on the flex attempt", async (_what, err) => {
    const create = vi.fn().mockRejectedValueOnce(err).mockResolvedValue(ok);
    const c = withBulkServiceTier(client(create), {}) as never as { chat: { completions: { create: (b: object, o?: object) => Promise<unknown> } } };
    await expect(c.chat.completions.create({ model: "m" }, { timeout: 45_000, maxRetries: 1 })).resolves.toBe(ok);
    expect(create).toHaveBeenCalledTimes(2);
    expect(bodyOf(create, 1)).not.toHaveProperty("service_tier");
    // The normal-tier call keeps the caller's own retry and time limit.
    expect(optsOf(create, 1)).toMatchObject({ timeout: 45_000, maxRetries: 1 });
  });

  it("doesn't retry a bad request that isn't about the tier", async () => {
    const create = vi.fn().mockRejectedValue(apiError(400, "Invalid image"));
    const c = withBulkServiceTier(client(create), {}) as never as { chat: { completions: { create: (b: object) => Promise<unknown> } } };
    await expect(c.chat.completions.create({ model: "m" })).rejects.toThrow(/Invalid image/);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("stops asking for flex once the API refuses the option", async () => {
    const create = vi.fn()
      .mockRejectedValueOnce(apiError(400, "Unsupported value: 'service_tier'", { param: "service_tier" }))
      .mockResolvedValue(ok);
    const c = withBulkServiceTier(client(create), {}) as never as { chat: { completions: { create: (b: object) => Promise<unknown> } } };
    await c.chat.completions.create({ model: "m" });
    await c.chat.completions.create({ model: "m" });
    expect(create).toHaveBeenCalledTimes(3);
    expect(bodyOf(create, 1)).not.toHaveProperty("service_tier");
    expect(bodyOf(create, 2)).not.toHaveProperty("service_tier");
  });

  it("doesn't hide other errors, such as running out of credit", async () => {
    const create = vi.fn().mockRejectedValue(apiError(429, "You exceeded your current quota, please check your plan and billing details."));
    const c = withBulkServiceTier(client(create), {}) as never as { chat: { completions: { create: (b: object) => Promise<unknown> } } };
    await expect(c.chat.completions.create({ model: "m" })).rejects.toThrow(/quota/);
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe("bulk matcher model", () => {
  it("uses gpt-6-luna unless OPENAI_BULK_MATCH_MODEL says otherwise, and ignores the phone scan's model", () => {
    vi.stubEnv("OPENAI_BULK_MATCH_MODEL", "");
    vi.stubEnv("OPENAI_SCAN_MODEL", "gpt-5.6-luna");
    expect(BULK_MATCH_DEFAULT_MODEL).toBe("gpt-6-luna");
    expect(SCAN_MODEL()).toBe("gpt-6-luna");
    vi.stubEnv("OPENAI_BULK_MATCH_MODEL", "gpt-5.6-luna");
    expect(SCAN_MODEL()).toBe("gpt-5.6-luna");
  });
});
