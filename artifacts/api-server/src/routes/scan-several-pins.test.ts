import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A photo of several pins (a board, a lanyard) asks for one pin at a time.
// All upstreams are mocked: no real Supabase, OpenAI, Vision or Vertex traffic.
const create = vi.fn();
const usage = vi.hoisted(() => ({ recorded: [] as Array<{ hash: string | null; result: unknown }> }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) } }),
}));
vi.mock("@workspace/integrations-openai-ai-server", () => ({
  isAiConfigured: () => true,
  getOpenAIClient: () => ({ chat: { completions: { create } } }),
}));
const pin = (id: string, title: string) => ({ id, title, brand: "Disney", collection: "Toy Story", characters: ["Woody"], imageUrl: null });
vi.mock("@workspace/pin-repository", () => ({
  createSupabasePinRepository: () => ({ searchPins: async () => [], getPinsByIds: async () => [] }),
}));
vi.mock("../services/scanCandidates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/scanCandidates")>()),
  findCandidates: async () => [pin("PHUK-10000001", "Woody Sheriff Star")],
}));
vi.mock("../services/boardScan/references", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/boardScan/references")>()),
  fetchReferenceImage: async (url: string) => `data:image/jpeg;base64,${Buffer.from(url).toString("base64")}`,
}));
vi.mock("../services/scanReferenceImages", () => ({
  pinAndPopReferenceImages: async (ids: string[]) => new Map(ids.map((id) => [id, `https://pinandpop.com/ref/${id}.jpg`])),
}));
vi.mock("../services/google-vision", () => ({ getVisionSignals: async () => null, visionSearchTerms: () => [] }));
vi.mock("../services/usage-caps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/usage-caps")>()),
  cachedResult: async () => null,
  withinDailyCap: async () => true,
  recordUsage: async (_user: string, _kind: string, hash: string | null, result?: unknown) => {
    usage.recorded.push({ hash, result });
  },
}));

import app from "../app";
import { describedPinCount, SEVERAL_PINS_MIN } from "./scan";

const reply = (content: string) => ({ choices: [{ message: { content } }] });
const scan = (body: Record<string, unknown> = {}, image = "AAAA") =>
  request(app).post("/api/scan/identify").set("Authorization", "Bearer test-token").send({ imageBase64: image, ...body });

/** Describe, then a full scan's ranking and picture check. */
const fullScan = (description: string) =>
  create
    .mockResolvedValueOnce(reply(description))
    .mockResolvedValueOnce(reply('[{"pinId":"PHUK-10000001","confidence":70,"reasoning":"Star"}]'))
    .mockResolvedValueOnce(reply('[{"pinId":"PHUK-10000001","confidence":90,"reasoning":"Same star","format_match":true}]'));

beforeEach(() => {
  create.mockReset();
  usage.recorded = [];
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + Math.floor(Math.random() * 1e9) + 1e6);
});

describe("describedPinCount", () => {
  it("reads a whole number of pins, as a number or a string", () => {
    expect(describedPinCount({ pins: 1 })).toBe(1);
    expect(describedPinCount({ pins: 6 })).toBe(6);
    expect(describedPinCount({ pins: " 3 " })).toBe(3);
    expect(describedPinCount({ pins: 0 })).toBe(0);
  });

  it("gives no count for anything else, so the scan carries on as normal", () => {
    for (const v of [undefined, null, "several", "", -1, 2.5, Number.NaN, 5000, [2], { n: 2 }]) {
      expect(describedPinCount({ pins: v })).toBeNull();
    }
    expect(describedPinCount({})).toBeNull();
    expect(describedPinCount(null)).toBeNull();
  });

  it("warns from two pins", () => {
    expect(SEVERAL_PINS_MIN).toBe(2);
  });
});

describe("POST /api/scan/identify with several pins in the photo", () => {
  const check = { checkSeveralPins: true };

  it("stops after the describe call and asks for one pin at a time", async () => {
    create.mockResolvedValueOnce(reply('{"pins":6,"characters":["Woody","Buzz Lightyear"],"keywords":["sheriff star"],"text":""}'));
    const res = await scan(check);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ matches: [], status: "several_pins", severalPins: true, pinCount: 6 });
    // No ranking or picture-check call: one paid AI call in all.
    expect(create).toHaveBeenCalledTimes(1);
    // It counts towards the daily cap, but saves no result to reuse.
    expect(usage.recorded).toHaveLength(1);
    expect(usage.recorded[0].result ?? null).toBeNull();
  });

  it("gives an app that doesn't ask for the check (older builds, Add a pin) a normal scan, even of a board", async () => {
    fullScan('{"pins":6,"characters":["Woody"],"keywords":["star"],"text":""}');
    const res = await scan();
    expect(res.status).toBe(200);
    expect(res.body.severalPins).toBeUndefined();
    expect(res.body.matches[0]).toMatchObject({ pinId: "PHUK-10000001" });
    expect(create).toHaveBeenCalledTimes(3);
  });

  it("asks the describe step to count pins, and to count a complex single pin as one", async () => {
    create.mockResolvedValueOnce(reply('{"pins":2,"characters":[],"keywords":[],"text":""}'));
    await scan(check);
    const prompt = String(create.mock.calls[0][0].messages[0].content);
    expect(prompt).toContain('"pins"');
    for (const word of ["dangles", "sliders", "spinners", "several characters", "backing card", "cut off by the edge", "If unsure, use 1"]) {
      expect(prompt).toContain(word);
    }
  });

  it("identifies a single pin as before, however many characters it shows", async () => {
    fullScan('{"pins":1,"characters":["Woody","Jessie","Bullseye"],"keywords":["riding"],"text":""}');
    const res = await scan(check);
    expect(res.status).toBe(200);
    expect(res.body.severalPins).toBeUndefined();
    expect(res.body.matches[0]).toMatchObject({ pinId: "PHUK-10000001" });
    expect(create).toHaveBeenCalledTimes(3);
  });

  it("carries on as a normal scan when the description gives no count", async () => {
    fullScan('{"characters":["Woody"],"keywords":["star"],"text":""}');
    const res = await scan(check);
    expect(res.status).toBe(200);
    expect(res.body.severalPins).toBeUndefined();
    expect(res.body.matches).toHaveLength(1);
  });

  it("identifies anyway when asked, straight away, without the cooldown", async () => {
    create.mockResolvedValueOnce(reply('{"pins":3,"characters":["Woody"],"keywords":[],"text":""}'));
    const first = await scan(check);
    expect(first.body.severalPins).toBe(true);

    // The same second: a normal rescan would hit the 5 s cooldown.
    fullScan('{"pins":3,"characters":["Woody"],"keywords":["star"],"text":""}');
    const anyway = await scan({ checkSeveralPins: false });
    expect(anyway.status).toBe(200);
    expect(anyway.body.severalPins).toBeUndefined();
    expect(anyway.body.matches[0]).toMatchObject({ pinId: "PHUK-10000001" });
  });

  it("only skips the cooldown for the photo that was warned about", async () => {
    create.mockResolvedValueOnce(reply('{"pins":3,"characters":[],"keywords":[],"text":""}'));
    await scan(check);
    // A different photo is still held by the cooldown.
    const other = await scan({ checkSeveralPins: false }, "BBBB");
    expect(other.status).toBe(429);
  });

  it("only checks when the flag is exactly true", async () => {
    fullScan('{"pins":4,"characters":["Woody"],"keywords":["star"],"text":""}');
    const res = await scan({ checkSeveralPins: "yes" });
    expect(res.body.severalPins).toBeUndefined();
  });
});
