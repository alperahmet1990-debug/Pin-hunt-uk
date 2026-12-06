import { describe, expect, it } from "vitest";
import type { CataloguePin, PinRepository } from "@workspace/pin-repository";
import { findCandidates, MAX_CANDIDATES, photoPeers, styleSynonyms } from "./scanCandidates";

const pin = (id: string) => ({ id, title: id }) as CataloguePin;

/** A repository whose searches resolve after `delayMs`, recording how many ran at once. */
function fakeRepo(results: (query: string, opts: { character?: string; limit?: number }) => CataloguePin[], delayMs = 20) {
  let running = 0;
  const stats = { calls: 0, maxConcurrent: 0 };
  const repo = {
    searchPins: async (query: string, opts: { character?: string; limit?: number }) => {
      stats.calls += 1;
      running += 1;
      stats.maxConcurrent = Math.max(stats.maxConcurrent, running);
      await new Promise((r) => setTimeout(r, delayMs));
      running -= 1;
      if (query === "boom") throw new Error("search failed");
      return results(query, opts);
    },
  } as unknown as PinRepository;
  return { repo, stats };
}

describe("findCandidates (#349)", () => {
  it("runs the searches at the same time instead of one after another", async () => {
    const { repo, stats } = fakeRepo(() => []);
    await findCandidates(repo, { characters: ["Mickey", "Minnie"], keywords: ["castle", "fireworks"] }, ["Paris"]);
    // 2 character searches + 5 term searches, all in flight together.
    expect(stats.maxConcurrent).toBeGreaterThan(1);
  });

  it("keeps the old priority order: character matches first, then terms in order", async () => {
    const { repo } = fakeRepo((query, opts) => (opts.character
      ? [pin(`char-${opts.character}`)]
      : [pin(`term-${query}`), pin("shared")]));
    const out = await findCandidates(repo, { characters: ["Mickey"], keywords: ["castle", "dumbo"] }, ["OCR text"]);
    expect(out.map((p) => p.id)).toEqual([
      "char-Mickey",
      "term-Mickey", "shared",
      "term-castle",
      "term-dumbo",
      "term-OCR text",
    ]);
  });

  it("skips failed searches and terms shorter than 3 letters", async () => {
    const { repo, stats } = fakeRepo((query) => [pin(`term-${query}`)]);
    const out = await findCandidates(repo, { characters: [], keywords: ["boom", "ok", "castle"] });
    expect(out.map((p) => p.id)).toEqual(["term-castle"]);
    expect(stats.calls).toBe(2); // "ok" is never searched
  });

  it(`caps the list at ${MAX_CANDIDATES} and falls back to a general search when nothing matched`, async () => {
    const many = Array.from({ length: 300 }, (_, i) => pin(`p${i}`));
    const { repo } = fakeRepo((query) => (query ? many.map((p) => pin(`${query}-${p.id}`)) : many));
    expect(await findCandidates(repo, { characters: [], keywords: ["aaa", "bbb"] })).toHaveLength(MAX_CANDIDATES);
    const { repo: empty } = fakeRepo((query) => (query ? [] : [pin("fallback")]));
    expect((await findCandidates(empty, { characters: [], keywords: ["zzz"] })).map((p) => p.id)).toEqual(["fallback"]);
  });
});

