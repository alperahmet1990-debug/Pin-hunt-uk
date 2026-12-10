import { describe, expect, it } from "vitest";
import { AUTO_CONFIRM_AMBIGUOUS_TOP_N, ambiguousTopN, autoConfirmTarget, autoConfirmVerdict, listingBestPin, listingRankedPins, MAX_ONLY_IDS, parseOnlyIds, pickAutoConfirm, type AutoConfirmItem, type AutoConfirmListing } from "./autoConfirm";

const item = (over: Partial<AutoConfirmItem> = {}): AutoConfirmItem => ({
  status: "suggested", match_band: "confident", top_confidence: 99, match_verified: true,
  candidates: [{ pinhuntId: "PHUK-00000001" }, { pinhuntId: "PHUK-00000002" }], ...over,
});
const listing = (over: Partial<AutoConfirmListing> = {}): AutoConfirmListing => ({
  release_year: 2025, edition_size: 2000, catalogue_check: "missing_image",
  catalogue_candidates: [{ pinhuntId: "PHUK-00000001", score: 0.9 }, { pinhuntId: "PHUK-00000002", score: 0.4 }], ...over,
});
const pin = { releaseYear: 2025, limitedEditionSize: 2000 };

describe("auto-confirm", () => {
  it("confirms a 99% confident match the seller's listing also points to", () => {
    expect(autoConfirmVerdict(item(), listing(), pin)).toEqual({ ok: true, pinhuntId: "PHUK-00000001", via: "listing_top" });
    expect(autoConfirmVerdict(item({ top_confidence: 100 }), listing(), pin).ok).toBe(true);
  });

  it("leaves anything below 99% or not confident for a person", () => {
    expect(autoConfirmVerdict(item({ top_confidence: 98 }), listing(), pin)).toEqual({ ok: false, reason: "not_confident" });
    expect(autoConfirmVerdict(item({ match_band: "possible" }), listing(), pin)).toEqual({ ok: false, reason: "not_confident" });
    expect(autoConfirmVerdict(item({ status: "flagged" }), listing(), pin)).toEqual({ ok: false, reason: "not_suggested" });
    expect(autoConfirmTarget(item({ candidates: [] }))).toBeNull();
  });

  it("never confirms a match not checked against a reference picture, or a photo of several pins", () => {
    expect(autoConfirmVerdict(item({ match_verified: false }), listing(), pin)).toEqual({ ok: false, reason: "not_verified" });
    expect(autoConfirmVerdict(item({ match_verified: null }), listing(), pin)).toEqual({ ok: false, reason: "not_verified" });
    expect(autoConfirmVerdict(item({ pinCount: 3 }), listing(), pin)).toEqual({ ok: false, reason: "several_pins" });
  });

  it("needs the listing to agree: a sibling the listing points to instead stays in Review", () => {
    const sibling = listing({ catalogue_candidates: [{ pinhuntId: "PHUK-00000002", score: 0.95 }, { pinhuntId: "PHUK-00000001", score: 0.5 }] });
    expect(autoConfirmVerdict(item(), sibling, pin)).toEqual({ ok: false, reason: "listing_disagrees" });
    expect(autoConfirmVerdict(item(), null, pin)).toEqual({ ok: false, reason: "no_listing" });
    expect(autoConfirmVerdict(item(), listing({ catalogue_candidates: [] }), pin)).toEqual({ ok: false, reason: "no_listing" });
    expect(autoConfirmVerdict(item(), listing({ catalogue_check: "possible_new_pin" }), pin)).toEqual({ ok: false, reason: "listing_not_one_pin" });
  });

  it("uses the listing's hinted pins when it has no scored candidates", () => {
    const hinted = item({ hintCandidates: ["PHUK-00000001"] });
    expect(autoConfirmVerdict(hinted, listing({ catalogue_candidates: null }), pin).ok).toBe(true);
    expect(autoConfirmVerdict(hinted, null, pin).ok).toBe(true);
    expect(listingBestPin(null, ["PHUK-00000003"])).toBe("PHUK-00000003");
  });

  it("refuses when the listing's year or LE size contradicts the pin, but not when one is unknown", () => {
    expect(autoConfirmVerdict(item(), listing({ release_year: 2024 }), pin)).toEqual({ ok: false, reason: "year_differs" });
    expect(autoConfirmVerdict(item(), listing({ edition_size: 3000 }), pin)).toEqual({ ok: false, reason: "edition_size_differs" });
    expect(autoConfirmVerdict(item(), listing({ release_year: null, edition_size: null }), pin).ok).toBe(true);
    expect(autoConfirmVerdict(item(), listing(), { releaseYear: null, limitedEditionSize: null }).ok).toBe(true);
    expect(autoConfirmVerdict(item(), listing(), null)).toEqual({ ok: false, reason: "pin_missing" });
  });

  it("for a vague title, accepts the photo's pin anywhere in the listing's top few", () => {
    const ranked = (n: number) => Array.from({ length: n }, (_, i) => ({ pinhuntId: `PHUK-0000010${i}`, score: 1 - i / 10 }));
    const vague = (n: number) => listing({ catalogue_check: "ambiguous", catalogue_candidates: [...ranked(n), { pinhuntId: "PHUK-00000001", score: 0.05 }] });
    // The photo's pin ranked 2nd–5th by a vague title: confirmed.
    expect(autoConfirmVerdict(item(), vague(1), pin)).toEqual({ ok: true, pinhuntId: "PHUK-00000001", via: "ambiguous_top_n" });
    expect(autoConfirmVerdict(item(), vague(AUTO_CONFIRM_AMBIGUOUS_TOP_N - 1), pin).ok).toBe(true);
    // Ranked below the top few, or not ranked at all: held.
    expect(autoConfirmVerdict(item(), vague(AUTO_CONFIRM_AMBIGUOUS_TOP_N), pin)).toEqual({ ok: false, reason: "listing_disagrees" });
    expect(autoConfirmVerdict(item(), listing({ catalogue_check: "ambiguous", catalogue_candidates: ranked(3) }), pin)).toEqual({ ok: false, reason: "listing_disagrees" });
  });

  it("a vague title still holds back a contradicting year or LE size", () => {
    const vague = listing({ catalogue_check: "ambiguous", catalogue_candidates: [{ pinhuntId: "PHUK-00000002", score: 0.9 }, { pinhuntId: "PHUK-00000001", score: 0.8 }] });
    expect(autoConfirmVerdict(item(), vague, pin).ok).toBe(true);
    expect(autoConfirmVerdict(item(), { ...vague, release_year: 2024 }, pin)).toEqual({ ok: false, reason: "year_differs" });
    expect(autoConfirmVerdict(item(), { ...vague, edition_size: 300 }, pin)).toEqual({ ok: false, reason: "edition_size_differs" });
  });

  it("a clear title that points to another pin still holds the photo back", () => {
    for (const check of ["missing_image", "has_image", null]) {
      const clear = listing({ catalogue_check: check, catalogue_candidates: [{ pinhuntId: "PHUK-00000002", score: 0.9 }, { pinhuntId: "PHUK-00000001", score: 0.8 }] });
      expect(autoConfirmVerdict(item(), clear, pin)).toEqual({ ok: false, reason: "listing_disagrees" });
    }
    expect(listingRankedPins(null, ["PHUK-00000003", "PHUK-00000004"])).toEqual(["PHUK-00000003", "PHUK-00000004"]);
  });

  it("marks a vague title whose first pin is the photo's pin as listing_top, not ambiguous_top_n", () => {
    const vagueTop = listing({ catalogue_check: "ambiguous" });
    expect(autoConfirmVerdict(item(), vagueTop, pin)).toEqual({ ok: true, pinhuntId: "PHUK-00000001", via: "listing_top" });
  });

  it("top-N can be set by env; 1 restores the strict rule for vague titles", () => {
    expect(ambiguousTopN({})).toBe(AUTO_CONFIRM_AMBIGUOUS_TOP_N);
    expect(ambiguousTopN({ AUTO_CONFIRM_AMBIGUOUS_TOP_N: "1" })).toBe(1);
    expect(ambiguousTopN({ AUTO_CONFIRM_AMBIGUOUS_TOP_N: " 3 " })).toBe(3);
    for (const bad of ["0", "-2", "2.5", "abc", "21", ""]) {
      expect(ambiguousTopN({ AUTO_CONFIRM_AMBIGUOUS_TOP_N: bad })).toBe(AUTO_CONFIRM_AMBIGUOUS_TOP_N);
    }
    const second = listing({ catalogue_check: "ambiguous", catalogue_candidates: [{ pinhuntId: "PHUK-00000002", score: 0.9 }, { pinhuntId: "PHUK-00000001", score: 0.8 }] });
    expect(autoConfirmVerdict(item(), second, pin, 1)).toEqual({ ok: false, reason: "listing_disagrees" });
    expect(autoConfirmVerdict(item(), second, pin, 2).ok).toBe(true);
  });
});

