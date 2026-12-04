/**
 * Unit tests for the exported normaliser / attribute parser and the v2 rules
 * (#407). The golden set measures overall precision; these pin specific
 * behaviours that SG-05 and SG-10 rely on.
 */
import { describe, expect, it } from "vitest";
import {
  isSetRecord,
  matchListing,
  normaliseTitle,
  parseAttributes,
  recordEditionKind,
} from "./matching";
import type { CataloguePin } from "@workspace/pin-repository";
import { fixturePin } from "./__fixtures__/load";

describe("normaliseTitle", () => {
  it("strips accents, folds pin's to pin and keeps English plurals", () => {
    expect(normaliseTitle("Pin's Fée Clochette – édition limitée")).toBe("pin fee clochette edition limitee");
    expect(normaliseTitle("Disney PINS lot")).toBe("disney pins lot");
    expect(normaliseTitle("Porte-clés Cœur")).toBe("porte cles coeur");
  });

  it("turns n/n counts into 'n of n'", () => {
    expect(normaliseTitle("Complete 4/4 set")).toBe("complete 4 of 4 set");
  });
});

describe("parseAttributes", () => {
  it("parses year, LE size and edition kind without reading the LE size as a year", () => {
    const p = parseAttributes("Hatbox Ghost Haunted Mansion LE 2000 pin 2019");
    expect(p.editionSize).toBe(2000);
    expect(p.editionKind).toBe("LE");
    expect(p.years).toEqual([2019]);
    expect(p.year).toBe(2019);
    expect(p.lang).toBe("en");
  });

  it("does not treat the French article 'le' as Limited Edition", () => {
    const p = parseAttributes("Pin's Simba Le Roi Lion");
    expect(p.lang).toBe("fr");
    expect(p.editionKind).toBeUndefined();
    expect(p.editionSize).toBeUndefined();
  });

  it("reads French edition sizes and LR / OE", () => {
    expect(parseAttributes("Pin's édition limitée à 800 exemplaires").editionSize).toBe(800);
    expect(parseAttributes("Stitch pin Limited Release").editionKind).toBe("LR");
    expect(parseAttributes("Stitch pin OE").editionKind).toBe("OE");
  });

  it("lists variant terms, bundles, sets, completeness, counts and exclusions", () => {
    const p = parseAttributes("Lot de 4 pin's coffret complet jumbo chaser PTD AP porte-clés");
    expect(p.variantTerms).toEqual(expect.arrayContaining(["jumbo", "chaser", "pin_traders_delight", "artist_proof"]));
    expect(p.bundleTerms).toEqual(expect.arrayContaining(["lot de", "lot"]));
    expect(p.setTerms).toContain("coffret");
    expect(p.completenessTerms).toContain("complet");
    expect(p.itemCount).toBe(4);
    expect(p.excludedTerms).toContain("porte cles");
  });

  it("guesses characters (EN and FR names, canonical English) and series", () => {
    const p = parseAttributes("Pin's Fée Clochette et Capitaine Crochet série Peter Pan");
    expect(p.charactersGuess).toEqual(expect.arrayContaining(["Tinker Bell", "Captain Hook", "Peter Pan"]));
    expect(p.seriesGuess).toBe("peter pan");
    expect(parseAttributes("Disney Stitch Mystery Pin Series").seriesGuess).toBe("stitch mystery");
  });

  it("does not read 'Mini Mouse' (a common misspelling) as the mini variant", () => {
    expect(parseAttributes("Mini Mouse pin").variantTerms).not.toContain("mini");
    expect(parseAttributes("Minnie mini pin").variantTerms).toContain("mini");
  });
});