describe("findCandidates: big characters and misspelt titles (#944)", () => {
  // Maleficent has 400 pins; the 120-pin character search sees an arbitrary
  // slice, and "Cuties" alone matches 200 pins of every character.
  const maleficent = Array.from({ length: 400 }, (_, i) => ({ id: `mal-${i}`, title: `Maleficent ${i}` }) as CataloguePin);
  const cutiesMal = [
    { id: "cuties-mal-1", title: "Maleficent", collection: "Animated Cuties Mystery Collection Series 2" },
    { id: "cuties-mal-2", title: "Maleficent Dragon", collection: "Animated Cuties Mystery Collection Series 2" },
  ] as CataloguePin[];
  const cutiesOthers = Array.from({ length: 200 }, (_, i) => ({ id: `cuties-${i}`, title: `Cutie ${i}`, collection: "Animated Cuties" }) as CataloguePin);
  const catalogue = (query: string, opts: { character?: string; limit?: number }) => {
    const limit = opts.limit ?? 1000;
    if (opts.character === "Maleficent" && !query) return maleficent.slice(0, limit);
    if (opts.character === "Maleficent" && query.toLowerCase() === "cuties") return cutiesMal.slice(0, limit);
    if (opts.character === "Maleficent") return [];
    if (query.toLowerCase() === "cuties") return cutiesOthers.slice(0, limit);
    if (query === "Maleficent") return maleficent.slice(0, limit);
    return [];
  };

  it("a character with more than 120 pins plus a collection word puts that collection's pins first", async () => {
    const { repo } = fakeRepo(catalogue, 1);
    const out = await findCandidates(repo, { characters: ["Maleficent"], keywords: ["Cuties", "mystery"] });
    const ids = out.map((p) => p.id);
    expect(ids.slice(0, 2)).toEqual(["cuties-mal-1", "cuties-mal-2"]);
    // Without the combined search they'd never appear: the character search
    // returns an arbitrary 120 of Maleficent's 400 pins, and "Cuties" alone
    // returns 80 of the 200 Cuties pins of other characters.
    expect(ids.filter((id) => id.startsWith("cuties-mal"))).toHaveLength(2);
  });

  it("finds a title misspelt by one letter through the spelling-tolerant search", async () => {
    const malificent = { id: "PHUK-10128924", title: "Malificent", collection: "Animated Cuties Mystery Collection Series 2" } as CataloguePin;
    const { repo } = fakeRepo(catalogue, 1);
    const similar: string[] = [];
    const withSimilar = Object.assign(repo, {
      searchSimilarTitles: async (term: string) => { similar.push(term); return term === "Maleficent" ? [malificent] : []; },
    });
    const ids = (await findCandidates(withSimilar, { characters: ["Maleficent"], keywords: ["chibi"] })).map((p) => p.id);
    expect(similar).toEqual(["Maleficent"]);
    expect(ids).toContain("PHUK-10128924");
    expect(ids.indexOf("PHUK-10128924")).toBeLessThan(ids.indexOf("mal-0"));
  });

  it("works the same where the repository has no spelling-tolerant search", async () => {
    const { repo } = fakeRepo(catalogue, 1);
    const out = await findCandidates(repo, { characters: ["Maleficent"], keywords: [] });
    expect(out[0].id).toBe("mal-0");
  });
});

describe("styleSynonyms (#944)", () => {
  it("adds the catalogue's words for a style word, at most two", () => {
    expect(styleSynonyms(["chibi"])).toEqual(["cuties", "cutie"]);
    expect(styleSynonyms(["Chibi style", "horns"], 3)).toEqual(["cuties", "cutie", "kawaii"]);
    expect(styleSynonyms(["cuties", "chibi"])).toEqual(["cutie", "kawaii"]);
  });
  it("adds nothing for other words", () => {
    expect(styleSynonyms(["horns", "staff", "Sleeping Beauty"])).toEqual([]);
  });
});

describe("photoPeers (#944)", () => {
  const p = (id: string, o: Partial<CataloguePin> = {}) => ({ id, title: "Pin", characters: [], ...o }) as CataloguePin;
  const list = [
    p("a", { characters: ["Maleficent"] }),
    p("b", { characters: ["Maleficent"], imageUrl: "https://x/b.jpg" }),
    p("c", { mainCharacter: "Ursula", imageUrl: "https://x/c.jpg" }),
    p("d", { allCharacters: "Diablo; Maleficent", imageUrl: "https://x/d.jpg" }),
    p("e", { title: "Maleficent Cutie", imageUrl: "https://x/e.jpg" }),
    p("f", { characters: ["Maleficent"], imageUrl: "https://x/f.jpg" }),
  ];
  it("keeps candidate order, needs a photo and the character, skips excluded, caps", () => {
    expect(photoPeers(list, ["maleficent"], new Set(), 3).map((x) => x.id)).toEqual(["b", "d", "e"]);
    expect(photoPeers(list, ["Maleficent"], new Set(["b"]), 2).map((x) => x.id)).toEqual(["d", "e"]);
  });
  it("returns nothing without a character", () => {
    expect(photoPeers(list, [], new Set())).toEqual([]);
  });
  it("puts the ones whose title or set match the description's words first, style synonyms included", () => {
    const peers = [
      p("v1", { characters: ["Maleficent"], collection: "Villains Frames", imageUrl: "https://x/1.jpg" }),
      p("v2", { characters: ["Maleficent"], collection: "Sleeping Beauty 65th", imageUrl: "https://x/2.jpg" }),
      p("cu", { characters: ["Maleficent"], collection: "Animated Cuties Mystery Collection Series 2", imageUrl: "https://x/3.jpg" }),
    ];
    expect(photoPeers(peers, ["Maleficent"], new Set(), 2, ["chibi", "horns"]).map((x) => x.id)).toEqual(["cu", "v1"]);
    expect(photoPeers(peers, ["Maleficent"], new Set(), 1, ["Sleeping Beauty"]).map((x) => x.id)).toEqual(["v2"]);
  });
});