describe("pickAutoConfirm", () => {
  const ready = ["a", "b", "c"].map((id) => ({ row: { id }, pinhuntId: `PHUK-${id}` }));
  it("confirms every ready photo when no ids are sent (old callers)", () => {
    expect(pickAutoConfirm(ready, undefined)).toEqual(ready);
    expect(pickAutoConfirm(ready, "a")).toEqual(ready);
  });
  it("confirms only the photos the admin was shown; ones matched since wait", () => {
    expect(pickAutoConfirm(ready, ["a", "c", "z"]).map((r) => r.row.id)).toEqual(["a", "c"]);
  });
  it("confirms nothing for an empty list, and ignores non-string ids", () => {
    expect(pickAutoConfirm(ready, [])).toEqual([]);
    expect(pickAutoConfirm(ready, [1, null, "b"]).map((r) => r.row.id)).toEqual(["b"]);
  });
});

describe("parseOnlyIds", () => {
  const id = "0b9a3c5e-1f2d-4c3b-9a8e-7d6c5b4a3f21";
  it("is undefined when not sent, and keeps a list of photo ids", () => {
    expect(parseOnlyIds(undefined)).toBeUndefined();
    expect(parseOnlyIds(null)).toBeUndefined();
    expect(parseOnlyIds([id])).toEqual([id]);
    expect(parseOnlyIds([])).toEqual([]);
  });
  it("refuses anything else: not a list, non-ids, or too many", () => {
    expect(parseOnlyIds("a")).toBe("invalid");
    expect(parseOnlyIds([id, 1])).toBe("invalid");
    expect(parseOnlyIds(["../x"])).toBe("invalid");
    expect(parseOnlyIds(Array(MAX_ONLY_IDS + 1).fill(id))).toBe("invalid");
  });
});
