import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #944: among hundreds of pins of one character, a candidate with a real
// catalogue photo gets a place in the picture check even when the title-only
// ranking leaves it out. All upstreams are mocked.
const create = vi.fn();

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) } }),
}));
vi.mock("@workspace/integrations-openai-ai-server", () => ({
  isAiConfigured: () => true,
  getOpenAIClient: () => ({ chat: { completions: { create } } }),
}));
const pin = (id: string, title: string, collection: string, imageUrl: string | null = null) =>
  ({ id, title, brand: "Disney", collection, characters: ["Maleficent"], mainCharacter: "Maleficent", imageUrl });
// 30 photo-less Maleficent pins, then the one with a photo (the real pin).
const many = Array.from({ length: 30 }, (_, i) => pin(`PHUK-200000${String(i).padStart(2, "0")}`, `Maleficent ${i}`, `Villains ${i}`));
const cutie = pin("PHUK-10128924", "Maleficent", "Animated Cuties Mystery Collection Series 2", "https://cdn.test/pin-catalogue/cutie.jpg");
const state = vi.hoisted(() => ({ inCandidates: true, big: false, photoSearches: [] as unknown[] }));
const lots = Array.from({ length: 200 }, (_, i) => pin(`PHUK-3${String(i).padStart(7, "0")}`, `Maleficent ${i}`, `Set ${i}`));
vi.mock("@workspace/pin-repository", () => ({
  createSupabasePinRepository: () => ({
    // The direct "this character, with a photo" lookup finds the pin even
    // when the candidate search doesn't.
    searchPins: async (_q: string, f: { hasImage?: boolean } = {}) => {
      if (f.hasImage) { state.photoSearches.push(f); return [cutie]; }
      return [];
    },
    getPinsByIds: async () => [],
  }),
}));
vi.mock("../services/scanCandidates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/scanCandidates")>()),
  findCandidates: async () => (state.big ? lots : state.inCandidates ? [...many, cutie] : many),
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
  recordUsage: async () => {},
}));

import app from "../app";
import { SCAN_MAX_CANDIDATES } from "./scan";

const reply = (content: string) => ({ choices: [{ message: { content } }] });
const scan = () => request(app).post("/api/scan/identify").set("Authorization", "Bearer test-token").send({ imageBase64: "AAAA" });

beforeEach(() => {
  create.mockReset();
  Object.assign(state, { inCandidates: true, big: false, photoSearches: [] });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + Math.floor(Math.random() * 1e9) + 1e6);
});

