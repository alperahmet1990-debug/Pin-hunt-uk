import { describe, expect, it } from "vitest";
import { estimateCostUsd, MODEL_PRICES, modelPrice } from "./modelPrices";

describe("model prices", () => {
  it("has gpt-5.6-luna at the repo's list price, and no guessed prices", () => {
    expect(MODEL_PRICES["gpt-5.6-luna"]).toMatchObject({ inputPerM: 0.2, outputPerM: 1.2 });
    expect(MODEL_PRICES["gpt-5.5"]).toMatchObject({ inputPerM: null, outputPerM: null });
    expect(MODEL_PRICES["gpt-6-luna"]).toMatchObject({ inputPerM: null, outputPerM: null });
  });

  it("costs gpt-5.6-luna tokens: 8k in + 500 out ≈ $0.0022", () => {
    expect(estimateCostUsd("gpt-5.6-luna", { inputTokens: 8000, outputTokens: 500, cachedInputTokens: 0 })).toBeCloseTo(0.0022, 7);
    expect(estimateCostUsd("gpt-5.6-luna", { inputTokens: 1_000_000, outputTokens: 1_000_000, cachedInputTokens: 0 })).toBeCloseTo(1.4, 7);
  });

  it("charges cached input at the input price while no cached price is known, and never more than the input", () => {
    const plain = estimateCostUsd("gpt-5.6-luna", { inputTokens: 1000, outputTokens: 0, cachedInputTokens: 0 });
    expect(estimateCostUsd("gpt-5.6-luna", { inputTokens: 1000, outputTokens: 0, cachedInputTokens: 600 })).toBe(plain);
    expect(estimateCostUsd("gpt-5.6-luna", { inputTokens: 1000, outputTokens: 0, cachedInputTokens: 5000 })).toBe(plain);
  });

  it("returns null (unknown) for a model with no known price or not in the table", () => {
    expect(estimateCostUsd("gpt-5.5", { inputTokens: 760, outputTokens: 60, cachedInputTokens: 0 })).toBeNull();
    expect(estimateCostUsd("some-new-model", { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0 })).toBeNull();
    expect(modelPrice("constructor")).toBeNull();
  });
});
