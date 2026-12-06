import { describe, expect, it } from "vitest";
import type { CataloguePin, PinRepository } from "@workspace/pin-repository";
import { SEARCH_CACHE_MS, findBoardCandidates, withSearchCache } from "./candidates";

// A 116k-style catalogue in miniature: a character on its own matches far
// more pins than the search returns, and so does a keyword on its own; only
// the two together find the pin on the board.

const pin = (id: string, title: string, characters: string[] = []): CataloguePin =>
  ({ id, title, brand: "Disney", collection: "", characters, mainCharacter: characters[0] } as unknown as CataloguePin);

const groguPins = Array.from({ length: 120 }, (_, i) => pin(`G-${i}`, `Grogu pin ${i}`, ["Grogu"]));
const podPins = Array.from({ length: 80 }, (_, i) => pin(`P-${i}`, `Pod racer ${i}`, ["Anakin"]));
const target = pin("PHUK-TARGET", "Grogu in Pod", ["Grogu"]);

function repo(calls: Array<{ q: string; character?: string }>): PinRepository {
  return {
    searchPins: async (q: string, f: { character?: string } = {}) => {
      calls.push({ q, character: f.character });
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      if (f.character === "Grogu" && words.join(" ") === "pod") return [target];
      if (!f.character && words.includes("grogu") && words.includes("pod")) return [target];
      if (f.character === "Grogu" && words.length === 0) return groguPins;
      if (words.join(" ") === "grogu") return groguPins;
      if (words.join(" ") === "pod") return podPins;
      return [];
    },
  } as unknown as PinRepository;
}