describe("record helpers", () => {
  it("derives the record's edition kind and set status", () => {
    expect(recordEditionKind(fixturePin("hatbox"))).toBe("LE");
    expect(recordEditionKind(fixturePin("tink"))).toBe("OE");
    expect(recordEditionKind(fixturePin("stitchMystery"))).toBe("LR");
    expect(isSetRecord(fixturePin("princessSet"))).toBe(true);
    expect(isSetRecord(fixturePin("hitchhikingBox"))).toBe(true);
    expect(isSetRecord(fixturePin("hatbox"))).toBe(false);
  });
});

describe("matchListing v2 rules", () => {
  it("is opt-in: the default mode is v1", () => {
    expect(matchListing(fixturePin("hatbox"), "Hatbox Ghost pin").mode).toBe("v1");
    expect(matchListing(fixturePin("hatbox"), "Hatbox Ghost pin", { mode: "v2" }).mode).toBe("v2");
  });

  it("confirms a matching year and penalises (not rejects) a year one off", () => {
    const pin = fixturePin("orangeBird");
    const base = matchListing(pin, "Orange Bird Sunshine pin Flower and Garden Festival", { mode: "v2" });
    const same = matchListing(pin, "Orange Bird Sunshine pin Flower and Garden Festival 2022", { mode: "v2" });
    const offByOne = matchListing(pin, "Orange Bird Sunshine pin Flower and Garden Festival 2023", { mode: "v2" });
    expect(same.score).toBe(base.score + 10);
    expect(offByOne.accepted).toBe(true);
    expect(offByOne.score).toBe(base.score - 15);
  });

  it("ignores film / park years and years the record itself names", () => {
    const r = matchListing(fixturePin("jumboSimba"), "Simba Jumbo pin Lion King 30th Anniversary 1994 LE 500", { mode: "v2" });
    expect(r.accepted).toBe(true);
  });

  it("does not exclude 'Fantasyland' as 'fantasy' in v2 (v1 still does)", () => {
    const title = "Orange Bird Sunshine pin Flower and Garden Festival Fantasyland";
    expect(matchListing(fixturePin("orangeBird"), title, { mode: "v2" }).accepted).toBe(true);
    expect(matchListing(fixturePin("orangeBird"), title).rejectionReason).toBe("excluded_term");
  });

  it("lets a single-pin listing quote its record's set name", () => {
    const pin = { ...fixturePin("hatbox"), collection: "Hitchhiking Ghosts Boxed Set", title: "Gus Hitchhiking Ghost" };
    const r = matchListing(pin, "Gus Hitchhiking Ghost pin Hitchhiking Ghosts Boxed Set 2019 LE 2000", { mode: "v2" });
    expect(r.rejectionReason).toBeUndefined();
    expect(r.accepted).toBe(true);
  });

  it("accepts a product-code hit even when the name is short and generic", () => {
    const r = matchListing(fixturePin("figment"), "Disney pin 400020815822", { mode: "v2" });
    expect(r.accepted).toBe(true);
  });

  describe("records named only after a character", () => {
    const bare = (title: string, collection: string, character: string) => ({
      ...fixturePin("figment"),
      title,
      collection,
      edition: "Open Edition",
      normalisedSeries: `Disney Mystery Pins | 2025 | Walt Disney World | ${collection}`,
      searchAliases: `${collection}; Disney Mystery Pins; 2025; Walt Disney World; WDW`,
      characters: [character],
      externalIdentifiers: {},
      limitedEditionSize: undefined,
      releaseYear: 2025,
    });
    const toys = bare("Cheshire Cat", "Toys in a Box Mystery Collection", "Cheshire Cat");
    const fans = bare("Stitch", "Character Folding Fans Mystery Collection", "Stitch");

    // Real sold titles that were wrongly accepted in the 6 Nov 2026 staging test.
    it.each([
      [toys, "Loungefly Disney Cats & Dogs Halloween Mystery Pin - Cheshire Cat"],
      [toys, "Ducks of Disney Mystery Pin CHESHIRE CAT Duck"],
      [fans, "DISNEY LILO & STITCH CHRISTMAS HOLIDAY SWEATER MYSTERY PIN"],
      [{ ...fans, title: "Mickey Mouse", characters: ["Mickey Mouse"] }, "Walt Disney World Disney Mickey Mouse Film Strip Pin Single Contemporary"],
    ])("rejects another collection's pin: %#", (pin, title) => {
      const r = matchListing(pin, title, { mode: "v2" });
      expect(r.accepted).toBe(false);
      // A Loungefly title is now caught earlier, as another maker's pin.
      expect(["generic_name_no_series", "other_maker"]).toContain(r.rejectionReason);
    });

    it("accepts a listing that names the collection", () => {
      expect(matchListing(toys, "Disney Toys in a Box Mystery Pin Cheshire Cat 2025", { mode: "v2" }).accepted).toBe(true);
      expect(matchListing(fans, "Disney Parks Character Folding Fan Mystery Pin Stitch", { mode: "v2" }).accepted).toBe(true);
    });

    it("rejects when one of two collection words is missing", () => {
      expect(matchListing(fans, "Disney Fans Mystery Pin Stitch", { mode: "v2" }).accepted).toBe(false);
    });

    it("rejects when the record has no usable collection name", () => {
      const r = matchListing({ ...fans, collection: "Uncategorised" }, "Disney Stitch pin", { mode: "v2" });
      expect(r.accepted).toBe(false);
    });

    it("still lets a product code identify the pin", () => {
      const r = matchListing({ ...toys, externalIdentifiers: { sku: "400020815822" } }, "Disney pin 400020815822 Cheshire Cat", { mode: "v2" });
      expect(r.accepted).toBe(true);
    });
  });

  it("keeps the score and parsed attributes on a rejection", () => {
    const r = matchListing(fixturePin("hatbox"), "Hatbox Ghost Haunted Mansion 50th Anniversary pin LE 3000", { mode: "v2" });
    expect(r.accepted).toBe(false);
    expect(r.rejectionReason).toBe("edition_size_conflict");
    expect(r.rejectionDetail).toBe("3000");
    expect(r.parsed.editionSize).toBe(3000);
    expect(r.score).toBeGreaterThan(40);
  });
});

