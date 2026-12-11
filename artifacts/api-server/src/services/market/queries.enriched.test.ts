/**
 * #1118 part 2: the enriched query strategy (launch-audit 19e §1.3–1.4).
 * The fifteen production records of 19e §1.4 (plus the FiGPiN example) with
 * the query this builder sends. Where it differs from the hand-written 19e
 * proposal, the comment says why. Pure: no network.
 */
import { describe, expect, it } from "vitest";
import type { CataloguePin } from "@workspace/pin-repository";
import type { AdapterSearchResult, MarketplaceAdapter } from "./adapter";
import { createSoldgraphEbaySoldAdapter } from "./adapters/soldgraph-ebay-sold";
import {
  buildEnglishQueries,
  enrichedFallbackQueries,
  enrichedQuery,
  inferMaker,
  isGenericTitle,
  planPinSearches,
  shortKeywordQuery,
} from "./queries";
import { PLANNING_CLIENT, buildRefreshAdapters } from "./refresh/sources";
import { marketSearchConfig } from "./search-config";
import { collectPinEvidence } from "./valuation-v2-service";


function pin(title: string, collection: string, origin: string, edition: string, le?: number): CataloguePin {
  return {
    id: "PHUK-TEST", title, brand: "Disney", collection, origin, edition, limitedEditionSize: le,
    characters: [], categories: [], externalIdentifiers: {}, status: "active", isUserSubmitted: false,
  };
}

// [19e #, record, today's query, enriched q1, fallback]
const EXAMPLES: Array<[string, CataloguePin, string, string, string | null]> = [
  // 19e adds "Phone" not "Mobile": set words are taken in order, phrases ("Hidden Mickey") first.
  ["1 Hidden Mickey phrase", pin("Belle", "2014 Hidden Mickey – Princess Mobile Phone", "WDW", "OE"),
    "Belle", "Belle Hidden Mickey Princess Mobile pin -lot -jumbo", "Belle pin -lot -jumbo"],
  ["2 Tsum Tsum mystery", pin("Chip", "Tsum Tsum Mystery Collection: Beauty and the Beast", "Multiple", "OE"),
    "Chip", "Chip Tsum Tsum Beauty Beast pin -lot -jumbo -chaser", "Chip pin -lot -jumbo -chaser"],
  ["3 mystery kept when the set has little else", pin("Mickey Mouse", "Character Selfie Mystery Set", "Multiple", "OE"),
    "Mickey Mouse", "Mickey Mouse Selfie Mystery pin -lot -jumbo -chaser", "Mickey Mouse pin -lot -jumbo -chaser"],
  ["4 Paris + LE", pin("Tinker Bell", "Papillon Butterfly Series", "DLP", "LE", 700),
    "Tinker Bell", "Tinker Bell Disneyland Paris Papillon Butterfly LE 700 pin -lot -jumbo", "Tinker Bell pin -lot -jumbo"],
  ["5 Paris, park code in the set", pin("Rapunzel", "Handbag – DLP", "DLP", "OE"),
    "Rapunzel", "Rapunzel Disneyland Paris Handbag pin -lot -jumbo", "Rapunzel pin -lot -jumbo"],
  ["6 set adds nothing, maker does", pin("Wreck-It-Ralph", "Wreck it Ralph", "DLP", "OE"),
    "Wreck It Ralph", "Wreck It Ralph Disneyland Paris pin -lot -jumbo", "Wreck It Ralph pin -lot -jumbo"],
  ["7 Loungefly", pin("Maleficent", "Loungefly – Disney Villains Chibi", "Loungefly", "OE"),
    "Maleficent", "Maleficent Loungefly Villains Chibi pin -lot -jumbo", "Maleficent pin -lot -jumbo"],
  // Generic title: set words carry the query, no -jumbo/-chaser, and no fallback ("Unopened Box pin" is useless).
  ["8 Unopened Box", pin("Unopened Box", "Hot Topic – Alice In Wonderland Bouquet Blind Box", "Loungefly", ""),
    "Unopened Box", "Loungefly Alice Wonderland Bouquet blind box pin -lot", null],
  ["9 BoxLunch blind box", pin("Cinderella", "BoxLunch – Princess Shops Blind Box", "Disney Licensed", "OE"),
    "Cinderella", "Cinderella BoxLunch Princess Shops pin -lot -jumbo -chaser", "Cinderella pin -lot -jumbo -chaser"],
  ["10 PALM LE 500, Mouse dropped in a long title", pin("Disney Mickey Mouse Americana Ice Cream Cone", "PALM Exclusives", "Disney Licensed", "LE", 500),
    "Mickey Mouse Americana Ice Cream", "Mickey Americana Ice Cream PALM LE 500 pin -lot -jumbo", "Mickey Mouse Americana Ice Cream pin -lot -jumbo"],
  // 19e keeps no set words here; the builder adds "Winnie Pooh" (the fallback covers a miss).
  ["11 Disney Store UK", pin("Floral Tigger", "Floral Winnie the Pooh and friends", "Disney Store UK", "LE", 1000),
    "Floral Tigger", "Floral Tigger Disney Store Winnie Pooh LE 1000 pin -lot -jumbo", "Floral Tigger pin -lot -jumbo"],
  // A chaser record never gets -chaser; LR editions never get "LE n".
  ["12 chaser", pin("Jafar (CHASER)", "DLR Hidden Mickey 2013 Wave A: Duffy in Hats", "DLR", "LR"),
    "Jafar CHASER", "Jafar CHASER Hidden Mickey Duffy Hats pin -lot -jumbo", "Jafar CHASER pin -lot -jumbo"],
  ["13 mystery map, LE 475", pin("Madame Leota", "Attraction Mystery Map Puzzles: Haunted Mansion (WDW)", "WDW", "LE", 475),
    "Madame Leota", "Madame Leota Haunted Mansion Map LE 475 pin -lot -jumbo -chaser", "Madame Leota pin -lot -jumbo -chaser"],
  // Framed set: a set record, so no -jumbo; possessives ("Mickey's") and event filler dropped.
  ["14 Framed Set", pin("Aladdin Limited Edition Framed Set", "Mickey's Parti Gras – Event Exclusive", "WDW", "LE", 50),
    "Aladdin Framed Set", "Aladdin Framed Parti Gras LE 50 pin -lot", "Aladdin Framed Set pin -lot"],
  // The title says Jumbo (Mrs. Jumbo): no -jumbo. Core capped at 4 words.
  ["15 Mrs. Jumbo", pin("75th Anniversary — Dumbo and Mrs. Jumbo", "Dumbo Anniversaries", "Multiple", "LE", 2000),
    "Dumbo Mrs Jumbo 75th Anniversary", "Dumbo Mrs Jumbo 75th LE 2000 pin -lot", "Dumbo Mrs Jumbo 75th Anniversary pin -lot"],
  ["FiGPiN number", pin("Fantasia Sorcerer Mickey #X47", "FiGPiN XL", "FiGPiN", "LE", 1000),
    "Fantasia Sorcerer Mickey X47", "Fantasia Sorcerer Mickey X47 FiGPiN XL LE 1000 pin -lot -jumbo", "Fantasia Sorcerer Mickey X47 pin -lot -jumbo"],
];