describe("findBoardCandidates", () => {
  it("puts the character + keyword matches first, within the cap", async () => {
    const calls: Array<{ q: string; character?: string }> = [];
    const out = await findBoardCandidates(repo(calls), { characters: ["Grogu"], keywords: ["pod", "Grogu"] }, [], 150);
    expect(out[0].id).toBe("PHUK-TARGET");
    expect(out.length).toBeLessThanOrEqual(150);
    // The character name isn't repeated as a "specific" keyword.
    expect(calls).toContainEqual({ q: "pod", character: "Grogu" });
    expect(calls).not.toContainEqual({ q: "Grogu", character: "Grogu" });
  });

  it("would have missed it with the broad search alone", async () => {
    // Same data through the scan's search order: 120 Grogu + 80 pod pins fill a 150 cap first.
    const out = await findBoardCandidates(repo([]), { characters: [], keywords: ["Grogu", "pod"] }, [], 150);
    expect(out.map((p) => p.id)).not.toContain("PHUK-TARGET");
  });

  it("searches printed text on its own, after the narrow matches and before the broad ones", async () => {
    const r = {
      searchPins: async (q: string, f: { character?: string } = {}) => {
        if (q === "GROGU 2022") return [pin("PHUK-TEXT", "Grogu 2022 limited")];
        if (q === "pod" && f.character === "Grogu") return [target];
        if (q === "Grogu pod") return [];
        return groguPins; // the broad searches
      },
    } as unknown as PinRepository;
    const out = await findBoardCandidates(r, { characters: ["Grogu"], keywords: ["pod"] }, ["GROGU 2022"], 150);
    expect(out.map((p) => p.id).slice(0, 2)).toEqual(["PHUK-TARGET", "PHUK-TEXT"]);
  });

  it("keeps going when searches fail", async () => {
    const r = { searchPins: () => { throw new Error("db down"); } } as unknown as PinRepository;
    await expect(findBoardCandidates(r, { characters: ["Grogu"], keywords: ["pod"] }, ["x y z"], 150)).resolves.toEqual([]);
  });

  it("searches the board's set first, where a character-only title is enough", async () => {
    const meeko = { ...pin("PHUK-10122801", "Meeko", ["Meeko"]), collection: "Tails of Friendship" } as CataloguePin;
    const nana = { ...pin("PHUK-NANA", "Nana - London Exclusive", ["Nana"]), collection: "Tails of Friendship" } as CataloguePin;
    const otherMeekos = Array.from({ length: 200 }, (_, i) => pin(`M-${i}`, "Meeko", ["Meeko"]));
    const calls: string[] = [];
    const r = {
      searchPins: async (q: string, f: { character?: string; collection?: string } = {}) => {
        calls.push(`${q}|${f.character ?? ""}|${f.collection ?? ""}`);
        if (f.collection === "Tails of Friendship") {
          if (f.character === "Meeko" || q === "Meeko") return [meeko];
          return [meeko, nana];
        }
        if (f.collection) return [];
        if (q.toLowerCase().includes("friendship")) return [meeko, nana];
        return otherMeekos; // every other search: hundreds of pins titled "Meeko"
      },
    } as unknown as PinRepository;
    const out = await findBoardCandidates(r, { characters: ["Meeko"], keywords: ["silver frame"] }, [], 150, ["tails friendship"]);
    expect(out[0].id).toBe("PHUK-10122801");
    expect(out.map((p) => p.id)).toContain("PHUK-NANA");
    // The typed name was resolved to the exact collection and searched by it.
    expect(calls).toContain("Meeko||Tails of Friendship");
    // Without the set, the right one is lost among the same-titled pins.
    const without = await findBoardCandidates(r, { characters: ["Meeko"], keywords: ["silver frame"] }, [], 150);
    expect(without.map((p) => p.id)).not.toContain("PHUK-10122801");
  });

  it("doesn't let big sets push the narrow matches out", async () => {
    const setPins = (name: string) => Array.from({ length: 60 }, (_, i) => ({ ...pin(`${name}-${i}`, `${name} ${i}`, ["Someone"]), collection: name }) as CataloguePin);
    const r = {
      searchPins: async (q: string, f: { character?: string; collection?: string } = {}) => {
        if (f.collection) return f.character || q ? [] : setPins(f.collection);
        if (f.character === "Grogu" && q === "pod") return [target];
        return [];
      },
    } as unknown as PinRepository;
    const out = await findBoardCandidates(r, { characters: ["Grogu"], keywords: ["pod"] }, [], 150, ["Set A", "Set B", "Set C", "Set D", "Set E"]);
    expect(out.map((p) => p.id)).toContain("PHUK-TARGET");
    // The rest of the sets fill at most 40% of the candidates.
    expect(out.filter((p) => p.collection.startsWith("Set")).length).toBeLessThanOrEqual(60);
  });

  it("falls back to the typed words when no collection fits", async () => {
    const calls: string[] = [];
    const r = {
      searchPins: async (q: string, f: { character?: string; collection?: string } = {}) => {
        calls.push(`${q}|${f.character ?? ""}|${f.collection ?? ""}`);
        return [];
      },
    } as unknown as PinRepository;
    await findBoardCandidates(r, { characters: ["Stitch"], keywords: [] }, [], 150, ["Made Up Set"]);
    expect(calls).toContain("Made Up Set Stitch||");
    expect(calls).toContain("Made Up Set|Stitch|");
  });

  it("puts look-alikes first but keeps room for the text matches", async () => {
    const lookalikes = Array.from({ length: 30 }, (_, i) => pin(`L-${i}`, `Look-alike ${i}`, ["Someone"]));
    const out = await findBoardCandidates(repo([]), { characters: ["Grogu"], keywords: ["pod"] }, [], 150, [], lookalikes);
    const ids = out.map((p) => p.id);
    expect(ids.slice(0, 30)).toEqual(lookalikes.map((p) => p.id));
    // The precise text match and the broad search still fit within the cap.
    expect(ids).toContain("PHUK-TARGET");
    expect(ids.length).toBe(150);
    expect(ids.filter((id) => id.startsWith("G-")).length).toBeGreaterThan(0);
  });
});

describe("narrow search (a clear seller listing match)", () => {
  it("skips the broad character × keyword and fallback searches but keeps the given pins and sets", async () => {
    const calls: Array<[string, unknown]> = [];
    const r = { searchPins: async (q: string, f: unknown) => { calls.push([q, f]); return []; } } as never;
    const seed = { id: "PHUK-1", title: "Rapunzel Stained Glass", collection: "Tangled", characters: [], categories: [] } as never;
    const out = await findBoardCandidates(r, { characters: ["Rapunzel"], keywords: ["lantern", "stained glass"] }, [], 150, [], [seed], { narrow: true });
    expect(out.map((p: { id: string }) => p.id)).toEqual(["PHUK-1"]);
    expect(calls).toEqual([]);
  });
});

