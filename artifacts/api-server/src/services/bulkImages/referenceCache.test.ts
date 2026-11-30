import { describe, expect, it, vi } from "vitest";
import { createReferenceCache, FIRST_TRY_MS, SECOND_TRY_MS } from "./referenceCache";

describe("reference picture cache", () => {
  it("looks each pin up once, then serves repeats from the cache", async () => {
    const lookup = vi.fn(async (ids: string[]) => new Map(ids.filter((id) => id !== "PHUK-3").map((id) => [id, `https://ref/${id}.jpg`])));
    const refs = createReferenceCache(lookup, { warn: () => {} });
    expect(await refs(["PHUK-1", "PHUK-2", "PHUK-3"])).toEqual({ "PHUK-1": "https://ref/PHUK-1.jpg", "PHUK-2": "https://ref/PHUK-2.jpg" });
    expect(await refs(["PHUK-2", "PHUK-3", "PHUK-4"])).toEqual({ "PHUK-2": "https://ref/PHUK-2.jpg", "PHUK-4": "https://ref/PHUK-4.jpg" });
    expect(lookup.mock.calls.map((c) => c[0])).toEqual([["PHUK-1", "PHUK-2", "PHUK-3"], ["PHUK-4"]]); // "none" is cached too
  });

  it("retries a failed lookup once with a longer limit, and throws if that fails too", async () => {
    const lookup = vi.fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(new Map([["PHUK-1", "https://ref/1.jpg"]]))
      .mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce(new Error("still down"));
    const refs = createReferenceCache(lookup, { warn: () => {} });
    expect(await refs(["PHUK-1"])).toEqual({ "PHUK-1": "https://ref/1.jpg" });
    expect(lookup.mock.calls.map((c) => c[1])).toEqual([FIRST_TRY_MS, SECOND_TRY_MS]);
    await expect(refs(["PHUK-9"])).rejects.toThrow("still down");
  });

  it("looks a pin up again after 30 minutes", async () => {
    let t = 0;
    const lookup = vi.fn(async (ids: string[]) => new Map(ids.map((id) => [id, "https://ref/x.jpg"])));
    const refs = createReferenceCache(lookup, { now: () => t, warn: () => {} });
    await refs(["PHUK-1"]);
    t = 31 * 60_000;
    await refs(["PHUK-1"]);
    expect(lookup).toHaveBeenCalledTimes(2);
  });
});
