import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { hintContext, parseHint, type BulkMatchResult } from "./match";
import { BUCKET, isApprovedCatalogueImage, matchItem } from "./pipeline";
import { createFakeDb } from "./fakeDb.test-helper";

const photo = () => sharp({ create: { width: 64, height: 64, channels: 3, background: "#888" } }).jpeg().toBuffer();

const result = (band: BulkMatchResult["band"], imageUrl: string | null): BulkMatchResult => ({
  candidates: [{
    pinhuntId: "PHUK-00000001", title: "t", collection: "c", brand: "b", edition: null, characters: [],
    imageUrl, confidence: 95, reasoning: "r", verified: band === "confident",
  }],
  description: { characters: ["Stitch"], keywords: [] }, topConfidence: 95, band, verified: band === "confident", aiCalls: 3, inputTokens: 0, outputTokens: 0,
});

async function itemWith(description: unknown) {
  const fake = createFakeDb({
    bulk_image_items: [{ id: "a", batch_id: "B", status: "uploaded", original_path: "B/a/original.jpg", match_attempts: 0, description }],
  });
  await fake.db.storage.from(BUCKET).upload("B/a/original.jpg", await photo());
  return fake;
}

describe("seller hint", () => {
  it("parses only well-formed fields and drops quotes and control characters", () => {
    expect(parseHint(null)).toBeUndefined();
    expect(parseHint({})).toBeUndefined();
    expect(parseHint({ title: 'Stitch "LE 500"\nDLP', characters: ["Stitch", 4, "stitch"], sets: "x" })).toEqual({
      title: "Stitch LE 500 DLP", characters: ["Stitch", "stitch"], keywords: [], sets: [], terms: [],
    });
    expect(hintContext(undefined)).toBe("");
    expect(hintContext({ title: "Stitch" })).toContain('"Stitch"');
  });

  it("passes the stored hint to matching and keeps it for the next re-match", async () => {
    const fake = await itemWith({ hint: { title: "Stitch LE 500", sets: ["Lilo & Stitch"] } });
    const match = vi.fn(async (_photo: Buffer, _ctx?: unknown) => result("possible", null));
    const row = fake.tables.bulk_image_items[0];
    expect(await matchItem({ ...row } as never, { db: fake.db, match, clean: vi.fn() })).toBe("suggested");
    expect(match.mock.calls[0][1]).toMatchObject({ hint: { title: "Stitch LE 500", sets: ["Lilo & Stitch"] } });
    expect(row.description).toMatchObject({ characters: ["Stitch"], hint: { title: "Stitch LE 500" } });
  });

  it("sets aside a confident match to a pin that already has a catalogue photo, only when asked", async () => {
    const fake = await itemWith({ hint: { title: "x", skipIfPinHasImage: true } });
    const row = fake.tables.bulk_image_items[0];
    const deps = { db: fake.db, match: vi.fn(async () => result("confident", "https://x.supabase.co/storage/v1/object/public/pin-catalogue/p.jpg")), clean: vi.fn() };
    expect(await matchItem({ ...row } as never, deps)).toBe("skipped");
    expect(row.review_notes).toMatch(/already has a catalogue photo/);
  });

  it("does not set aside possible matches, hotlinked eBay images, or batches without the flag", async () => {
    for (const [hint, band, url] of [
      [{ title: "x", skipIfPinHasImage: true }, "possible", "https://cdn.test/p.jpg"],
      [{ title: "x", skipIfPinHasImage: true }, "confident", "https://i.ebayimg.com/images/g/abc/s-l1600.jpg"],
      [{ title: "x" }, "confident", "https://cdn.test/p.jpg"],
    ] as const) {
      const fake = await itemWith({ hint });
      const row = fake.tables.bulk_image_items[0];
      const deps = { db: fake.db, match: vi.fn(async () => result(band, url)), clean: vi.fn() };
      expect(await matchItem({ ...row } as never, deps)).toBe("suggested");
    }
    expect(isApprovedCatalogueImage(null)).toBe(false);
    expect(isApprovedCatalogueImage("not a url")).toBe(false);
  });
});

// ── LE size and year tell sibling pins in one series apart ───────────────────
import type { CataloguePin, PinRepository } from "@workspace/pin-repository";
import { matchPhoto } from "./match";
import { buildCatalogueText } from "../pinRank";

const sibling = (id: string, le: number, year: number): CataloguePin => ({
  id, title: `Mulan Portraits ${id}`, brand: "Disney Employee Center", collection: "Mulan Portraits",
  characters: ["Mulan"], categories: [], limitedEditionSize: le, releaseYear: year, edition: "Limited Edition",
} as unknown as CataloguePin);

