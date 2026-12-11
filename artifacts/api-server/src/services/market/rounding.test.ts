import { describe, expect, it } from "vitest";
import * as shared from "./rounding";
import * as experiment from "./experiment/rounding";

describe("shared rounding policy (services/market/rounding.ts)", () => {
  it("is the same module the experiment re-exports", () => {
    expect(experiment.roundEstimate).toBe(shared.roundEstimate);
    expect(experiment.formatEstimate).toBe(shared.formatEstimate);
  });

  it("rounds the maintainer's examples: <20 → 1, <100 → 5, <500 → 10, else 25", () => {
    const cases: Array<[number, number]> = [[8.49, 8], [17.95, 18], [29.75, 30], [38.5, 40], [73.2, 75], [127.42, 130], [246.8, 250], [1237.5, 1250]];
    for (const [v, r] of cases) expect(shared.roundEstimate(v)).toBe(r);
  });

  it("never shows a positive value as 0, carries a ~ and never converts", () => {
    expect(shared.roundEstimate(0.4)).toBe(1);
    expect(shared.formatEstimate(0.4, "GBP")).toBe("under £1");
    expect(shared.formatEstimate(38.5, "EUR")).toBe("~€40");
    expect(shared.formatEstimate(38.5, "USD")).toBe("~$40");
    expect(shared.roundEstimate(0)).toBeNull();
    expect(shared.roundEstimate(-3)).toBeNull();
  });
});
