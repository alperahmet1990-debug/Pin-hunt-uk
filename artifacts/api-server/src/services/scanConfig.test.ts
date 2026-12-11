import { describe, expect, it } from "vitest";
import { DEFAULT_SCAN_RANK_IMAGE_DETAIL, DEFAULT_SCAN_RANK_MAX_CANDIDATES, scanRankImageDetail, scanRankMaxCandidates } from "./scanConfig";
import { scanReasoningEffort } from "./scanReasoning";
import { SCAN_MAX_CANDIDATES } from "../routes/scan";

describe("scan benchmark switches default to today's behaviour", () => {
  it("candidate cap: 150 unless SCAN_RANK_MAX_CANDIDATES is a positive whole number (≤300)", () => {
    expect(DEFAULT_SCAN_RANK_MAX_CANDIDATES).toBe(150);
    expect(SCAN_MAX_CANDIDATES).toBe(150);
    expect(scanRankMaxCandidates({})).toBe(150);
    for (const bad of ["", " ", "0", "-5", "abc", "60.5"]) expect(scanRankMaxCandidates({ SCAN_RANK_MAX_CANDIDATES: bad })).toBe(150);
    expect(scanRankMaxCandidates({ SCAN_RANK_MAX_CANDIDATES: "60" })).toBe(60);
    expect(scanRankMaxCandidates({ SCAN_RANK_MAX_CANDIDATES: "5000" })).toBe(300);
  });

  it("rank image detail: high unless SCAN_RANK_IMAGE_DETAIL is high, low or auto", () => {
    expect(DEFAULT_SCAN_RANK_IMAGE_DETAIL).toBe("high");
    expect(scanRankImageDetail({})).toBe("high");
    expect(scanRankImageDetail({ SCAN_RANK_IMAGE_DETAIL: "" })).toBe("high");
    expect(scanRankImageDetail({ SCAN_RANK_IMAGE_DETAIL: "medium" })).toBe("high");
    expect(scanRankImageDetail({ SCAN_RANK_IMAGE_DETAIL: "LOW" })).toBe("low");
    expect(scanRankImageDetail({ SCAN_RANK_IMAGE_DETAIL: "auto" })).toBe("auto");
  });

  it("per-stage reasoning effort: the global value unless the stage's own is set", () => {
    expect(scanReasoningEffort({}, "rank")).toBe("low");
    expect(scanReasoningEffort({ OPENAI_SCAN_REASONING_EFFORT: "medium" }, "verify")).toBe("medium");
    expect(scanReasoningEffort({ OPENAI_SCAN_RANK_REASONING_EFFORT: "" }, "rank")).toBe("low");
    expect(scanReasoningEffort({ OPENAI_SCAN_RANK_REASONING_EFFORT: "minimal" }, "rank")).toBe("minimal");
    expect(scanReasoningEffort({ OPENAI_SCAN_RANK_REASONING_EFFORT: "minimal" }, "verify")).toBe("low");
    expect(scanReasoningEffort({ OPENAI_SCAN_RANK_REASONING_EFFORT: "minimal" })).toBe("low");
    expect(scanReasoningEffort({ OPENAI_SCAN_VERIFY_REASONING_EFFORT: "off" }, "verify")).toBeNull();
  });
});
