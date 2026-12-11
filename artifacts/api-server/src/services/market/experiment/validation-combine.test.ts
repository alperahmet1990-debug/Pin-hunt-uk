/**
 * One validation page for both experiments: combine (prefixed ids, carried
 * judgements, duplicates shown once) and split (original ids, merge rule).
 */
import { describe, expect, it } from "vitest";
import { VALIDATION_COLUMNS, readJudgements, toCsv, parseCsv } from "./analyse";
import { MIXED_COLUMNS, combineValidation, splitValidation } from "./validation-combine";

type Row = Partial<Record<(typeof VALIDATION_COLUMNS)[number], string>>;
const sheet = (rows: Row[]) => [[...VALIDATION_COLUMNS], ...rows.map(r => VALIDATION_COLUMNS.map(c => r[c] ?? ""))];
const img = "https://img.example/x.jpg";

const sold = sheet([
  { id: "PHUK-1|11", decision: "accepted", pinhunt_id: "PHUK-1", listing_url: "https://www.ebay.com/itm/11", pin_image_url: img, listing_image_url: img },
  { id: "PHUK-2|12", decision: "rejected", pinhunt_id: "PHUK-2", listing_url: "https://www.ebay.co.uk/itm/12", pin_image_url: img },
]);
const active = sheet([
  { id: "PHUK-1|21", decision: "accepted", pinhunt_id: "PHUK-1", listing_url: "https://www.vinted.co.uk/items/21", pin_image_url: img, listing_image_url: img },
  // Same pin and listing as the sold sheet's first row: shown once.
  { id: "PHUK-1|11", decision: "accepted", pinhunt_id: "PHUK-1", listing_url: "https://www.ebay.com/itm/11", pin_image_url: img, listing_image_url: img },
  { id: "PHUK-3|23", decision: "rejected", pinhunt_id: "PHUK-3", listing_url: "https://www.vinted.fr/items/23", listing_image_url: img },
]);

describe("combineValidation", () => {
  it("prefixes ids, fills listing_kind, de-duplicates and counts", () => {
    const { records, stats } = combineValidation({ sold, active });
    expect(records.map(r => [r.id, r.listing_kind])).toEqual([
      ["sold:PHUK-1|11", "sold"], ["sold:PHUK-2|12", "sold"], ["active:PHUK-1|21", "active"], ["active:PHUK-3|23", "active"],
    ]);
    expect(stats).toMatchObject({ sold: 2, active: 2, accepted: { sold: 1, active: 1 }, rejected: { sold: 1, active: 1 }, carried: 0, deduplicated: 1 });
    expect(stats).toMatchObject({ missingPinImage: 1, missingListingImage: 1, missingEither: 2 });
    expect(Object.keys(records[0])).toEqual([...MIXED_COLUMNS]);
  });

  it("carries earlier judgements so nothing is judged twice, including onto a de-duplicated item", () => {
    const soldResults = sheet([{ id: "PHUK-2|12", judgement: "wrong", notes: "fake" }]);
    const activeResults = sheet([{ id: "PHUK-1|11", judgement: "correct" }, { id: "PHUK-3|23", judgement: "" }]);
    const { records, stats } = combineValidation({ sold, active, soldResults, activeResults });
    const by = new Map(records.map(r => [r.id, r]));
    expect(by.get("sold:PHUK-2|12")).toMatchObject({ judgement: "wrong", notes: "fake" });
    expect(by.get("sold:PHUK-1|11")!.judgement).toBe("correct");
    expect(by.get("active:PHUK-3|23")!.judgement).toBe("");
    expect(stats.carried).toBe(2);
  });
});

describe("splitValidation", () => {
  const exportOf = (judge: Record<string, string>) => {
    const { records } = combineValidation({ sold, active });
    return [[...MIXED_COLUMNS], ...records.map(r => MIXED_COLUMNS.map(c => (c === "judgement" ? judge[r.id] ?? "" : r[c])))];
  };

  it("round-trips to each experiment's results with original ids that analyse reads", () => {
    const combined = exportOf({ "sold:PHUK-1|11": "correct", "sold:PHUK-2|12": "wrong", "active:PHUK-1|21": "unsure", "active:PHUK-3|23": "wrong" });
    const r = splitValidation({ combined: parseCsv(toCsv(combined)), sold, active });
    const s = readJudgements(toCsv(r.soldResults));
    const a = readJudgements(toCsv(r.activeResults));
    expect([...s]).toEqual([["PHUK-1|11", "correct"], ["PHUK-2|12", "wrong"]]);
    // The de-duplicated active row gets the judgement of the item it was shown as.
    expect([...a]).toEqual([["PHUK-1|21", "unsure"], ["PHUK-1|11", "correct"], ["PHUK-3|23", "wrong"]]);
    expect(r.soldResults[0]).toEqual([...VALIDATION_COLUMNS]);
    expect(r.judged).toEqual({ sold: 2, active: 3 });
  });

  it("never replaces a non-empty judgement or note with an empty one", () => {
    const combined = exportOf({ "sold:PHUK-1|11": "wrong" });
    const soldResults = sheet([{ id: "PHUK-2|12", judgement: "correct", notes: "kept" }, { id: "PHUK-1|11", judgement: "correct" }]);
    const r = splitValidation({ combined, sold, active, soldResults });
    const s = readJudgements(toCsv(r.soldResults));
    expect(s.get("PHUK-2|12")).toBe("correct");
    expect(s.get("PHUK-1|11")).toBe("wrong");
    expect(r.soldResults.find(x => x[0] === "PHUK-2|12")![VALIDATION_COLUMNS.indexOf("notes")]).toBe("kept");
  });
});