describe("withSearchCache", () => {
  it("runs the spelling-tolerant search once per character for a whole scan (#944)", async () => {
    const terms: string[] = [];
    const repository = {
      searchPins: async () => [],
      searchSimilarTitles: async (term: string) => { terms.push(term); return [{ id: "PHUK-10128924", title: "Malificent" }]; },
    } as unknown as PinRepository;
    const out = await findBoardCandidates(repository, { characters: ["Maleficent"], keywords: ["chibi"] }, [], 150);
    // findBoardCandidates and the broad findCandidates inside it both ask; the second is a cache hit.
    expect(terms).toEqual(["Maleficent"]);
    expect(out.map((p) => p.id)).toContain("PHUK-10128924");
  });

  const counting = () => {
    let n = 0;
    let fail = false;
    const repository = {
      searchPins: async (q: string) => { n++; if (fail) throw new Error("down"); return [pin(`X-${q}`, q)]; },
      getPinById: async () => null,
    } as unknown as PinRepository;
    return { repository, calls: () => n, setFail: (v: boolean) => { fail = v; } };
  };

  it("reuses a search for a few minutes, per repository, and shares concurrent ones", async () => {
    let t = 0;
    const { repository, calls } = counting();
    const a = withSearchCache(repository, () => t);
    await Promise.all([a.searchPins("mickey", { limit: 30 }), a.searchPins("mickey", { limit: 30 })]);
    await withSearchCache(repository, () => t).searchPins("mickey", { limit: 30 }); // same cache across photos
    expect(calls()).toBe(1);
    await a.searchPins("mickey", { limit: 60 }); // different filters
    expect(calls()).toBe(2);
    t += SEARCH_CACHE_MS;
    await a.searchPins("mickey", { limit: 30 });
    expect(calls()).toBe(3);
    expect(await a.getPinById("x")).toBeNull(); // other methods pass through
  });

  it("doesn't keep failures", async () => {
    const { repository, calls, setFail } = counting();
    const a = withSearchCache(repository);
    setFail(true);
    await expect(a.searchPins("stitch")).rejects.toThrow("down");
    setFail(false);
    expect(await a.searchPins("stitch")).toHaveLength(1);
    expect(calls()).toBe(2);
  });
});

describe("style words (#944)", () => {
  it("finds a 'Cuties' pin from a 'chibi' description, within the cap, behind the chibi matches", async () => {
    const malPins = Array.from({ length: 200 }, (_, i) => pin(`M-${i}`, `Maleficent ${i}`, ["Maleficent"]));
    const chibi = pin("CHIBI", "Maleficent", ["Maleficent"]);
    const cutie = pin("CUTIE", "Maleficent", ["Maleficent"]);
    const calls: Array<{ q: string; character?: string }> = [];
    const r = {
      searchPins: async (q: string, f: { character?: string } = {}) => {
        calls.push({ q, character: f.character });
        const words = q.toLowerCase().split(/\s+/).filter(Boolean);
        if (f.character === "Maleficent" && words.join(" ") === "chibi") return [chibi];
        if (f.character === "Maleficent" && words.join(" ") === "cuties") return [cutie];
        if ((f.character === "Maleficent" && words.length === 0) || words.join(" ") === "maleficent") return malPins;
        return [];
      },
    } as unknown as PinRepository;
    const ids = (await findBoardCandidates(r, { characters: ["Maleficent"], keywords: ["chibi", "horns"] }, [], 150)).map((p) => p.id);
    expect(ids.indexOf("CHIBI")).toBe(0);
    expect(ids.indexOf("CUTIE")).toBeGreaterThan(0);
    expect(ids.indexOf("CUTIE")).toBeLessThan(5);
    // Only character-filtered searches for the extra words, two of them.
    expect(calls.filter((c) => ["cuties", "cutie"].includes(c.q))).toEqual([
      { q: "cuties", character: "Maleficent" }, { q: "cutie", character: "Maleficent" },
    ]);
    expect(calls.some((c) => c.q === "kawaii")).toBe(false);
  });
});
