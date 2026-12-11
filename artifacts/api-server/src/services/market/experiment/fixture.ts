/**
 * A synthetic 250-pin sample (200 US + 50 UK) for planning offline, with the
 * catalogue shapes 19e measured: short character titles in mystery/blind
 * sets, Loungefly and BoxLunch sets, Paris and Disney Store UK origins, LE
 * sizes, a few generic "Unopened Box" titles and repeated character names
 * (which share searches). Not real pins: planning only.
 */
import type { CataloguePin } from "@workspace/pin-repository";
import { seededRandom, type SampleFile, type SamplePin, type SampleMarket } from "./core";

const CHARACTERS = [
  "Mickey Mouse", "Minnie Mouse", "Stitch", "Goofy", "Belle", "Tinker Bell", "Donald Duck", "Chip", "Dale", "Ariel",
  "Maleficent", "Figment", "Cinderella", "Rapunzel", "Jafar", "Madame Leota", "Hatbox Ghost", "Pluto", "Daisy Duck",
  "Baymax", "Simba", "Winnie the Pooh", "Tigger", "Eeyore", "Piglet", "Dumbo", "Bambi", "Thumper", "Mulan", "Moana",
];
const ADJECTIVES = ["Floral", "Holiday", "Halloween", "Glitter", "Retro", "Sketch", "Neon", "Pastel", "Spooky", "Valentine"];

interface Template {
  stratum: string;
  market: SampleMarket;
  n: number;
  origin: string;
  sets: string[];
  edition: () => { edition: string; le?: number };
  year: () => number;
  titled?: "short" | "long" | "generic" | "mixed";
}

export function fixtureSample(seed = "fixture-1118", now = Date.UTC(2026, 11, 11)): SampleFile {
  const rnd = seededRandom(seed);
  const pick = <T>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
  const le = (max: number) => ({ edition: "LE", le: [50, 100, 250, 300, 400, 475, 500, 700, 750, 1000, 1500, 2000, 2500, 3000, 4000, 5000].filter(n => n <= max)[Math.floor(rnd() * 14) % 14] ?? 500 });
  const oeOrLe = () => (rnd() < 0.45 ? le(5000) : { edition: "OE" });
  const templates: Template[] = [
    { stratum: "popular", market: "US", n: 40, origin: "WDW", sets: ["Hidden Mickey 2026 – Character Icons", "Disney Parks Pin Trading Starter Set", "Haunted Mansion Collection"], edition: oeOrLe, year: () => 2020 + Math.floor(rnd() * 7), titled: "mixed" },
    { stratum: "recent_2025_26", market: "US", n: 40, origin: "DLR", sets: ["70th Anniversary Celebration", "Disney100 Mystery Set", "Pin Trading Event 2026"], edition: oeOrLe, year: () => 2025 + Math.floor(rnd() * 2), titled: "mixed" },
    { stratum: "older_2019_or_before", market: "US", n: 30, origin: "WDW", sets: ["2014 Hidden Mickey – Princess Mobile Phone", "Mickey's Parti Gras – Event Exclusive", "Character Selfie Mystery Set"], edition: oeOrLe, year: () => 2008 + Math.floor(rnd() * 12), titled: "mixed" },
    { stratum: "le_3000_or_less", market: "US", n: 30, origin: "Disney Store US", sets: ["Disney Store Limited Edition Series", "PALM Exclusives", "Attraction Mystery Map Puzzles: Haunted Mansion (WDW)"], edition: () => le(3000), year: () => 2015 + Math.floor(rnd() * 12), titled: "long" },
    { stratum: "loungefly", market: "US", n: 25, origin: "Loungefly", sets: ["Loungefly – Disney Villains Chibi", "Hot Topic – Alice In Wonderland Bouquet Blind Box", "Loungefly – Princess Cakes Blind Box"], edition: () => ({ edition: "OE" }), year: () => 2021 + Math.floor(rnd() * 6), titled: "mixed" },
    { stratum: "mystery_1_2_word_title", market: "US", n: 25, origin: "Multiple", sets: ["Tsum Tsum Mystery Collection: Beauty and the Beast", "BoxLunch – Princess Shops Blind Box", "Character Selfie Mystery Set"], edition: () => ({ edition: "OE" }), year: () => 2014 + Math.floor(rnd() * 13), titled: "short" },
    { stratum: "paris_on_us", market: "US", n: 10, origin: "DLP", sets: ["Papillon Butterfly Series", "Handbag – DLP", "Disneyland Paris 30th Anniversary"], edition: oeOrLe, year: () => 2012 + Math.floor(rnd() * 15), titled: "short" },
    { stratum: "paris", market: "UK", n: 25, origin: "DLP", sets: ["Papillon Butterfly Series", "Handbag – DLP", "Disneyland Paris 30th Anniversary", "DLP Cast Lanyard Refresh"], edition: oeOrLe, year: () => 2012 + Math.floor(rnd() * 15), titled: "short" },
    { stratum: "uk_origin", market: "UK", n: 15, origin: "Disney Store UK", sets: ["Floral Winnie the Pooh and friends", "Disney Store UK Advent Calendar", "Disney Store UK Exclusive"], edition: () => le(3000), year: () => 2018 + Math.floor(rnd() * 9), titled: "short" },
    { stratum: "popular_uk", market: "UK", n: 10, origin: "Disney Licensed", sets: ["Disney Pin Trading Starter Set", "Disney100 Mystery Set"], edition: oeOrLe, year: () => 2019 + Math.floor(rnd() * 8), titled: "mixed" },
  ];
  const pins: SamplePin[] = [];
  let id = 10_000_000;
  for (const t of templates) {
    for (let i = 0; i < t.n; i++) {
      id += 1 + Math.floor(rnd() * 400);
      const ch = pick(CHARACTERS);
      const r = rnd();
      const style = t.titled === "mixed" ? (r < 0.5 ? "short" : r < 0.93 ? "long" : "generic") : t.titled ?? "short";
      const title = style === "generic" ? "Unopened Box" : style === "long" ? `${pick(ADJECTIVES)} ${ch}${rnd() < 0.3 ? " Jumbo" : ""}` : ch;
      const ed = t.edition();
      const pin: CataloguePin = {
        id: `PHUK-${id}`, title, brand: "Disney", collection: pick(t.sets), origin: t.origin, edition: ed.edition,
        limitedEditionSize: ed.le, releaseYear: t.year(), characters: [], categories: [], externalIdentifiers: {},
        status: "active", isUserSubmitted: false,
      };
      const searched = rnd() < 0.5;
      pins.push({ pinhuntId: pin.id, uuid: "", market: t.market, stratum: t.stratum, tags: [t.stratum, searched ? "searched" : "never_searched"], searchedBefore: searched, pin });
    }
  }
  return { version: 1, seed, createdAt: new Date(now).toISOString(), source: "fixture", pins };
}
