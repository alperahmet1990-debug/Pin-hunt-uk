// Listing-first catalogue match: cases from the 30 Nov disneypinlocators23 pilot.
// Catalogue rows are trimmed copies of the staging rows involved; the fake
// queryPins follows the CLI's semantics (LE equality, year range, every word
// in some catalogue field, at most 300 rows).
import { describe, expect, it } from "vitest";
import {
  PREMATCH_VERSION, characterLexicon, extractAttributes, listingKey, normaliseWords, prematchItem, scoreCandidate,
  searchWords, seriesOf,
} from "./seller-images.mjs";

const pin = (id, title, collection, origin, year, le, extra = {}) => ({
  pinhunt_id: id, title, collection, brand: "Disney", origin, main_character: null, all_characters: null,
  release_year: year, limited_edition_size: le, image_url: null, ...extra,
});
const fields = (p) => [p.title, p.brand, p.collection, p.main_character, p.all_characters, p.origin].filter(Boolean).join(" ").toLowerCase();
const fakeQuery = (pins) => async ({ editionSize, years, words }) => pins.filter((p) =>
  (!editionSize || p.limited_edition_size === editionSize)
  && (!years || (p.release_year != null && p.release_year >= years[0] && p.release_year <= years[1]))
  && (!words || words.every((w) => fields(p).includes(w)))).slice(0, 300);
const item = (title) => ({ title, ...extractAttributes({ title }) });
const lexicon = characterLexicon(["Rabbit", "Roo", "Winnie the Pooh", "Dr. Facilier", "Judy Hopps", "Nick Wilde", "Rapunzel", "Chip", "Dale", "Yzma"]);
const match = (title, pins) => prematchItem(item(title), fakeQuery(pins), { lexicon });

describe("words", () => {
  it("drops possessive 's instead of gluing it on", () => {
    expect(normaliseWords("Disneyland's Sleeping Beauty's Castle")).toEqual(["disneyland", "sleeping", "beauty", "castle"]);
  });

  it("searches characters first and film names last, never codes", () => {
    const key = listingKey(item("Disney 2024 DEC Best Are the Best Zootopia Judy & Nick LE 300 pin"), lexicon);
    expect(searchWords(key).slice(0, 2)).toEqual(["judy", "nick"]);
    expect(searchWords(key).at(-1)).toBe("zootopia");
    expect(searchWords(key)).not.toContain("dec");
  });

  it("reads words glued to a year or LE size", () => {
    const words = listingKey(item("Disney WDI D23 2024Hero vs Villains Sword in the Stone Mim & Merlin LE 400 pin")).tokens.map((t) => t.word);
    expect(words).toContain("hero");
    expect(listingKey(item("Mulan Ping Spinner LE300 Pin")).tokens.map((t) => t.word)).not.toContain("le300");
  });

  it("matches plurals, split compounds and one-letter typos", () => {
    const k = (t) => listingKey(item(t));
    expect(scoreCandidate(k("Paint Jar Rabbit LE 400"), pin("A", "Yellow Paint Jars — Rabbit", null, null, null, null)))
      .toBeGreaterThan(scoreCandidate(k("Paint Jar Rabbit LE 400"), pin("B", "Yellow Paint Pots — Rabbit", null, null, null, null)));
    expect(scoreCandidate(k("Filmstrip Dalmatians"), pin("A", "Dalmatians", "Anniversary Film Strip Series", null, null, null)))
      .toBeGreaterThan(scoreCandidate(k("Filmstrip Dalmatians"), pin("B", "Dalmatians", "Anniversary Series", null, null, null)));
    expect(scoreCandidate(k("aDrobs Roo"), pin("A", "Roo", "aDorbs", null, null, null)))
      .toBeGreaterThan(scoreCandidate(k("aDrobs Roo"), pin("B", "Roo", "Minis", null, null, null)));
  });
});

