import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { CataloguePin, PinRepository } from "@workspace/pin-repository";
import { matchPhoto, type BulkMatchResult } from "./match";
import { matchItem, processBatch, BUCKET } from "./pipeline";
import { createFakeDb } from "./fakeDb.test-helper";

vi.mock("../watermark", () => ({ watermarkPinPhoto: async (b: Buffer) => b }));

const photo = async () => sharp({ create: { width: 40, height: 40, channels: 3, background: "#0a0" } }).jpeg().toBuffer();
const pin = { id: "x", pinhuntId: "PHUK-00000001", title: "Pin", brand: "b", collection: "c", characters: [], categories: [] } as unknown as CataloguePin;

/** Each reply reports its own usage, so the sum can be checked. */
function openaiWithUsage(replies: Array<{ content: string; in: number; out: number }>) {
  return {
    chat: { completions: { create: vi.fn(async () => {
      const r = replies.shift()!;
      return { choices: [{ message: { content: r.content } }], usage: { prompt_tokens: r.in, completion_tokens: r.out } };
    }) } },
  } as never;
}

const result = (inputTokens: number, outputTokens: number): BulkMatchResult => ({
  candidates: [{ pinhuntId: "PHUK-1", title: "t", collection: "c", brand: "b", edition: null, characters: [], imageUrl: null, confidence: 80, reasoning: "r" }],
  description: { characters: [], keywords: [] }, topConfidence: 80, band: "possible", verified: false, aiCalls: 2, inputTokens, outputTokens,
});

describe("bulk match token use", () => {
  it("matchPhoto returns the summed token usage of its AI calls", async () => {
    const openai = openaiWithUsage([
      { content: JSON.stringify({ characters: [], keywords: ["star"] }), in: 1000, out: 50 },
      { content: JSON.stringify([{ pinId: "PHUK-00000001", confidence: 70, reasoning: "x" }]), in: 4000, out: 120 },
    ]);
    const repository = { searchPins: vi.fn(async () => [{ ...pin, id: "PHUK-00000001" }]) } as unknown as PinRepository;
    const r = await matchPhoto(await photo(), { openai, model: "m", repository });
    expect(r.aiCalls).toBe(2);
    expect(r.inputTokens).toBe(5000);
    expect(r.outputTokens).toBe(170);
  });

  it("a processed batch accumulates tokens in its stats, next to the keys already there", async () => {
    const items = ["a", "b"].map((id, i) => ({ id, batch_id: "B", status: "uploaded", original_path: `B/${id}.jpg`, match_attempts: 0, created_at: String(i) }));
    const fake = createFakeDb({ bulk_image_items: items, bulk_image_batches: [{ id: "B", stats: { setHints: ["Set A"] } }] });
    for (const p of ["B/a.jpg", "B/b.jpg"]) await fake.db.storage.from(BUCKET).upload(p, await photo());
    const match = vi.fn()
      .mockResolvedValueOnce(result(5000, 170))
      .mockResolvedValueOnce(result(4000, 100));
    const { done } = await processBatch("B", { db: fake.db, match, clean: vi.fn() }, ["match"]);
    await done;
    expect(fake.tables.bulk_image_batches[0].stats).toEqual({ setHints: ["Set A"], tokens: { input: 9000, output: 270 } });
  });

  it("matchItem adds a photo's tokens to the caller's total only once it is saved", async () => {
    const fake = createFakeDb({ bulk_image_items: [{ id: "a", batch_id: "B", status: "uploaded", original_path: "B/a.jpg", match_attempts: 0 }] });
    await fake.db.storage.from(BUCKET).upload("B/a.jpg", await photo());
    const tokens = { input: 10, output: 1 };
    await matchItem({ id: "a", original_path: "B/a.jpg", match_attempts: 0 }, { db: fake.db, match: vi.fn(async () => result(300, 20)), clean: vi.fn() }, [], tokens);
    expect(tokens).toEqual({ input: 310, output: 21 });
  });
});