describe("anniversary collections (staging probe, 24 Nov 2026)", () => {
  // PHUK-10097202 on staging: a character-only name in an anniversary set.
  const maxRoxanne = (over: Partial<CataloguePin> = {}): CataloguePin => ({
    ...fixturePin("hatbox"),
    id: "PHUK-TEST0099",
    title: "Max & Roxanne",
    collection: "A Goofy Movie 30th Anniversary",
    edition: "Limited Edition",
    limitedEditionSize: undefined,
    releaseYear: 2025,
    characters: [],
    ...over,
  });
  const v2 = (pin: CataloguePin, title: string) => matchListing(pin, title, { mode: "v2" });

  it.each([
    // The three UK sales the refresh accepted: other Goofy Movie pins.
    "2025 Disney Parks Family Cluster A Goofy Movie Max Powerline Roxanne Pin",
    "Disney A Goofy Movie Max & Roxanne Holiday Enamel Pin Parks 2024 Wreath",
  ])("rejects another pin from the same film: %s", title => {
    for (const pin of [maxRoxanne(), maxRoxanne({ characters: ["Max Goof", "Roxanne"] })]) {
      const r = v2(pin, title);
      expect(r.accepted).toBe(false);
      expect(r.rejectionReason).toBe("generic_name_no_series");
      expect(r.rejectionDetail).toBe("anniversary");
    }
  });

  it.each([
    "Disney A Goofy Movie 30th Anniversary Max & Roxanne LE pin",
    "Max Roxanne pin Goofy Movie 30 years Limited Edition 2025",
    "Pin's Max et Roxanne Goofy Movie 30e anniversaire",
  ])("still accepts the anniversary pin: %s", title => {
    expect(v2(maxRoxanne(), title).accepted).toBe(true);
  });

  it("rejects a different anniversary even when the name matches", () => {
    const r = v2(fixturePin("steamboat"), "Steamboat Willie Mickey pin Disneyland Paris 25th Anniversary LE 800");
    expect(r.accepted).toBe(false);
    expect(r.rejectionReason).toBe("anniversary_conflict");
    expect(r.rejectionDetail).toBe("25");
  });

  it("accepts a short-named anniversary pin by its exact LE size, without the anniversary", () => {
    expect(v2(maxRoxanne({ limitedEditionSize: 400 }), "Disney Max Roxanne pin Goofy Movie LE 400").accepted).toBe(true);
    expect(v2(maxRoxanne({ limitedEditionSize: 400 }), "Disney Max Roxanne pin Goofy Movie").rejectionDetail).toBe("anniversary");
  });

  it("leaves pins outside anniversary collections alone", () => {
    expect(v2(fixturePin("hatbox"), "Disney Haunted Mansion 50th Anniversary Hatbox Ghost Pin LE 2000").accepted).toBe(true);
    expect(v2(fixturePin("orangeBird"), "Orange Bird Sunshine pin Flower and Garden Festival 2023 10 years of fun").accepted)
      .toBe(v2(fixturePin("orangeBird"), "Orange Bird Sunshine pin Flower and Garden Festival 2023").accepted);
  });
});