describe("pilot cases", () => {
  it("Filmstrip 101 Dalmatians: the film-strip pin, not its 60th-anniversary siblings", async () => {
    const r = await match("Disney WDI 2021 Filmstrip 101 Dalmatians 60th Anniversary LE 250 pin", [
      pin("PHUK-10040401", "101 Dalmatians 60th Anniversary", "Anniversary Film Strip Series", "Walt Disney Imagineering", 2021, 250),
      pin("PHUK-10040408", "Pongo and Perdita Set", "101 Dalmatians 60th Anniversary", "Walt Disney Imagineering", 2021, 250),
      pin("PHUK-10040402", "Dalmatian Puppies Sleeping (Pin #1)", "101 Dalmatians 60th Anniversary", "Walt Disney Imagineering", 2021, 250),
    ]);
    expect(r.candidates[0].pinhuntId).toBe("PHUK-10040401");
    expect(r.strong).toBe(true);
  });

  it("Sleeping Beauty Castle 2008: the castle pin, not Chip & Dale from a 'Sleeping Beauty's Castle' series", async () => {
    const r = await match("Disney 2008 Disneyland's Sleeping Beauty Castle LE 1000 Cast Exclusive Pin", [
      pin("PHUK-10102979", "Chip & Dale", "Happy Holidays 2008: Sleeping Beauty's Castle", "Disneyland Resort", 2008, 1000, { main_character: "Chip" }),
      pin("PHUK-10061226", "Sleeping Beauty Castle", "Disney Dreams Collection", "Disneyland Resort", 2008, 1000),
      pin("PHUK-10061234", "Retro Castle with Disneyland Marquee", "Disney Dreams Collection", "Disneyland Resort", 2008, 1000),
    ]);
    expect(r.candidates[0].pinhuntId).toBe("PHUK-10061226");
  });

  it("Facilier DLP glow: found although the catalogue says 2021 (listing 2020) and has no LE size", async () => {
    const r = await match("Disney 2020 DLP Glow in Dark Dr. Facilier Princess & the Frog LE 500 pin box", [
      pin("PHUK-10035372", "Waitress Tiana (CHASER)", "Character Connection Mystery Collection - Princess and the Frog Puzzle", "Multiple", 2020, 500),
      pin("PHUK-10036296", "Prince Naveen (CHASER)", "Character Connection Mystery Collection - Princess and the Frog Puzzle", "Multiple", 2020, 500),
      pin("PHUK-10056924", "Dr. Facilier", "Glow in the Dark Villains", "Disneyland Resort Paris", 2021, null, { main_character: "Dr. Facilier" }),
    ]);
    expect(r.candidates[0].pinhuntId).toBe("PHUK-10056924");
  });

  it("Rapunzel DSSH: the DSSH stained-glass pin ahead of the PALM one", async () => {
    const r = await match("Disney DSSH Rapunzel Stained Glass Lantern LE 300 Pin", [
      pin("PHUK-10058990", "Rapunzel", "Pink A La Mode (PALM) - Princess Stained Glass", "Disney Licensed", 2023, 300),
      pin("PHUK-10020206", "Rapunzel Stained Glass", "Tangled", "Disney Studio Store Hollywood / Soda Fountain", 2010, 300),
    ]);
    expect(r.candidates[0].pinhuntId).toBe("PHUK-10020206");
  });

  it("Paint Jar Rabbit: Rabbit is shortlisted with Pooh, and the series goes to the matcher", async () => {
    const series = "D23 Expo 2024: The Color Shades of Magic";
    const r = await match("Disney 2024 DEC Paint Jar Rabbit Winnie the Pooh LE 400 pin", [
      pin("PHUK-10082227", "Winnie the Pooh", series, "Disney Employee Center", 2024, 400, { main_character: "Winnie the Pooh" }),
      pin("PHUK-10082228", "Yellow Paint Jars — Rabbit", series, "Disney Employee Center", 2024, 400, { main_character: "Rabbit" }),
      pin("PHUK-10082070", "Purple Paint Jars — Yzma", series, "Disney Employee Center", 2024, 400, { main_character: "Yzma" }),
      pin("PHUK-10061754", "Rabbit & Kessie", "DSSH - Winnie the Pooh Ice Cream Train", "Disney Studio Store Hollywood / Soda Fountain", 2023, 400),
    ]);
    const ids = r.candidates.map((c) => c.pinhuntId);
    expect(ids.indexOf("PHUK-10082228")).toBeLessThan(2);
    expect(ids.indexOf("PHUK-10082228")).toBeLessThan(ids.indexOf("PHUK-10082070"));
    expect(r.sets).toContain(series);
  });

  it("Dr. Teeth: text can't name 'The Electric Mayhem', so the whole series is handed to the matcher", async () => {
    const series = "D23 Expo 2026: The Muppet Show 50th Anniversary Frames";
    const r = await match("Disney 2026 WDI 50th Anniversary Muppet Show Dr. Teeth LE 400 pin", [
      pin("PHUK-10123535", "Kermit the Frog", series, "Walt Disney Imagineering", 2026, 400),
      pin("PHUK-10123542", "The Electric Mayhem", series, "Walt Disney Imagineering", 2026, 400),
      pin("PHUK-10123544", "Statler and Waldorf", series, "Walt Disney Imagineering", 2026, 400),
    ]);
    expect(r.strong).toBe(false);
    expect(r.sets).toEqual([series]);
  });

  it("a pin that isn't catalogued never looks certain", async () => {
    const r = await match("Disney HKDL 2008 Angel as Ariel on Seahorse Lilo & Stitch Pin Little Mermaid", [
      pin("PHUK-10120461", "Cinderella with Major, Belle with Philippe, and Ariel with a Seahorse", "HKDL Princesses and Horses Pin #1", "Hong Kong Disneyland", 2008, null),
      pin("PHUK-10051626", "Little Mermaid", "Stitch Invasion - Gold Frame", "Disney Store Japan", 2007, 250),
    ]);
    expect(r.strong).toBe(false);
  });

  it("the earlier right answers stay right (Statler & Waldorf)", async () => {
    const series = "D23 Expo 2026: The Muppet Show 50th Anniversary Frames";
    const r = await match("Disney 2026 WDI 50th Anniversary Muppet Show Statler & Waldorf LE 400 pin", [
      pin("PHUK-10123544", "Statler and Waldorf", series, "Walt Disney Imagineering", 2026, 400),
      pin("PHUK-10123540", "Fozzie's Stand-Up", series, "Walt Disney Imagineering", 2026, 400),
      pin("PHUK-10126928", "Statler", "The Muppet Show 50th Anniversary D23 Exclusive Mystery Pin Set", "Disney Fan Club", 2026, null),
    ]);
    expect(r.candidates[0].pinhuntId).toBe("PHUK-10123544");
    expect(r.strong).toBe(true);
  });
});

