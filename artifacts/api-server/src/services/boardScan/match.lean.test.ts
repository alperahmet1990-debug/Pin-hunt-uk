import { afterEach, describe, expect, it, vi } from "vitest";
import type { CataloguePin, PinRepository } from "@workspace/pin-repository";

vi.mock("../scanReasoning", () => ({ withScanReasoning: (fn: (extra: object) => unknown) => fn({}) }));
vi.mock("./references", () => ({
  fetchReferenceImage: async (url: string) => `data:image/jpeg;base64,${Buffer.from(url).toString("base64")}`,
}));

import { LEAN_REFERENCES, matchCrop } from "./match";
import { emptyUsage } from "./detect";

// The lean picture check (bulk matcher, 10 Dec 2026): when the ranking is
// confident and agrees with the seller listing, only the top two pictures are
// compared; otherwise nothing changes.

const ids = ["PHUK-1", "PHUK-2", "PHUK-3", "PHUK-4", "PHUK-5", "PHUK-6", "PHUK-7"];
const pins = ids.map((id) => ({ id, title: `Pin ${id}`, brand: "Disney", collection: "Toy Story", characters: [] }) as unknown as CataloguePin);
const byIds = async (want: string[]) => pins.filter((p) => want.includes(p.id));
const repository = { searchPins: async () => pins, getPinsByIds: byIds } as unknown as PinRepository;
const refs = Object.fromEntries(ids.map((id) => [id, `https://p/${id}.jpg`]));
const reply = (content: string) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });

/** A ranking with the given top two scores; the rest trail far behind. */
const rankingOf = (top: string, a: number, b: number) => JSON.stringify([
  { pinId: top, confidence: a, reasoning: "ranked" },
  ...ids.filter((id) => id !== top).slice(0, 4).map((pinId, i) => ({ pinId, confidence: i === 0 ? b : 20 - i, reasoning: "ranked" })),
]);

function fakeOpenAI(ranking: string, verifyAnswer: string) {
  const create = vi.fn(async (req: { messages: Array<{ content: unknown }> }) =>
    String(req.messages[0].content).startsWith("You verify") ? reply(verifyAnswer) : reply(ranking));
  return { create, openai: { chat: { completions: { create } } } as never };
}
const verifyCall = (create: ReturnType<typeof fakeOpenAI>["create"]) =>
  create.mock.calls.map(([r]) => r).find((r) => String(r.messages[0].content).startsWith("You verify"));
const imagesIn = (req: { messages: Array<{ content: unknown }> }) =>
  (req.messages[1].content as Array<{ type: string }>).filter((c) => c.type === "image_url").length;

const deps = (openai: never) => ({
  openai, model: "m", repository, referenceImages: async () => refs,
  // Look-alikes that would normally join the picture check.
  pictureSearch: async () => ["PHUK-6", "PHUK-7"],
});
const listing = { candidates: ["PHUK-1", "PHUK-4"], strong: true, editionSize: 300 };

describe("matchCrop lean picture check", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("compares only the top two pictures when the ranking is confident and agrees with the listing", async () => {
    const confirmed = JSON.stringify([{ pinId: "PHUK-1", confidence: 95, reasoning: "same pin" }]);
    const { create, openai } = fakeOpenAI(rankingOf("PHUK-1", 95, 40), confirmed);
    const out = await matchCrop(Buffer.from("x"), { characters: ["Woody"], keywords: [], text: "" }, deps(openai), emptyUsage(), { listing, lean: true });
    // The user's photo plus LEAN_REFERENCES references.
    expect(imagesIn(verifyCall(create)!)).toBe(1 + LEAN_REFERENCES);
    // Still confirmed by its own picture, so it can be confident.
    expect(out.candidates[0]).toMatchObject({ pinId: "PHUK-1", confidence: 95, verified: true });
  });

  it("still runs the picture check in lean mode when BOARD_MATCH_ALWAYS_COMPARE is off", async () => {
    vi.stubEnv("BOARD_MATCH_ALWAYS_COMPARE", "false");
    const confirmed = JSON.stringify([{ pinId: "PHUK-1", confidence: 95, reasoning: "same pin" }]);
    const { create, openai } = fakeOpenAI(rankingOf("PHUK-1", 95, 40), confirmed);
    const out = await matchCrop(Buffer.from("x"), { characters: ["Woody"], keywords: [], text: "" }, deps(openai), emptyUsage(), { listing, lean: true });
    expect(verifyCall(create)).toBeDefined();
    expect(out.candidates[0]).toMatchObject({ verified: true });
  });

  it("keeps the full check when the ranking's top pick isn't the listing's best match", async () => {
    const { create, openai } = fakeOpenAI(rankingOf("PHUK-2", 95, 40), JSON.stringify([{ pinId: "PHUK-2", confidence: 90, reasoning: "r" }]));
    await matchCrop(Buffer.from("x"), { characters: ["Woody"], keywords: [], text: "" }, deps(openai), emptyUsage(), { listing, lean: true });
    expect(imagesIn(verifyCall(create)!)).toBeGreaterThan(1 + LEAN_REFERENCES);
  });

  it("keeps the full check when the ranking isn't confident", async () => {
    const { create, openai } = fakeOpenAI(rankingOf("PHUK-1", 80, 70), JSON.stringify([{ pinId: "PHUK-1", confidence: 90, reasoning: "r" }]));
    await matchCrop(Buffer.from("x"), { characters: ["Woody"], keywords: [], text: "" }, deps(openai), emptyUsage(), { listing, lean: true });
    expect(imagesIn(verifyCall(create)!)).toBeGreaterThan(1 + LEAN_REFERENCES);
  });

  it("changes nothing without lean (board scans)", async () => {
    const { create, openai } = fakeOpenAI(rankingOf("PHUK-1", 95, 40), JSON.stringify([{ pinId: "PHUK-1", confidence: 95, reasoning: "r" }]));
    await matchCrop(Buffer.from("x"), { characters: ["Woody"], keywords: [], text: "" }, deps(openai), emptyUsage(), { listing });
    expect(imagesIn(verifyCall(create)!)).toBeGreaterThan(1 + LEAN_REFERENCES);
  });

  it("without lean and with the check forced off, a confident match isn't checked (control for the test above)", async () => {
    vi.stubEnv("BOARD_MATCH_ALWAYS_COMPARE", "false");
    const { create, openai } = fakeOpenAI(rankingOf("PHUK-1", 95, 40), "[]");
    const noExtras = { openai, model: "m", repository, referenceImages: async () => refs };
    await matchCrop(Buffer.from("x"), { characters: ["Woody"], keywords: [], text: "" }, noExtras as never, emptyUsage(), { listing: { candidates: ["PHUK-1"] } });
    expect(verifyCall(create)).toBeUndefined();
  });

  it("uses the listing's best match, not the first search hit, to decide", async () => {
    // The listing's best is PHUK-4; the ranking's confident top is PHUK-1 (the first search hit): full check.
    const { create, openai } = fakeOpenAI(rankingOf("PHUK-1", 95, 40), JSON.stringify([{ pinId: "PHUK-1", confidence: 90, reasoning: "r" }]));
    await matchCrop(Buffer.from("x"), { characters: ["Woody"], keywords: [], text: "" }, deps(openai), emptyUsage(), { listing: { candidates: ["PHUK-4", "PHUK-1"], strong: true }, lean: true });
    expect(imagesIn(verifyCall(create)!)).toBeGreaterThan(1 + LEAN_REFERENCES);
  });
});