// Real Soldgraph titles from the 4 Dec 2026 production pricing run, where
// about half of the accepted sold listings were a different item.
describe("Pin & Pop records against real sold titles (4 Dec 2026)", () => {
  const pp = (title: string, collection: string, characters: string[], extra: Record<string, unknown> = {}) => ({
    ...fixturePin("figment"),
    title,
    collection,
    edition: "Limited Release",
    // Pin & Pop series ids start with the source name: "pin_and_pop | slug".
    normalisedSeries: `pin_and_pop | ${collection.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    searchAliases: undefined,
    description: undefined,
    characters,
    externalIdentifiers: { pin_and_pop: "5856" },
    limitedEditionSize: undefined,
    releaseYear: undefined,
    origin: "Walt Disney World",
    retailer: "Walt Disney World",
    ...extra,
  });
  const nbc = "Tsum Tsum Mystery Collection: The Nightmare Before Christmas";
  const pixarParty = "Pixar Party 2016 - John Ratzenberger Mystery Set";

  it.each([
    ["other_maker", pp("Hamm with Pixar Ball", pixarParty, ["Hamm"], { releaseYear: 2016 }),
      "Loungefly Disney Pixar Toy Story Pixar Hamm Ball Puzzle Mystery Blind Box Pin"],
    ["other_maker", pp("Belle Jumbo Limited Edition Pin", "Stunning Silhouette", ["Belle"]),
      "IN HAND Pink a La Mode PALM Disney Beauty and the Beast Belle Philippe Jumbo Pin"],
    ["excluded_term", pp("Barrel", nbc, ["Barrel"]),
      "T-Handle Spring loaded Pull Pin~1/2 in Plunger~1.5 in Weld-on Barrel Pop Latch"],
    ["excluded_term", pp("Pluto", "Mickey Mouse Icon Character Mystery Collection", ["Pluto"]),
      "Disney Mickey Mouse Icon Wreath Pin Collectors Cork Board with Pluto & Fifi Pin"],
    ["generic_name_no_series", pp("Jack Skellington", nbc, ["Jack Skellington"]),
      "Disney Nightmare Before Christmas Jack Skellington Santa Suit Enamel Pin Single"],
    ["generic_name_no_series", pp("Scary Teddy", nbc, []),
      "Disney Nightmare Before Christmas Nutcracker Blind Box Enamel Pin Scary Teddy"],
    ["generic_name_no_series", pp("Sorcerer Mickey", "Mickey Mouse Icon Character Mystery Collection", ["Mickey Mouse"]),
      "DISNEY CANDY APPLE COLLECTION SORCERER MICKEY MOUSE MYSTERY PIN"],
    ["generic_name_no_series", pp("Emile", "Pixar Pier Mystery Pin Collection", ["Emile"]),
      "Disney Parks Pixar A113 Mystery Ratatouille Emile Pin"],
    ["other_resort", pp("Wall-E Eve with Plant", "Wall-E Premiere", ["WALL-E"], { limitedEditionSize: 300 }),
      "Shanghai Disney Resort Pixar Spinner Series Wall-E Walle Eve Mo Plant Pin"],
  ])("rejects (%s): %#", (reason, pin, title) => {
    const r = matchListing(pin, title, { mode: "v2" });
    expect(r.accepted).toBe(false);
    expect(r.rejectionReason).toBe(reason);
  });

  it.each([
    [pp("Jack Skellington", "Mickey Mouse Icon Character Mystery Collection", ["Jack Skellington"]),
      "Disney Jack Skellington Mickey Mouse Icon Series Mystery Pin"],
    [pp("Matterhorn Abominable Snowmen", "Disney Mascots Mystery Collection", []),
      "Disneyland Mascots Mystery Blind Bag Pin - Matterhorn Abominable Snowmen"],
    [pp("Heimlich", "Ice Cream Bar Mystery Collection", ["Heimlich"]),
      "2018 Disney Mystery Ice Cream Bar - Bug's Life Heimlich Pin"],
    [pp("Woody Hat", "Character Hats Mystery Pin Set", ["Woody"]),
      "Disney Pixar Toy Story Woody Cowboy Hat Character Hats Mystery Pin 2012"],
    [pp("Oswald the Lucky Rabbit - Shushing Pose (Hidden Mickey)", "2014 Hidden Mickey - Oswald Expressions", ["Oswald the Lucky Rabbit"], { releaseYear: 2014, edition: "Open Edition" }),
      "Oswald the Lucky Rabbit Shushing Pose Hidden Mickey 2014 Open Edition Disney Pin"],
    [pp("Orange Bird", "Disney Fantasy Cruise", ["Orange Bird"]),
      "Disney Cruise Line Disney Fantasy Orange Bird Pin"],
  ])("accepts the right pin: %#", (pin, title) => {
    const r = matchListing(pin, title, { mode: "v2" });
    expect(r.rejectionReason).toBeUndefined();
    expect(r.accepted).toBe(true);
  });
});

// Real eBay live titles (#856, 4 Dec 2026): a series' other pins share every
// series word, so the pin's own name words must all be in the listing.
describe("own name words after the series prefix (eBay live, 4 Dec 2026)", () => {
  const rec = (title: string, collection: string, extra: Record<string, unknown> = {}) => ({
    ...fixturePin("figment"),
    title, collection, edition: "Open Edition", characters: [], externalIdentifiers: {},
    limitedEditionSize: undefined, releaseYear: undefined, searchAliases: undefined, description: undefined,
    normalisedSeries: undefined, ...extra,
  });
  const oswald = rec("Hidden Mickey 2014 DLR - Oswald - Yelling", "Hidden Mickey 2014", { releaseYear: 2014 });
  const anakin = rec("Tsum Tsum Star Wars Mystery Set 3 - Anakin Skywalker", "Tsum Tsum Star Wars Mystery Set 3");
  const yensid = rec("Character Hats Mystery Set - Yensid", "Character Hats Mystery Set");

  it.each([
    [oswald, "DLR 2014 Hidden Mickey Oswald Lucky Rabbit Expressions Quiet Green Disney Pin"],
    [oswald, "Perplexed Oswald the Lucky Rabbit Expressions 2014 Hidden Mickey DLR Disney Pin"],
    [anakin, "Star Wars Tsum Tsum Mystery Pack Luke Skywalker Disney Pin"],
    [yensid, "Disney Character Hats Mystery Series enamel pin"],
  ])("rejects another pin of the series: %#", (pin, title) => {
    expect(matchListing(pin, title, { mode: "v2" }).accepted).toBe(false);
  });

  it.each([
    [oswald, "Disney Oswald Lucky Rabbit Expressions Yelling Hidden Mickey 2014 Pin"],
    [anakin, "Disney Star Wars Anakin Skywalker Tsum Tsum Series 3 Enamel Pin Single"],
    // Small words and bracketed notes may be left out.
    [rec("Disney Wisdom Collection - February (Mulan)", "Disney Wisdom Collection", { releaseYear: 2019 }),
      "DS Wisdom February 2019 The Flowers That Blooms Quote Disney Pin 134594"],
  ])("accepts the pin itself: %#", (pin, title) => {
    const r = matchListing(pin, title, { mode: "v2" });
    expect(r.rejectionReason).toBeUndefined();
    expect(r.accepted).toBe(true);
  });
});

describe("LE size and longer names (eBay live, 4 Dec 2026)", () => {
  const rec = (title: string, collection: string, extra: Record<string, unknown> = {}) => ({
    ...fixturePin("figment"),
    title, collection, edition: "Limited Edition", characters: [], externalIdentifiers: {},
    limitedEditionSize: undefined, releaseYear: undefined, searchAliases: undefined, description: undefined,
    normalisedSeries: undefined, ...extra,
  });
  const ursula = rec("The Little Mermaid (Ursula)", "Dark Tales Series", { limitedEditionSize: 300, characters: ["Ursula"] });
  const scar = rec("The Lion King (Scar)", "Dark Tales Series", { limitedEditionSize: 300, characters: ["Scar"] });
  const monsters = rec("Monsters Inc.", "Pixar Party 2016", { limitedEditionSize: 300 });
  const cheshire = rec("Pin Trading Day - Cheshire Cat", "Uncategorised", { limitedEditionSize: 500, characters: ["Cheshire Cat"] });
  const rapunzel = rec("Rapunzel with Flynn Tied Up ONLY", "D23 Expo 2017: Disney Designer Collection Boxed Set", {
    limitedEditionSize: 1000, characters: ["Rapunzel", "Flynn Rider"],
  });

  it.each([
    // Another LE 300 pin of the film: the series must still be named.
    [ursula, "Disney WDI MOG Vanity Vanessa Ursula The Little Mermaid LE 300 Pin"],
    [scar, "Disney WDI MOG Lion King 30th Anniversary Scar Villain Pin LE 300"],
    [monsters, "Disney Pixar DSF DSSH Beloved Tales Monsters Inc Sully Boo LE 300 Pin"],
    // Four or five own words: the character alone is not enough.
    [cheshire, "Disney Auctions Cheshire Cat Standing on Head LE 500 Pin"],
    [rapunzel, "Disney Tangled 10th Anniversary Rapunzel Flynn Lanterns LE 1000 Pin"],
  ])("rejects a lookalike: %#", (pin, title) => {
    expect(matchListing(pin, title, { mode: "v2" }).accepted).toBe(false);
  });

  it.each([
    [scar, "Disney DSSH The Lion King Scar Dark Tales Series LE 300 Disney Pin", "en"],
    // A character plus the pin's own words, with the exact LE size.
    [rec("Si & Am and Gemini", "Zodiac Signs / Horoscope", { limitedEditionSize: 300, characters: ["Si", "Am"] }),
      "Disney Lady and the Tramp Si & Am Gemini Zodiac Horoscope Le 300 Shopping Pin", "en"],
    [rec("Wall-E Swivel Eyes", "Wall-E Premiere", { limitedEditionSize: 300, characters: ["WALL-E"] }),
      "DSF DSSH WALL-E Swivel Eyes PIXAR LE 300 PIN", "en"],
    // Two words written as one.
    [rec("Jungle Cruise Head Hunters", "Disney Mascots Mystery Collection", { edition: "Open Edition" }),
      "DLR Disneyland Mascots Mystery Pack Jungle Cruise Headhunters Disney Pin 116270", "en"],
    // A character under its French name.
    [rec("Tinker Bell Pixie Dust", "Peter Pan 70th Anniversary", { edition: "Open Edition", characters: ["Tinker Bell"] }),
      "Pin's Disney Fée Clochette Pixie Dust Peter Pan 70e anniversaire", "fr"],
  ] as const)("accepts the pin itself: %#", (pin, title, lang) => {
    const r = matchListing(pin, title, { mode: "v2", lang });
    expect(r.rejectionReason).toBeUndefined();
    expect(r.accepted).toBe(true);
  });
});

describe("limited editions from a named series (sold, 4 Dec 2026)", () => {
  const rec = (title: string, collection: string, extra: Record<string, unknown> = {}) => ({
    ...fixturePin("figment"),
    title, collection, edition: "Limited Edition", characters: [], externalIdentifiers: {},
    limitedEditionSize: undefined, releaseYear: undefined, searchAliases: undefined, description: undefined,
    normalisedSeries: undefined, ...extra,
  });
  const yzma = rec("The Emperor's New Groove (Yzma)", "Dark Tales Series", { limitedEditionSize: 300, releaseYear: 2017, characters: ["Yzma"] });
  const skeleton = rec("Glow in the Dark Skeleton", "Variations of Stitch", { limitedEditionSize: 135, releaseYear: 2010 });
  const felix = rec("Fix-It-Felix", "Wreck it Ralph Racing Cart", { limitedEditionSize: 300, releaseYear: 2012 });
  const vanellope = rec("Back to School ID - Vanellope Von Schweetz", "Back to School ID", { limitedEditionSize: 400, releaseYear: 2013 });
  const palpatine = rec("Star Wars Celebration 5 Event- Hologram Stitch as Emperor Palpatine", "Star Wars Celebration 5", { limitedEditionSize: 1980, releaseYear: 2010 });

  it.each([
    [yzma, "Disney Yzma Emperor's New Groove Single Character Pin Franchise"],
    [skeleton, "Powell Peralta Skateboards Lapel Pin Skateboard Skeleton 3 Glow in the Dark"],
    [felix, "Disney Wreck It Ralph Fix It Felix Pixel 8 Bit Pin"],
    [vanellope, "Disney trading pin  WRECK-IT RALPH VANELLOPE VON SCHWEETZ"],
    [palpatine, "Disney Star Wars Stitch as Emperor Palpatine Pin New Star Wars Character Pin"],
  ])("rejects a pin that names neither the series, the LE size nor the year: %#", (pin, title) => {
    expect(matchListing(pin, title, { mode: "v2" }).accepted).toBe(false);
  });

  it.each([
    [rec("Fix-It-Felix Medal", "Wreck it Ralph", { limitedEditionSize: 300, releaseYear: 2012 }), "Disney Wreck it Ralph Fix It Felix Medal LE 300 Pin"],
    [vanellope, "Disney DSSH School ID Vanellope Von Schweetz Wreck It Ralph Sugar Rush Pin B"],
    [palpatine, "Disney Star Wars Celebration V Stitch As Emperor Palpatine Pin On Card LE 1980"],
    [rec("Year of the Snake - Kaa", "Chinese Zodiac 2017 Collection", { limitedEditionSize: 250, releaseYear: 2017, characters: ["Kaa"] }),
      "LE 250 WDI Kaa Chinese Lunar New Year of the Snake Zodiac Jungle Book Disney Pin"],
  ])("accepts the pin itself: %#", (pin, title) => {
    const r = matchListing(pin, title, { mode: "v2" });
    expect(r.rejectionReason).toBeUndefined();
    expect(r.accepted).toBe(true);
  });
});
