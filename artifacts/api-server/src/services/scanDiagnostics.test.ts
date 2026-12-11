import { describe, expect, it } from "vitest";
import { callTokens, createScanTrace, diagnosticsRequested, DIAGNOSTICS_HEADER, scanLogFields } from "./scanDiagnostics";

const usage = (p: number, c: number, cached?: number, reasoning?: number) => ({
  usage: {
    prompt_tokens: p,
    completion_tokens: c,
    ...(cached !== undefined ? { prompt_tokens_details: { cached_tokens: cached } } : {}),
    ...(reasoning !== undefined ? { completion_tokens_details: { reasoning_tokens: reasoning } } : {}),
  },
  choices: [{ finish_reason: "stop" }],
});

describe("callTokens", () => {
  it("reads input, output, cached and reasoning tokens", () => {
    expect(callTokens(usage(800, 60, 128, 40))).toEqual({ inputTokens: 800, outputTokens: 60, cachedInputTokens: 128, reasoningTokens: 40 });
  });
  it("gives zeros and an unknown reasoning count when the response has no usage", () => {
    expect(callTokens(null)).toEqual({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: null });
    expect(callTokens({})).toEqual({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: null });
  });
});

describe("diagnosticsRequested", () => {
  it("is asked for by the header or the body flag, nothing else", () => {
    expect(diagnosticsRequested({ [DIAGNOSTICS_HEADER]: "1" }, {})).toBe(true);
    expect(diagnosticsRequested({ [DIAGNOSTICS_HEADER]: "true" }, {})).toBe(true);
    expect(diagnosticsRequested({}, { diagnostics: true })).toBe(true);
    expect(diagnosticsRequested({}, {})).toBe(false);
    expect(diagnosticsRequested({ [DIAGNOSTICS_HEADER]: "0" }, { diagnostics: "true" })).toBe(false);
    expect(diagnosticsRequested({}, null)).toBe(false);
  });
});

describe("scan trace", () => {
  it("sums tokens and cost; cost is incomplete (null in logs) when a model's price is unknown", () => {
    const t = createScanTrace({});
    t.call("describe", "gpt-5.5", "low", ["high"], usage(760, 60, 0, 30));
    t.call("rank", "gpt-5.6-luna", "low", ["high"], usage(8000, 500, 0, 300));
    t.call("verify", "gpt-5.6-luna", "low", ["high", "high", "low"], usage(3600, 600));
    expect(t.data.totals).toMatchObject({ inputTokens: 12360, outputTokens: 1160, reasoningTokens: 330, costComplete: false });
    expect(t.data.totals.costUsd).toBeCloseTo(0.0022 + 0.00144, 7);
    expect(t.data.calls[0]).toMatchObject({ model: "gpt-5.5", costUsd: null, reasoningEffort: "low", finishReason: "stop" });
    const log = scanLogFields(t.data);
    expect(log.usd).toBeNull();
    expect(log.usdKnown).toBeCloseTo(0.00364, 7);
    expect(log.models).toEqual(["describe:gpt-5.5/low", "rank:gpt-5.6-luna/low", "verify:gpt-5.6-luna/low"]);
  });

  it("records rank and verify top 3 and whether verify changed the top pick", () => {
    const t = createScanTrace({});
    t.rank([{ pinId: "A", confidence: 70 }, { pinId: "B", confidence: 60 }, { pinId: "C", confidence: 10 }, { pinId: "D", confidence: 5 }]);
    t.verifyPlan("compare", true);
    t.verified([{ pinId: "B", confidence: 92 }, { pinId: "A", confidence: 20 }]);
    expect(t.data.rankTop3.map((p) => p.pinId)).toEqual(["A", "B", "C"]);
    expect(t.data.verifyTop3.map((p) => p.pinId)).toEqual(["B", "A"]);
    expect(t.data.verify).toMatchObject({ plan: "compare", ran: true, skippedReason: null, changedTopPick: true });
  });

  it("says why verify was skipped", () => {
    const t = createScanTrace({});
    t.verifyPlan("implausible", false);
    expect(t.data.verify).toMatchObject({ ran: false, skippedReason: "implausible", changedTopPick: null });
    const u = createScanTrace({});
    u.verifyPlan("compare", true);
    u.verifySkipped("budget");
    expect(u.data.verify.skippedReason).toBe("budget");
  });

  it("keeps look-alike distances and the margin between the first two", () => {
    const t = createScanTrace({});
    t.pictureIndexOn(true);
    t.pictureIndex([{ pinhuntId: "PHUK-1", distance: 0.042 }, { pinhuntId: "PHUK-2", distance: 0.096 }]);
    expect(t.data.pictureIndex).toMatchObject({ count: 2, topDistance: 0.042, margin: 0.054 });
    expect(typeof t.data.pictureIndex.ms).toBe("number");
  });

  it("caps candidate ids at 150 and counts Vision results", () => {
    const t = createScanTrace({});
    t.candidates(Array.from({ length: 200 }, (_, i) => `PHUK-${i}`), 3, 2);
    expect(t.data.candidates).toMatchObject({ count: 200, fromLookalikes: 3, photoPeers: 2 });
    expect(t.data.candidates.ids).toHaveLength(150);
    t.vision({ ocrLines: ["a", "b"], logos: ["Disney"], webEntities: [], bestGuessLabels: ["pin"] });
    expect(t.data.vision).toMatchObject({ resultCount: 4, ocrLines: 2, logos: 1 });
  });

  it("log fields carry no pin ids", () => {
    const t = createScanTrace({});
    t.candidates(["PHUK-00000001"], 0, 0);
    t.rank([{ pinId: "PHUK-00000001", confidence: 50 }]);
    t.pictureIndex([{ pinhuntId: "PHUK-00000001", distance: 0.1 }]);
    expect(JSON.stringify(scanLogFields(t.data))).not.toContain("PHUK");
  });
});

describe("isAdminUser", () => {
  it("fails closed: with no service key nobody is an admin", async () => {
    const { isAdminUser } = await import("./usage-caps");
    expect(await isAdminUser("user-1")).toBe(false);
  });
});
