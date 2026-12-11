import { describe, expect, it } from "vitest";
import { classifyCase, FAILURE_CLASSES } from "./failure-taxonomy.mjs";

const base = {
  truthId: "PHUK-00000001",
  truthInCatalogue: true,
  truthHasUsableImage: true,
  candidateIds: ["PHUK-00000002", "PHUK-00000001", "PHUK-00000003"],
  rankTop3: ["PHUK-00000002", "PHUK-00000001", "PHUK-00000003"],
  verifyTop3: ["PHUK-00000001", "PHUK-00000002"],
};

describe("classifyCase", () => {
  it("lists the five classes", () => {
    expect(FAILURE_CLASSES).toHaveLength(5);
  });

  it("right at top 1: no failure", () => {
    expect(classifyCase(base)).toEqual({ correctTop1: true, correctTop3: true, failureClass: null, detail: null });
  });

  it("uses what was shown (finalTop3) over verify's own order, and accepts { pinId } entries", () => {
    const r = classifyCase({ ...base, finalTop3: [{ pinId: "PHUK-00000002" }, { pinId: "PHUK-00000001" }] });
    expect(r).toMatchObject({ correctTop1: false, correctTop3: true, failureClass: "ai_ranking_or_verification", detail: "verify_missed" });
  });

  it("counts a listed duplicate entry as right, case-insensitively", () => {
    expect(classifyCase({ ...base, alternates: ["phuk-00000009"], verifyTop3: ["PHUK-00000009"] }).correctTop1).toBe(true);
  });

  it("missing catalogue record", () => {
    expect(classifyCase({ ...base, truthInCatalogue: false, candidateIds: [], rankTop3: ["PHUK-00000002"], verifyTop3: [] }))
      .toMatchObject({ correctTop1: false, correctTop3: false, failureClass: "missing_catalogue_record" });
  });

  it("UNKNOWN photo: right when unmatched, a missing-record failure when it names a pin", () => {
    expect(classifyCase({ truthId: null, status: "unmatched", rankTop3: ["PHUK-00000002"] })).toMatchObject({ correctTop1: true, failureClass: null });
    expect(classifyCase({ truthId: null, status: "suggested", verifyTop3: ["PHUK-00000002"] }))
      .toMatchObject({ correctTop1: false, failureClass: "missing_catalogue_record", detail: "named_a_pin_for_unknown" });
  });

  it("candidate retrieval: the truth never reached the candidates", () => {
    expect(classifyCase({ ...base, candidateIds: ["PHUK-00000002"], rankTop3: ["PHUK-00000002"], verifyTop3: ["PHUK-00000002"] }))
      .toMatchObject({ correctTop3: false, failureClass: "candidate_retrieval" });
  });

  it("missing or unusable catalogue image: a candidate the picture check couldn't confirm", () => {
    expect(classifyCase({ ...base, truthHasUsableImage: false, verifyTop3: ["PHUK-00000002", "PHUK-00000001"] }))
      .toMatchObject({ correctTop1: false, correctTop3: true, failureClass: "missing_catalogue_image" });
  });

  it("incorrect catalogue metadata wins over retrieval and image when flagged", () => {
    expect(classifyCase({ ...base, metadataFlags: { wrongCharacter: true }, candidateIds: [], rankTop3: [], verifyTop3: [] }))
      .toMatchObject({ failureClass: "incorrect_catalogue_metadata" });
    expect(classifyCase({ ...base, metadataFlags: true, truthHasUsableImage: false, verifyTop3: ["PHUK-00000002"] }))
      .toMatchObject({ failureClass: "incorrect_catalogue_metadata" });
    // All-false flags are no flag.
    expect(classifyCase({ ...base, metadataFlags: { wrongTitle: false }, verifyTop3: ["PHUK-00000002"] }).failureClass).toBe("ai_ranking_or_verification");
  });

  it("AI ranking or verification, with the stage that lost it", () => {
    const ai = (o) => classifyCase({ ...base, ...o });
    expect(ai({ rankTop3: ["PHUK-00000001", "PHUK-00000002"], verifyTop3: ["PHUK-00000002", "PHUK-00000001"] }))
      .toMatchObject({ failureClass: "ai_ranking_or_verification", detail: "verify_demoted", correctTop3: true });
    expect(ai({ verifyTop3: ["PHUK-00000003", "PHUK-00000002"] }))
      .toMatchObject({ detail: "verify_missed", correctTop3: false });
    expect(ai({ rankTop3: ["PHUK-00000002", "PHUK-00000003"], verifyTop3: ["PHUK-00000002"] }))
      .toMatchObject({ detail: "rank_missed" });
    expect(ai({ rankTop3: ["PHUK-00000002", "PHUK-00000001"], verifyTop3: null }))
      .toMatchObject({ detail: "rank_only", correctTop3: true });
  });

  it("an empty answer for a known pin is a failure too", () => {
    expect(classifyCase({ ...base, rankTop3: [], verifyTop3: [] }))
      .toMatchObject({ correctTop1: false, correctTop3: false, failureClass: "ai_ranking_or_verification", detail: "rank_only" });
  });
});