describe("enrichedQuery: 19e §1.4 examples", () => {
  for (const [name, record, today, q1, fallback] of EXAMPLES) {
    it(name, () => {
      expect(shortKeywordQuery(record)).toBe(today);
      const e = enrichedQuery(record)!;
      expect(e.q1).toBe(q1);
      expect(e.fallback).toBe(fallback);
    });
  }

  it("never puts a year in the query", () => {
    for (const [, record] of EXAMPLES) expect(enrichedQuery(record)!.q1.replace(/\bLE \d+/, "")).not.toMatch(/\b(19|20)\d\d\b/);
  });

  it("at most 3 minus-words, at most 6 core/maker/set words", () => {
    for (const [, record] of EXAMPLES) {
      const e = enrichedQuery(record)!;
      expect(e.minusWords.length).toBeLessThanOrEqual(3);
      const words = e.core.length + (e.maker ? e.maker.split(" ").length : 0) + e.setWords.length;
      expect(words).toBeLessThanOrEqual(6);
    }
  });
});

describe("enrichedQuery rules", () => {
  it("LE n only up to 3000", () => {
    expect(enrichedQuery(pin("Stitch", "Surf Series", "WDW", "LE", 3000))!.edition).toBe("LE 3000");
    expect(enrichedQuery(pin("Stitch", "Surf Series", "WDW", "LE", 3001))!.edition).toBeNull();
    expect(enrichedQuery(pin("Stitch", "Surf Series", "WDW", "OE"))!.edition).toBeNull();
  });

  it("infers the maker from origin first, then the set name", () => {
    expect(inferMaker({ origin: "Loungefly", collection: "Hot Topic – Something" })).toBe("Loungefly");
    expect(inferMaker({ origin: "Disney Licensed", collection: "Hot Topic – Something" })).toBe("Hot Topic");
    expect(inferMaker({ origin: "Disneyland Paris", collection: "x" })).toBe("Disneyland Paris");
    expect(inferMaker({ origin: "DS UK", collection: "x" })).toBe("Disney Store");
    expect(inferMaker({ origin: "WDW", collection: "Palm Springs" })).toBeNull(); // "Palm" is not PALM
    expect(inferMaker({ origin: "WDW", collection: "x" })).toBeNull();
  });

  it("generic titles", () => {
    expect(isGenericTitle({ title: "Unopened Box" })).toBe(true);
    expect(isGenericTitle({ title: "Framed Set" })).toBe(true);
    expect(isGenericTitle({ title: "Aladdin Framed Set" })).toBe(false);
  });

  it("a lot record keeps lots in", () => {
    expect(enrichedQuery(pin("Starter Lot", "Pin Trading Starter Sets", "WDW", "OE"))!.minusWords).not.toContain("-lot");
  });

  it("returns null when the record gives no words (the title query is used)", () => {
    expect(enrichedQuery(pin("Unopened Box", "Mystery Box", "WDW", ""))).toBeNull();
    const a = createSoldgraphEbaySoldAdapter(PLANNING_CLIENT, { country: "us", queryStrategy: "enriched", soldCount: null });
    const p = pin("Unopened Box", "Mystery Box", "WDW", "");
    expect(a.buildQueries(p)).toEqual(buildEnglishQueries(p, 2));
  });
});