describe("stored candidates", () => {
  it("carry the scoring version and series, so stale ones are recomputed", async () => {
    const r = await match("Disney DSSH Rapunzel Stained Glass Lantern LE 300 Pin", [
      pin("PHUK-10020206", "Rapunzel Stained Glass", "Tangled", "Disney Studio Store Hollywood / Soda Fountain", 2010, 300),
    ]);
    expect(r.candidates[0]).toMatchObject({ v: PREMATCH_VERSION, collection: "Tangled" });
    expect(seriesOf([{ collection: "Unknown Series", score: 1 }, { collection: "Tangled", score: 0.7 }])).toEqual(["Tangled"]);
  });
});

describe("database trouble", () => {
  it("a failed catalogue query leaves the listing unchecked: never skipped, drafted or called strong", async () => {
    const rows = [pin("PHUK-10020206", "Rapunzel Stained Glass", "Tangled", "Disney Studio Store Hollywood / Soda Fountain", 2010, 300)];
    let n = 0;
    const flaky = async (q) => { n++; if (n === 1) throw new Error("canceling statement due to statement timeout"); return fakeQuery(rows)(q); };
    const r = await prematchItem(item("Disney DSSH Rapunzel Stained Glass Lantern LE 300 Pin"), flaky, { lexicon });
    expect(r).toMatchObject({ check: "unchecked", strong: false, failedQueries: 1 });
    expect(r.candidates[0].pinhuntId).toBe("PHUK-10020206"); // still useful as a matcher hint
  });

  it("a skipped search (null: words too short for the index) with nothing found is unchecked, not a new pin", async () => {
    const r = await prematchItem(item("Disney Dug Up Pin"), async () => null, { lexicon });
    expect(r).toMatchObject({ check: "unchecked", strong: false });
    expect(r.skippedQueries).toBeGreaterThan(0);
  });

  it("a skipped search doesn't hide a clear match found by the other searches", async () => {
    const rows = [pin("PHUK-10020206", "Rapunzel Stained Glass", "Tangled", "Disney Studio Store Hollywood / Soda Fountain", 2010, 300)];
    const partial = async (q) => (q.editionSize ? fakeQuery(rows)(q) : null);
    const r = await prematchItem(item("Disney DSSH Rapunzel Stained Glass Lantern LE 300 Pin"), partial, { lexicon });
    expect(r.check).not.toBe("possible_new_pin");
    expect(r.candidates[0].pinhuntId).toBe("PHUK-10020206");
  });
});

describe("pin accessories", () => {
  it("are not pins, even in a pins category or when the title says pin", async () => {
    const { pinVerdict } = await import("./seller-images.mjs");
    for (const title of ["Disney PINFOLIO mini board Haunted Mansion", "Pin trading board Mickey", "Disney pin display case", "Ita bag pin bag Stitch", "Cork board with 10 pins"]) {
      expect(pinVerdict({ title, category: "Other Disney Pins & Patches" }).pin).toBe(false);
    }
    // But a pin of a board or a book is still a pin.
    expect(pinVerdict({ title: "Disney Stitch surfboard LE 500 pin", category: "Other Disney Pins & Patches" }).pin).toBe(true);
    expect(pinVerdict({ title: "Belle reading a book pin", category: "Other Disney Pins & Patches" }).pin).toBe(true);
  });
});