describe("listing LE size and year", () => {
  it("are shown to the ranking only when asked, so scans keep their prompt", () => {
    const pins = [sibling("PHUK-1", 250, 2020)];
    expect(buildCatalogueText(pins)).not.toContain("LE 250");
    expect(buildCatalogueText(pins, { details: true })).toContain("| LE 250 | 2020");
  });

  it("point the ranking at the same-LE sibling and send it to the picture check", async () => {
    const pins = [sibling("PHUK-1", 300, 2020), sibling("PHUK-2", 250, 2020), sibling("PHUK-3", 250, 2019), sibling("PHUK-4", 400, 2020)];
    const prompts: string[] = [];
    let call = 0;
    const openai = {
      chat: { completions: { create: vi.fn(async (body: { messages: Array<{ content: unknown }> }) => {
        call++;
        prompts.push(JSON.stringify(body.messages));
        if (call === 1) return { choices: [{ message: { content: JSON.stringify({ characters: ["Mulan"], keywords: ["portrait"], text: "" }) } }] };
        if (call === 2) return { choices: [{ message: { content: JSON.stringify({ matches: [
          { pinId: "PHUK-1", confidence: 60, reasoning: "series" }, { pinId: "PHUK-4", confidence: 50, reasoning: "series" },
          { pinId: "PHUK-3", confidence: 40, reasoning: "series" },
        ] }) } }] };
        return { choices: [{ message: { content: JSON.stringify({ matches: [{ pinId: "PHUK-2", confidence: 90, reasoning: "same art" }] }) } }] };
      }) } },
    } as never;
    const repository = { searchPins: vi.fn(async () => pins), getPinsByIds: vi.fn(async () => []) } as unknown as PinRepository;
    const refs = Object.fromEntries(pins.map((p) => [p.id, `https://ref.test/${p.id}.jpg`]));
    const fetched: string[] = [];
    await matchPhoto(await sharp({ create: { width: 40, height: 40, channels: 3, background: "#00f" } }).jpeg().toBuffer(), {
      openai, model: "m", repository,
      referenceImages: async () => refs,
      fetchImage: async (url) => { fetched.push(url); return "data:image/jpeg;base64,AAAA"; },
      hint: { title: "Disney DEC 2020 Mulan Portraits Mushu and Ancestors LE 250 pin", editionSize: 250, year: 2020, terms: ["Mulan Portraits Mushu and Ancestors"] },
    });
    expect(prompts[1]).toContain("LE 250, released 2020");
    expect(prompts[1]).toContain("Candidates with that edition size: PHUK-2.");
    expect(prompts[1]).toContain("| LE 250 | 2020");
    // PHUK-2 (LE 250, 2020) wasn't ranked, but the picture check still saw it; PHUK-3 (2019) didn't qualify.
    expect(fetched).toContain("https://ref.test/PHUK-2.jpg");
    expect(repository.searchPins).toHaveBeenCalledWith("Mulan Portraits Mushu and Ancestors", expect.anything());
  });
});

describe("listing-first candidates in the matcher", () => {
  it("always shortlists them, tells the ranking, and sends them to the picture check", async () => {
    const right = { ...sibling("PHUK-00000001", 300, 2019), title: "WDI D23 Expo 2019 Sidekicks - Snow White & Dopey" } as CataloguePin;
    const wrong = { ...sibling("PHUK-00000003", 3000, 2022), title: "Dopey and Sneezy Dancing with Snow White" } as CataloguePin;
    const prompts: string[] = [];
    let call = 0;
    const openai = { chat: { completions: { create: vi.fn(async (body: { messages: unknown }) => {
      call++;
      prompts.push(JSON.stringify(body.messages));
      if (call === 1) return { choices: [{ message: { content: JSON.stringify({ characters: ["Snow White", "Dopey"], keywords: [], text: "" }) } }] };
      if (call === 2) return { choices: [{ message: { content: JSON.stringify({ matches: [{ pinId: "PHUK-00000003", confidence: 40, reasoning: "x" }] }) } }] };
      return { choices: [{ message: { content: JSON.stringify({ matches: [{ pinId: "PHUK-00000001", confidence: 92, reasoning: "same" }] }) } }] };
    }) } } } as never;
    // The text search only finds the wrong pin; the listing candidate comes from getPinsByIds.
    const repository = {
      searchPins: vi.fn(async () => [wrong]),
      getPinsByIds: vi.fn(async (ids: string[]) => (ids.includes("PHUK-00000001") ? [right] : [])),
    } as unknown as PinRepository;
    const fetched: string[] = [];
    const result = await matchPhoto(await sharp({ create: { width: 40, height: 40, channels: 3, background: "#0f0" } }).jpeg().toBuffer(), {
      openai, model: "m", repository,
      referenceImages: async (ids) => Object.fromEntries(ids.map((id) => [id, `https://ref.test/${id}.jpg`])),
      fetchImage: async (url) => { fetched.push(url); return "data:image/jpeg;base64,AAAA"; },
      hint: { title: "Disney WDI D23 2019 Sidekicks Series Snow White and Dopey LE 300 pin", editionSize: 300, year: 2019, candidates: ["PHUK-00000001"], textStrong: true },
    });
    expect(prompts[1]).toContain("PHUK-00000001");
    expect(prompts[1]).toContain("fits the listing clearly best");
    expect(fetched).toContain("https://ref.test/PHUK-00000001.jpg");
    expect(result.candidates[0].pinhuntId).toBe("PHUK-00000001");
  });
});

