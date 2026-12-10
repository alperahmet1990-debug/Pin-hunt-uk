import { describe, expect, it } from "vitest";
import { meetsMinBand, minPublishedBand } from "./publication";

// #914: MARKET_VALUATION_MIN_BAND, the lowest confidence band the API publishes.
const env = (v?: string) => ({ MARKET_VALUATION_MIN_BAND: v }) as NodeJS.ProcessEnv;

describe("MARKET_VALUATION_MIN_BAND", () => {
  it("unset or blank: no minimum, as before", () => {
    expect(minPublishedBand(env())).toBeNull();
    expect(minPublishedBand(env("  "))).toBeNull();
    for (const b of ["insufficient", "low", "medium", "high"]) expect(meetsMinBand(b, env())).toBe(true);
  });

  it("publishes the band named and those above it", () => {
    expect(["low", "medium", "high"].filter(b => meetsMinBand(b, env(" Medium ")))).toEqual(["medium", "high"]);
    expect(["insufficient", "low", "medium", "high"].filter(b => meetsMinBand(b, env("low")))).toEqual(["low", "medium", "high"]);
    expect(meetsMinBand("insufficient", env("low"))).toBe(false);
  });

  it("a value that isn't a band publishes only high, never everything", () => {
    expect(minPublishedBand(env("meduim"))).toBe("high");
    expect(minPublishedBand(env("insufficient"))).toBe("high");
    expect(meetsMinBand("medium", env("meduim"))).toBe(false);
    expect(meetsMinBand("high", env("meduim"))).toBe(true);
  });

  it("an unknown band on a row never clears a minimum", () => {
    expect(meetsMinBand("great", env("low"))).toBe(false);
  });
});
