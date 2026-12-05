import { describe, expect, it } from "vitest";
import { autoConfirmTarget, autoConfirmVerdict, listingBestPin, type AutoConfirmItem, type AutoConfirmListing } from "./autoConfirm";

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
    expect(autoConfirmVerdict(item(), listing(), pin)).toEqual({ ok: true, pinhuntId: "PHUK-00000001" });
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
});
