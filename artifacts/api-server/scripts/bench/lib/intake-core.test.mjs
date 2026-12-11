import { describe, expect, it } from "vitest";
import {
  autoSegments, caseIdFor, contactSheetHtml, dedupeByHash, finalSegments, hammingDistance, leakage,
  nearDuplicates, normaliseCatalogueRow, parseCsv, parseLabels, parsePhotoName, resolveCase, splitFor, unusedLabels,
} from "./intake-core.mjs";

describe("photo names", () => {
  it("reads PinHunt ids, numbered extras and UNKNOWN_ photos", () => {
    expect(parsePhotoName("PHUK-00012345.jpg")).toEqual({ kind: "pin", pinhuntId: "PHUK-00012345" });
    expect(parsePhotoName("PHUK-00012345_2.JPG")).toEqual({ kind: "pin", pinhuntId: "PHUK-00012345" });
    expect(parsePhotoName("phuk-00012345_in hand.heic")).toEqual({ kind: "pin", pinhuntId: "PHUK-00012345" });
    expect(parsePhotoName("UNKNOWN_stitch-fake.png")).toEqual({ kind: "unknown" });
  });
  it("leaves other photos for labels.csv, skips non-photos and flags iCloud placeholders", () => {
    expect(parsePhotoName("IMG_1234.jpg")).toEqual({ kind: "unnamed" });
    expect(parsePhotoName("PHUK-123.txt").kind).toBe("skip");
    expect(parsePhotoName("labels.csv").kind).toBe("skip");
    expect(parsePhotoName(".DS_Store").kind).toBe("skip");
    expect(parsePhotoName("_intake").kind).toBe("skip");
    expect(parsePhotoName(".PHUK-00000001.HEIC.icloud").kind).toBe("problem");
    expect(parsePhotoName("PHUK-ABC.jpg")).toEqual({ kind: "unnamed" });
  });
  it("makes a file-safe case id", () => {
    expect(caseIdFor("PHUK-00012345_in hand.heic")).toBe("PHUK-00012345_in_hand");
  });
});

describe("labels.csv", () => {
  it("parses quoted CSV", () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\n\n')).toEqual([["a", "b"], ["x, y", 'say "hi"']]);
  });

  it("reads overrides, tags, confidence and alternates, and reports mistakes", () => {
    const { labels, problems } = parseLabels([
      "Filename,PinHunt ID,Segments,Conditions,Notes,label_confidence,alternates",
      "IMG_1.jpg,phuk-00000007,rare;Paris,in hand;low-light,glitter,probable,PHUK-00000008",
      "UNKNOWN_x.jpg,UNKNOWN,,,,,",
      "IMG_2.jpg,not-an-id,,,,,",
      "IMG_3.jpg,PHUK-1,shiny,upside_down,,maybe,nope",
      "IMG_1.jpg,PHUK-2,,,,,",
    ].join("\n"));
    expect(labels.get("IMG_1.jpg")).toMatchObject({
      pinhuntId: "PHUK-00000007", segments: ["rare", "paris"], conditions: ["in_hand", "low_light"],
      notes: "glitter", labelConfidence: "probable", alternates: ["PHUK-00000008"],
    });
    expect(labels.get("UNKNOWN_x.jpg")).toMatchObject({ pinhuntId: null });
    expect(labels.has("IMG_2.jpg")).toBe(false);
    expect(labels.get("IMG_3.jpg")).toMatchObject({ pinhuntId: "PHUK-1", segments: [], conditions: [] });
    const text = problems.join("\n");
    expect(text).toMatch(/line 4: "not-an-id" isn't a PinHunt id/);
    expect(text).toMatch(/unknown segment "shiny"/);
    expect(text).toMatch(/unknown condition "upside_down"/);
    expect(text).toMatch(/label_confidence must be certain or probable/);
    expect(text).toMatch(/alternates must be PinHunt ids \(nope\)/);
    expect(text).toMatch(/IMG_1.jpg is listed twice/);
  });

  it("needs a filename column", () => {
    expect(parseLabels("pinhunt_id\nPHUK-1").problems[0]).toMatch(/no "filename" column/);
  });

  it("finds rows with no matching photo", () => {
    const { labels } = parseLabels("filename,pinhunt_id\nA.jpg,PHUK-1\nB.jpg,PHUK-2");
    expect(unusedLabels(labels, ["A.jpg"])).toEqual(["B.jpg"]);
  });
});

describe("resolveCase", () => {
  it("takes the id from the name, or from labels.csv (which wins)", () => {
    expect(resolveCase("PHUK-00000001_2.jpg").case).toMatchObject({ id: "PHUK-00000001_2", truthId: "PHUK-00000001", unknown: false, labelSource: "filename", labelConfidence: "certain" });
    expect(resolveCase("PHUK-00000001.jpg", { pinhuntId: "PHUK-00000009" }).case.truthId).toBe("PHUK-00000009");
    expect(resolveCase("IMG_1.jpg", { pinhuntId: "PHUK-00000002" }).case.truthId).toBe("PHUK-00000002");
    expect(resolveCase("PHUK-00000001.jpg", { pinhuntId: null }).case).toMatchObject({ truthId: null, unknown: true });
    expect(resolveCase("UNKNOWN_a.jpg").case).toMatchObject({ truthId: null, unknown: true });
  });
  it("refuses a photo nothing names", () => {
    expect(resolveCase("IMG_1.jpg").problem).toMatch(/rename it PHUK-/);
    expect(resolveCase("IMG_1.jpg", { segments: ["rare"] }).problem).toBeTruthy();
    expect(resolveCase("notes.txt").skip).toBeTruthy();
  });
});