describe("adapter wiring", () => {
  const belle = EXAMPLES[0][1];

  it("title strategy (default) is unchanged: no fallback, today's queries", () => {
    const def = createSoldgraphEbaySoldAdapter(PLANNING_CLIENT, { country: "us", soldCount: null });
    expect(def.fallbackQueries).toBeUndefined();
    expect(def.buildQueries(belle)).toEqual(buildEnglishQueries(belle, 2));
    const [refresh] = buildRefreshAdapters(PLANNING_CLIENT, ["soldgraph:ebay_us_sold"], 1, undefined, marketSearchConfig({}));
    expect(refresh.buildQueries(belle)).toEqual(["Belle pin"]);
    expect(refresh.fallbackQueries).toBeUndefined();
  });

  it("enriched: q1 first, fallback planned as a worst case", () => {
    const [a] = buildRefreshAdapters(PLANNING_CLIENT, ["soldgraph:ebay_us_sold"], 1, undefined, marketSearchConfig({ MARKET_QUERY_STRATEGY: "enriched" }));
    expect(a.buildQueries(belle)).toEqual(["Belle Hidden Mickey Princess Mobile pin -lot -jumbo"]);
    const plan = planPinSearches(belle, [a], { creditLimit: 2 });
    expect(plan.searches.map(s => [s.query, s.fallback ?? false])).toEqual([
      ["Belle Hidden Mickey Princess Mobile pin -lot -jumbo", false],
      ["Belle pin -lot -jumbo", true],
    ]);
    expect(plan.credits).toBe(2);
    // With only one credit allowed, the fallback is not planned.
    expect(planPinSearches(belle, [a], { creditLimit: 1 }).searches).toHaveLength(1);
  });

  it("French searches never change", () => {
    const fr = createSoldgraphEbaySoldAdapter(PLANNING_CLIENT, { country: "fr", queryStrategy: "enriched", soldCount: null });
    expect(fr.fallbackQueries).toBeUndefined();
  });

  it("enrichedFallbackQueries gives at most one query", () => {
    expect(enrichedFallbackQueries(belle)).toEqual(["Belle pin -lot -jumbo"]);
  });
});

describe("collectPinEvidence runs the fallback only after zero rows", () => {
  const belle = EXAMPLES[0][1];
  function fakeAdapter(rowsByQuery: Record<string, number>): { adapter: MarketplaceAdapter; calls: string[] } {
    const calls: string[] = [];
    const adapter: MarketplaceAdapter = {
      sourceId: "soldgraph:ebay_us_sold", provider: "soldgraph", market: "US", currency: "USD", evidenceType: "sold", lang: "en",
      creditsPerSearch: 1,
      buildQueries: () => ["q1"],
      fallbackQueries: () => ["q2"],
      searchKey: q => q,
      async search(query): Promise<AdapterSearchResult> {
        calls.push(query);
        const n = rowsByQuery[query] ?? 0;
        return { sourceId: "soldgraph:ebay_us_sold", query, listings: [], rejected: {}, received: n, truncated: false };
      },
    };
    return { adapter, calls };
  }

  it("q1 with rows: no fallback (1 credit)", async () => {
    const { adapter, calls } = fakeAdapter({ q1: 5 });
    const r = await collectPinEvidence(belle, [adapter], { creditLimit: 2 });
    expect(calls).toEqual(["q1"]);
    expect(r.searchesRun).toBe(1);
  });

  it("q1 with zero rows: fallback runs (2 credits)", async () => {
    const { adapter, calls } = fakeAdapter({ q1: 0, q2: 3 });
    const r = await collectPinEvidence(belle, [adapter], { creditLimit: 2 });
    expect(calls).toEqual(["q1", "q2"]);
    expect(r.searchesRun).toBe(2);
  });

  it("q1 failed: no fallback", async () => {
    const { adapter, calls } = fakeAdapter({});
    adapter.search = async (q) => {
      calls.push(q);
      throw new Error("provider error");
    };
    const r = await collectPinEvidence(belle, [adapter], { creditLimit: 2 });
    expect(calls).toEqual(["q1"]);
    expect(r.searchesFailed).toBe(1);
  });
});
