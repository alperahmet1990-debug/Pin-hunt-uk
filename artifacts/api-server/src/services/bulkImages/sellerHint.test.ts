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
  description: { characters: ["Stitch"], keywords: [] }, topConfidence: 95, band, verified: band === "confident", aiCalls: 3,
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