describe("segments from catalogue metadata", () => {
  const meta = (o) => normaliseCatalogueRow({ pinhunt_id: "PHUK-1", image_url: "https://x/1.jpg", ...o });
  it("tags Loungefly, Paris, international, limited editions, missing pictures and big sets", () => {
    expect(autoSegments(meta({ brand: "Loungefly" }))).toContain("loungefly");
    expect(autoSegments(meta({ origin: "Disneyland Paris" }))).toEqual(["paris"]);
    expect(autoSegments(meta({ origin: "Walt Disney World" }))).toEqual(["international"]);
    expect(autoSegments(meta({ origin: "Disney Store UK" }))).toEqual([]);
    expect(autoSegments(meta({ edition_type: "Limited Edition" }))).toEqual(["limited_edition"]);
    expect(autoSegments(meta({ limited_edition_size: 500 }))).toEqual(["limited_edition"]);
    expect(autoSegments(meta({ edition_type: "Open Edition" }))).toEqual([]);
    expect(autoSegments(meta({ image_url: null }))).toEqual(["missing_image"]);
    expect(autoSegments(meta({ image_url: null, has_reference_image: true }))).toEqual([]);
    expect(autoSegments(meta({ collection_size: 8 }))).toEqual(["similar_variants"]);
    expect(autoSegments(null, ["backing_card"])).toEqual(["backing_card"]);
  });
  it("adds common unless rare or limited, in a fixed order", () => {
    expect(finalSegments([], ["paris"])).toEqual(["common", "paris"]);
    expect(finalSegments(["rare"], ["paris"])).toEqual(["rare", "paris"]);
    expect(finalSegments([], ["limited_edition"])).toEqual(["limited_edition"]);
  });
});

describe("hashes, duplicates and leakage", () => {
  it("drops exact duplicates, keeping the first by name", () => {
    const { kept, duplicates } = dedupeByHash([
      { originalFile: "PHUK-2.jpg", sha256: "a" }, { originalFile: "PHUK-1.jpg", sha256: "a" }, { originalFile: "PHUK-3.jpg", sha256: "b" },
    ]);
    expect(kept.map((k) => k.originalFile)).toEqual(["PHUK-1.jpg", "PHUK-3.jpg"]);
    expect(duplicates).toEqual([{ file: "PHUK-2.jpg", sameAs: "PHUK-1.jpg" }]);
  });
  it("finds near-identical photos", () => {
    expect(hammingDistance("ffffffffffffffff", "fffffffffffffff0")).toBe(4);
    expect(nearDuplicates([{ id: "a", dhash: "ffffffffffffffff" }, { id: "b", dhash: "fffffffffffffffe" }, { id: "c", dhash: "0000000000000000" }]))
      .toEqual([{ a: "a", b: "b", distance: 1 }]);
  });
  it("flags leakage at distance ≤ 6, and says when it couldn't check", () => {
    expect(leakage("ffffffffffffffff", "ffffffffffffffc0")).toEqual({ checked: true, distance: 6, flagged: true });
    expect(leakage("ffffffffffffffff", "ffffffffffffff80")).toEqual({ checked: true, distance: 7, flagged: false });
    expect(leakage("ffffffffffffffff", null)).toEqual({ checked: false, distance: null, flagged: false });
  });
  it("splits by pin, about 30% dev, the same every time", () => {
    expect(splitFor("PHUK-00000001")).toBe(splitFor("PHUK-00000001"));
    const dev = Array.from({ length: 2000 }, (_, i) => splitFor(`PHUK-${i}`)).filter((s) => s === "dev").length;
    expect(dev / 2000).toBeGreaterThan(0.25);
    expect(dev / 2000).toBeLessThan(0.35);
  });
});

describe("contact sheet", () => {
  it("escapes text and shows flags", () => {
    const html = contactSheetHtml({
      createdAt: "2026-12-11", catalogue: { source: "none" },
      counts: { cases: 1, known: 1, unknown: 0, excluded: 1 },
      problems: [{ file: "IMG_9.jpg", reason: "the name doesn't say which pin" }], duplicates: [],
      cases: [{ id: "PHUK-1", file: "photos/PHUK-1.jpg", originalFile: "PHUK-1.jpg", truthId: "PHUK-1", unknown: false, segments: ["common"], conditions: [], notes: "<script>x</script>", split: "test", exclude: true, excludeReasons: ["leakage"], warnings: [], catalogue: null, catalogueImage: null, leakage: { checked: true, distance: 2 } }],
    });
    expect(html).toContain("photos/PHUK-1.jpg");
    expect(html).toContain("excluded: leakage");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>x");
    expect(html).toContain("IMG_9.jpg");
  });
});