describe("seller listings when the picture check confirms nothing", () => {
  const rapunzel = (id: string, title: string, collection: string) =>
    ({ ...sibling(id, 300, 2010), title, collection } as unknown as CataloguePin);
  const dssh = rapunzel("PHUK-10020206", "Rapunzel Stained Glass", "Tangled");
  const palm = rapunzel("PHUK-10058990", "Rapunzel", "Pink A La Mode (PALM) - Princess Stained Glass");

  function ai(rankFirst: string, verify: Array<{ pinId: string; confidence: number }>) {
    const prompts: string[] = [];
    let call = 0;
    const openai = { chat: { completions: { create: vi.fn(async (body: { messages: unknown }) => {
      call++;
      prompts.push(JSON.stringify(body.messages));
      if (call === 1) return { choices: [{ message: { content: JSON.stringify({ characters: ["Rapunzel"], keywords: [], text: "" }) } }] };
      if (call === 2) return { choices: [{ message: { content: JSON.stringify({ matches: [
        { pinId: rankFirst, confidence: 55, reasoning: "x" },
        { pinId: rankFirst === palm.id ? dssh.id : palm.id, confidence: 45, reasoning: "y" },
      ] }) } }] };
      return { choices: [{ message: { content: JSON.stringify(verify.map((v) => ({ ...v, reasoning: "z" }))) } }] };
    }) } } } as never;
    return { openai, prompts };
  }
  const deps = (openai: never) => ({
    openai, model: "m",
    repository: { searchPins: vi.fn(async () => [palm, dssh]), getPinsByIds: vi.fn(async (ids: string[]) => [palm, dssh].filter((p) => ids.includes(p.id))) } as unknown as PinRepository,
    referenceImages: async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, `https://ref.test/${id}.jpg`])),
    fetchImage: async () => "data:image/jpeg;base64,AAAA",
  });
  const photo = () => sharp({ create: { width: 40, height: 40, channels: 3, background: "#fa0" } }).jpeg().toBuffer();
  const hint = { title: "Disney DSSH Rapunzel Stained Glass Lantern LE 300 Pin", editionSize: 300, candidates: [dssh.id, palm.id] };

  it("show the listing's best catalogue match first, never as confident", async () => {
    const { openai } = ai(palm.id, [{ pinId: palm.id, confidence: 25 }, { pinId: dssh.id, confidence: 20 }]);
    const r = await matchPhoto(await photo(), { ...deps(openai), hint });
    expect(r.candidates[0].pinhuntId).toBe(dssh.id);
    expect(r.candidates[0].reasoning).toMatch(/seller's listing/);
    expect(r.band).not.toBe("confident");
  });

  it("but a pin the picture check confirmed stays first", async () => {
    const { openai } = ai(palm.id, [{ pinId: palm.id, confidence: 95 }, { pinId: dssh.id, confidence: 20 }]);
    const r = await matchPhoto(await photo(), { ...deps(openai), hint });
    expect(r.candidates[0].pinhuntId).toBe(palm.id);
  });

  it("tell the picture check that a spinner may show its other face", async () => {
    const spinner = { ...sibling("PHUK-10088806", 3000, 2024), title: "Louis & Ray Spinner", collection: "Princess and the Frog 15th Anniversary" } as unknown as CataloguePin;
    const { openai, prompts } = ai(spinner.id, [{ pinId: spinner.id, confidence: 80 }]);
    await matchPhoto(await photo(), {
      ...deps(openai),
      repository: { searchPins: vi.fn(async () => [spinner]), getPinsByIds: vi.fn(async () => [spinner]) } as unknown as PinRepository,
      hint: { title: "Princess and the Frog 15th Anniversary Ray and Luis LE 3000", candidates: [spinner.id] },
    });
    expect(prompts.at(-1)).toMatch(/different centre picture alone is NOT a mismatch/);
  });
});

describe("picture check that couldn't run", () => {
  it("sends the photo to Problems (retry) instead of Review", async () => {
    const fake = await itemWith({ hint: { title: "x" } });
    const row = fake.tables.bulk_image_items[0];
    const res = { ...result("possible", null), problem: "Couldn't look up reference pictures, so the match wasn't checked against a picture.", problemKind: "lookup" as const };
    expect(await matchItem({ ...row } as never, { db: fake.db, match: vi.fn(async () => res), clean: vi.fn() })).toBe("failed");
    expect(row).toMatchObject({ status: "failed", failed_stage: "match" });
    expect(String(row.error)).toMatch(/Picture check couldn't run/);
  });

  it("still reviews a photo whose candidates simply have no reference picture", async () => {
    const fake = await itemWith({ hint: { title: "x" } });
    const row = fake.tables.bulk_image_items[0];
    const res = { ...result("possible", null), problem: "No reference pictures were found", problemKind: "none_found" as const };
    expect(await matchItem({ ...row } as never, { db: fake.db, match: vi.fn(async () => res), clean: vi.fn() })).toBe("suggested");
  });
});