describe("same-character pins with a photo in the picture check (#944)", () => {
  it("shows the photo pin to the picture check although the ranking missed it, and it can win", async () => {
    create
      .mockResolvedValueOnce(reply('{"characters":["Maleficent"],"keywords":["chibi"],"text":""}'))
      .mockResolvedValueOnce(reply('[{"pinId":"PHUK-20000001","confidence":55,"reasoning":"Chibi"},{"pinId":"PHUK-20000002","confidence":50,"reasoning":"Chibi"},{"pinId":"PHUK-20000003","confidence":45,"reasoning":"Chibi"}]'))
      .mockResolvedValueOnce(reply('[{"pinId":"PHUK-10128924","confidence":92,"reasoning":"Same pin","format_match":true},{"pinId":"PHUK-20000001","confidence":20,"reasoning":"No"}]'));
    const res = await scan();
    expect(res.status).toBe(200);
    // Still describe, rank and verify: no extra AI call (#944).
    expect(create).toHaveBeenCalledTimes(3);
    const compared = JSON.stringify(create.mock.calls[2][0].messages);
    expect(compared).toContain("Reference for PHUK-10128924");
    expect(res.body.matches[0]).toMatchObject({ pinId: "PHUK-10128924", verified: true });
  });

  it("finds it by the character-with-photo lookup when it isn't among the candidates", async () => {
    state.inCandidates = false;
    create
      .mockResolvedValueOnce(reply('{"characters":["Maleficent"],"keywords":["chibi"],"text":""}'))
      .mockResolvedValueOnce(reply('[{"pinId":"PHUK-20000001","confidence":55,"reasoning":"Chibi"}]'))
      .mockResolvedValueOnce(reply('[{"pinId":"PHUK-10128924","confidence":92,"reasoning":"Same pin","format_match":true}]'));
    const res = await scan();
    expect(state.photoSearches).toEqual([expect.objectContaining({ character: "Maleficent", hasImage: true, limit: 10 })]);
    // The ranking was shown it too, and the picture check compared it.
    expect(JSON.stringify(create.mock.calls[1][0].messages)).toContain("PHUK-10128924");
    expect(JSON.stringify(create.mock.calls[2][0].messages)).toContain("Reference for PHUK-10128924");
    expect(res.body.matches[0]).toMatchObject({ pinId: "PHUK-10128924", verified: true });
  });

  it("keeps the ranking's top 2 first in the picture check", async () => {
    create
      .mockResolvedValueOnce(reply('{"characters":["Maleficent"],"keywords":[],"text":""}'))
      .mockResolvedValueOnce(reply('[{"pinId":"PHUK-20000001","confidence":55,"reasoning":"a"},{"pinId":"PHUK-20000002","confidence":50,"reasoning":"b"}]'))
      .mockResolvedValueOnce(reply('[{"pinId":"PHUK-20000001","confidence":70,"reasoning":"a","format_match":true}]'));
    await scan();
    const refs = JSON.stringify(create.mock.calls[2][0].messages).match(/Reference for PHUK-\d+/g) ?? [];
    expect(refs.slice(0, 3)).toEqual(["Reference for PHUK-20000001", "Reference for PHUK-20000002", "Reference for PHUK-10128924"]);
  });

  it("keeps the ranking's list within SCAN_MAX_CANDIDATES when the photo pins are added", async () => {
    state.big = true;
    create
      .mockResolvedValueOnce(reply('{"characters":["Maleficent"],"keywords":[],"text":""}'))
      .mockResolvedValueOnce(reply('[{"pinId":"PHUK-30000001","confidence":55,"reasoning":"a"}]'))
      .mockResolvedValueOnce(reply('[{"pinId":"PHUK-30000001","confidence":70,"reasoning":"a","format_match":true}]'));
    await scan();
    const ranking = JSON.stringify(create.mock.calls[1][0].messages);
    const ids = new Set(ranking.match(/PHUK-\d{8}/g) ?? []);
    expect(ids.has("PHUK-10128924")).toBe(true);
    expect(ids.size).toBeLessThanOrEqual(SCAN_MAX_CANDIDATES);
  });
});

describe("withSimilarTitles (#944, migration 105)", () => {
  const anonPins = [pin("PHUK-10128924", "Malificent", "Animated Cuties Mystery Collection Series 2"), pin("PHUK-1", "Maleficent Dragon", "Villains")];
  const anonRepo = () => ({
    searchPins: async () => [],
    getPinsByIds: vi.fn(async (ids: string[]) => anonPins.filter((p) => ids.includes(p.id))),
  });

  it("asks the service-role source for ids and loads the pins through the scan's own repository, in order", async () => {
    const { withSimilarTitles } = await import("./scan");
    const repo = anonRepo();
    const source = { similarTitleIds: vi.fn(async () => ["PHUK-10128924", "PHUK-404", "PHUK-1"]) };
    const wrapped = withSimilarTitles(repo as never, source as never);
    const out = await wrapped.searchSimilarTitles!("Maleficent", 20);
    expect(source.similarTitleIds).toHaveBeenCalledWith("Maleficent", 20);
    expect(repo.getPinsByIds).toHaveBeenCalledWith(["PHUK-10128924", "PHUK-404", "PHUK-1"]);
    // An id the scan's repository can't see (RLS) is simply left out.
    expect(out.map((p) => p.id)).toEqual(["PHUK-10128924", "PHUK-1"]);
  });

  it("leaves the repository as it is without a source", async () => {
    const { withSimilarTitles } = await import("./scan");
    const repo = anonRepo();
    expect(withSimilarTitles(repo as never, null)).toBe(repo);
  });
});
