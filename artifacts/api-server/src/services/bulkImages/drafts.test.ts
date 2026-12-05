import { describe, expect, it } from "vitest";
import { cleanDraftEdits, draftFromListing, editionFromListing, newPinhuntId, type DraftListing } from "./drafts";

const listing = (over: Partial<DraftListing> = {}): DraftListing => ({
  title: "Disney Pin Witch Minnie LE 2000 Halloween 2025", listing_url: "https://www.ebay.com/itm/1", pin_name: "Witch Minnie",
  characters: ["Minnie Mouse"], franchise: "Disney", release_year: 2025, edition_type: "Limited Edition", edition_size: 2000,
  release_location: "Walt Disney World", series: "Halloween 2025", set_name: null, catalogue_check: "possible_new_pin", ...over,
});

describe("draft pins", () => {
  it("fills a hidden pending-review pin from the listing, pointing back to its photo", () => {
    expect(draftFromListing("item-1", "PHUK-12345678", listing())).toEqual({
      pinhuntId: "PHUK-12345678", title: "Witch Minnie", brand: "Disney", collection: "Halloween 2025", characters: ["Minnie Mouse"],
      releaseYear: 2025, limitedEditionSize: 2000, origin: "Walt Disney World", edition: "limited_edition",
      externalIdentifiers: { bulkImageItemId: "item-1", sellerListingUrl: "https://www.ebay.com/itm/1", sellerListingTitle: "Disney Pin Witch Minnie LE 2000 Halloween 2025" },
      verificationStatus: "needs_source_verification", status: "pending_review",
    });
  });

  it("falls back to the listing title, and makes no draft without a name or for a non-pin listing", () => {
    expect(draftFromListing("i", "PHUK-1", listing({ pin_name: null }))?.title).toBe("Disney Pin Witch Minnie LE 2000 Halloween 2025");
    expect(draftFromListing("i", "PHUK-1", listing({ pin_name: null, title: null }))).toBeNull();
    expect(draftFromListing("i", "PHUK-1", listing({ catalogue_check: "not_a_pin" }))).toBeNull();
    expect(draftFromListing("i", "PHUK-1", null)).toBeNull();
  });

  it("leaves out what the listing didn't say", () => {
    const d = draftFromListing("i", "PHUK-1", listing({ release_year: null, edition_size: null, edition_type: null, release_location: null, series: null, set_name: "Villains" }))!;
    expect(d).not.toHaveProperty("releaseYear");
    expect(d).not.toHaveProperty("limitedEditionSize");
    expect(d).not.toHaveProperty("edition");
    expect(d.collection).toBe("Villains");
  });

  it("maps edition wording", () => {
    expect(editionFromListing("Limited Release", null)).toBe("limited_release");
    expect(editionFromListing("LE", null)).toBe("limited_edition");
    expect(editionFromListing(null, 300)).toBe("limited_edition");
    expect(editionFromListing("Open Edition", null)).toBe("open_edition");
    expect(editionFromListing(null, null)).toBeUndefined();
  });

  it("makes PinHunt ids in the catalogue's format", () => {
    expect(newPinhuntId(() => 0)).toBe("PHUK-00000001");
    expect(newPinhuntId()).toMatch(/^PHUK-\d{8}$/);
  });

  it("keeps only sane edits on approve", () => {
    expect(cleanDraftEdits({ title: "  Witch Minnie  ", characters: "Minnie Mouse, Figaro", releaseYear: "2025", limitedEditionSize: 0, isAdmin: true }))
      .toEqual({ title: "Witch Minnie", characters: ["Minnie Mouse", "Figaro"], releaseYear: 2025 });
    expect(cleanDraftEdits({ releaseYear: 1800, limitedEditionSize: "2000" })).toEqual({ limitedEditionSize: 2000 });
    expect(cleanDraftEdits(null)).toEqual({});
  });
});
