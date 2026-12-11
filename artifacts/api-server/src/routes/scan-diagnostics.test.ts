import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Scan diagnostics (services/scanDiagnostics.ts): only an admin who asks gets
// them. All upstreams are mocked: no real Supabase, OpenAI, Vision or Vertex.
const create = vi.fn();
const state = vi.hoisted(() => ({ admin: false, adminChecks: 0, adminThrows: false }));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: "user-1" } }, error: null }) } }),
}));
vi.mock("@workspace/integrations-openai-ai-server", () => ({
  isAiConfigured: () => true,
  getOpenAIClient: () => ({ chat: { completions: { create } } }),
}));
const pin = (id: string, title: string) => ({ id, title, brand: "Disney", collection: "Lilo & Stitch", characters: ["Stitch"], imageUrl: null });
vi.mock("@workspace/pin-repository", () => ({
  createSupabasePinRepository: () => ({
    searchPins: async () => [],
    getPinsByIds: async (ids: string[]) => ids.map((id) => pin(id, id)),
  }),
}));
vi.mock("../services/scanCandidates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/scanCandidates")>()),
  findCandidates: async () => [pin("PHUK-10000001", "Stitch Surfing"), pin("PHUK-10000002", "Stitch Sleeping")],
}));
vi.mock("../services/pictureIndex/vertex", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/pictureIndex/vertex")>()),
  pictureIndexConfigured: () => true,
}));
vi.mock("../services/pictureIndex/search", () => ({
  lookalikePins: async (_crop: Buffer, _count: number, onRows?: (rows: Array<{ pinhuntId: string; distance: number }>) => void) => {
    onRows?.([{ pinhuntId: "PHUK-10000009", distance: 0.04 }, { pinhuntId: "PHUK-10000001", distance: 0.09 }]);
    return ["PHUK-10000009", "PHUK-10000001"];
  },
}));
vi.mock("../services/boardScan/references", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/boardScan/references")>()),
  fetchReferenceImage: async (url: string) => `data:image/jpeg;base64,${Buffer.from(url).toString("base64")}`,
}));
vi.mock("../services/scanReferenceImages", () => ({
  pinAndPopReferenceImages: async (ids: string[]) => new Map(ids.map((id) => [id, `https://pinandpop.com/ref/${id}.jpg`])),
}));
vi.mock("../services/google-vision", () => ({
  getVisionSignals: async () => ({ ocrText: "", ocrLines: ["STITCH"], logos: ["Disney"], webEntities: [], bestGuessLabels: [] }),
  visionSearchTerms: () => [],
}));
vi.mock("../services/usage-caps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/usage-caps")>()),
  cachedResult: async () => null,
  withinDailyCap: async () => true,
  recordUsage: async () => {},
  isAdminUser: async () => {
    state.adminChecks++;
    if (state.adminThrows) throw new Error("admin check blew up");
    return state.admin;
  },
}));

import app from "../app";
import { rankCandidateList, SCAN_MAX_CANDIDATES, SCAN_PHOTO_PEERS_SEARCHED } from "./scan";
import { resetScanReasoningForTests } from "../services/scanReasoning";

const reply = (content: string, usage = { prompt_tokens: 1000, completion_tokens: 100, completion_tokens_details: { reasoning_tokens: 40 } }) =>
  ({ choices: [{ message: { content }, finish_reason: "stop" }], usage });
const scan = (opts: { header?: boolean; body?: boolean } = {}) => {
  const r = request(app).post("/api/scan/identify").set("Authorization", "Bearer test-token");
  if (opts.header) r.set("X-PinHunt-Scan-Diagnostics", "1");
  return r.send({ imageBase64: "AAAA", ...(opts.body ? { diagnostics: true } : {}) });
};
const mockCalls = () => create
  .mockResolvedValueOnce(reply('{"characters":["Stitch"],"keywords":["hula"],"text":""}'))
  .mockResolvedValueOnce(reply('[{"pinId":"PHUK-10000001","confidence":60,"reasoning":"Surf"},{"pinId":"PHUK-10000002","confidence":55,"reasoning":"Sleep"}]'))
  .mockResolvedValueOnce(reply('[{"pinId":"PHUK-10000009","confidence":91,"reasoning":"Same","format_match":true},{"pinId":"PHUK-10000001","confidence":20,"reasoning":"No"}]'));

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  create.mockReset();
  Object.assign(state, { admin: false, adminChecks: 0, adminThrows: false });
  resetScanReasoningForTests();
  vi.stubEnv("SCAN_PICTURE_SEARCH", "true");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + Math.floor(Math.random() * 1e9) + 1e6);
  log = vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  log.mockRestore();
  vi.unstubAllEnvs();
  resetScanReasoningForTests();
});

const timingsLine = () => JSON.parse(String(log.mock.calls.find((c: unknown[]) => c[0] === "[scan] timings:")![1]));

describe("scan diagnostics gating", () => {
  it("a collector's normal scan gets no diagnostics, and no admin check is made", async () => {
    mockCalls();
    const res = await scan();
    expect(res.status).toBe(200);
    expect(res.body.diagnostics).toBeUndefined();
    expect(state.adminChecks).toBe(0);
    expect(Object.keys(res.body).sort()).toEqual(["checked", "imageInsights", "matches", "scanId", "status", "timings"]);
  });

  it("a non-admin who asks (header or body) gets nothing extra", async () => {
    mockCalls();
    const a = await scan({ header: true });
    mockCalls();
    vi.setSystemTime(Date.now() + 60_000);
    const b = await scan({ body: true });
    expect(a.body.diagnostics).toBeUndefined();
    expect(b.body.diagnostics).toBeUndefined();
    expect(state.adminChecks).toBe(2);
  });

  it("an admin who asks gets the full diagnostics", async () => {
    state.admin = true;
    mockCalls();
    const res = await scan({ header: true });
    expect(res.status).toBe(200);
    const d = res.body.diagnostics;
    expect(d.calls.map((c: { stage: string }) => c.stage)).toEqual(["describe", "rank", "verify"]);
    expect(d.calls[0]).toMatchObject({ model: "gpt-5.5", imageDetail: ["high"], tokens: { inputTokens: 1000, outputTokens: 100, reasoningTokens: 40 }, costUsd: null });
    expect(d.calls[1]).toMatchObject({ model: "gpt-5.6-luna", reasoningEffort: "low", costUsd: 0.00032 });
    expect(d.calls[2].imageDetail[0]).toBe("high");
    expect(d.totals).toMatchObject({ inputTokens: 3000, outputTokens: 300, costComplete: false });
    expect(d.candidates.ids).toContain("PHUK-10000009");
    expect(d.candidates.count).toBe(d.candidates.ids.length);
    expect(d.rankTop3[0]).toEqual({ pinId: "PHUK-10000001", confidence: 60 });
    expect(d.verifyTop3[0]).toEqual({ pinId: "PHUK-10000009", confidence: 91 });
    expect(d.verify).toMatchObject({ plan: "compare", ran: true, changedTopPick: true });
    expect(d.pictureIndex).toMatchObject({ on: true, count: 2, topDistance: 0.04, margin: 0.05 });
    expect(d.vision).toMatchObject({ resultCount: 2 });
    expect(typeof d.vision.ms).toBe("number");
    expect(typeof d.pictureIndex.ms).toBe("number");
    expect(d.config).toMatchObject({ candidateCap: 150, rankImageDetail: "high", alwaysCompare: true, maxReferences: 3 });
    expect(typeof d.timings.total).toBe("number");
    // Pin & Pop reference links still never reach the app.
    expect(JSON.stringify(res.body)).not.toContain("pinandpop.com");
  });

  it("an admin who doesn't ask gets the normal response", async () => {
    state.admin = true;
    mockCalls();
    const res = await scan();
    expect(res.body.diagnostics).toBeUndefined();
  });

  it("the log line gets compact token, cost and decision fields, with no pin ids", async () => {
    mockCalls();
    await scan();
    const line = timingsLine();
    expect(line).toMatchObject({ outcome: "ok", cands: expect.any(Number), verifyPlan: "compare", verifyRan: true, verifyChanged: true, visionHits: 2, indexHits: 2, indexTop: 0.04 });
    expect(line.tok).toMatchObject({ in: 3000, out: 300, reasoning: 120 });
    expect(line.usd).toBeNull(); // gpt-5.5's price is unknown
    expect(line.usdKnown).toBeCloseTo(0.00064, 7);
    const raw = String(log.mock.calls.find((c: unknown[]) => c[0] === "[scan] timings:")![1]);
    expect(raw).not.toContain("PHUK");
    expect(raw.length).toBeLessThan(800);
  });
});

describe("benchmark switches in the scan", () => {
  it("unset: the ranking gets the photo at high detail, low effort everywhere, up to 150 candidates", async () => {
    mockCalls();
    await scan();
    expect(create.mock.calls[1][0].messages[1].content[0].image_url.detail).toBe("high");
    expect(create.mock.calls.map((c) => c[0].reasoning_effort)).toEqual(["low", "low", "low"]);
    expect(timingsLine().cands).toBeLessThanOrEqual(150);
  });

  it("set: rank detail, candidate cap and per-stage effort follow the env", async () => {
    vi.stubEnv("SCAN_RANK_IMAGE_DETAIL", "low");
    vi.stubEnv("SCAN_RANK_MAX_CANDIDATES", "3");
    vi.stubEnv("OPENAI_SCAN_RANK_REASONING_EFFORT", "minimal");
    vi.stubEnv("OPENAI_SCAN_VERIFY_REASONING_EFFORT", "medium");
    state.admin = true;
    mockCalls();
    const res = await scan({ header: true });
    expect(create.mock.calls[1][0].messages[1].content[0].image_url.detail).toBe("low");
    expect(create.mock.calls.map((c) => c[0].reasoning_effort)).toEqual(["low", "minimal", "medium"]);
    expect(res.body.diagnostics.candidates.count).toBe(3);
    expect(res.body.diagnostics.config).toMatchObject({ candidateCap: 3, rankImageDetail: "low", rankEffort: "minimal" });
    expect(res.body.diagnostics.calls[1].imageDetail).toEqual(["low"]);
  });
});

describe("reasoning effort in the diagnostics", () => {
  it("each call records the effort it actually sent; a rejected effort is kept, config shows the configured values", async () => {
    vi.stubEnv("OPENAI_SCAN_DESCRIBE_REASONING_EFFORT", "medium");
    state.admin = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The model rejects reasoning_effort on the first (describe) call; it is
    // retried without it, and nothing is sent on the later calls.
    create.mockRejectedValueOnce(Object.assign(new Error("Unsupported parameter: reasoning_effort"), { status: 400, param: "reasoning_effort" }));
    mockCalls();
    const res = await scan({ header: true });
    warn.mockRestore();
    expect(res.status).toBe(200);
    expect(create.mock.calls.map((c) => c[0].reasoning_effort)).toEqual(["medium", undefined, undefined, undefined]);
    const calls = res.body.diagnostics.calls;
    expect(calls.map((c: { stage: string }) => c.stage)).toEqual(["describe", "rank", "verify"]);
    expect(calls[0]).toMatchObject({ reasoningEffort: null, reasoningEffortRejected: "medium" });
    expect(calls[1]).toMatchObject({ reasoningEffort: null, reasoningEffortRejected: null });
    expect(calls[2]).toMatchObject({ reasoningEffort: null, reasoningEffortRejected: null });
    expect(res.body.diagnostics.config).toMatchObject({
      reasoningEffort: "low", describeEffort: "medium", rankEffort: "low", verifyEffort: "low", reasoningEffortSwitchedOff: false,
    });

    // The next scan: config still shows what's configured, says it's switched
    // off, and every call records that none was sent.
    mockCalls();
    vi.setSystemTime(Date.now() + 60_000);
    const next = await scan({ header: true });
    expect(next.body.diagnostics.config).toMatchObject({ describeEffort: "medium", reasoningEffortSwitchedOff: true });
    expect(next.body.diagnostics.calls.map((c: { reasoningEffort: unknown; reasoningEffortRejected: unknown }) => [c.reasoningEffort, c.reasoningEffortRejected]))
      .toEqual([[null, null], [null, null], [null, null]]);
  });

  it("without a rejection each call records its own stage's effort", async () => {
    vi.stubEnv("OPENAI_SCAN_RANK_REASONING_EFFORT", "minimal");
    state.admin = true;
    mockCalls();
    const res = await scan({ header: true });
    expect(res.body.diagnostics.calls.map((c: { reasoningEffort: unknown }) => c.reasoningEffort)).toEqual(["low", "minimal", "low"]);
    expect(res.body.diagnostics.calls.every((c: { reasoningEffortRejected: unknown }) => c.reasoningEffortRejected === null)).toBe(true);
  });
});

describe("diagnostics admin check when the scan ends early", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  beforeEach(() => { unhandled.length = 0; process.on("unhandledRejection", onUnhandled); });
  afterEach(() => { process.off("unhandledRejection", onUnhandled); });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

  it("a failing admin check on a scan that errors (500) is not an unhandled rejection", async () => {
    state.adminThrows = true;
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    create.mockRejectedValue(new Error("upstream broke"));
    const res = await scan({ header: true });
    await settle();
    err.mockRestore();
    expect(res.status).toBe(500);
    expect(res.body.diagnostics).toBeUndefined();
    expect(state.adminChecks).toBe(1);
    expect(unhandled).toEqual([]);
  });

  it("a failing admin check on a scan that answers normally just means no diagnostics", async () => {
    state.adminThrows = true;
    mockCalls();
    const res = await scan({ header: true });
    await settle();
    expect(res.status).toBe(200);
    expect(res.body.diagnostics).toBeUndefined();
    expect(unhandled).toEqual([]);
  });
});

describe("rank candidate list (collector-visible behaviour unchanged at the default cap)", () => {
  // The expression on main before the cap became configurable.
  const before = <T>(found: T[], photoExtras: T[]) => [...found.slice(0, SCAN_MAX_CANDIDATES - photoExtras.length), ...photoExtras];
  const ids = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

  it("matches main for every found length up to past the cap and every possible photo-peer count", () => {
    expect(SCAN_MAX_CANDIDATES).toBe(150);
    for (let f = 0; f <= SCAN_MAX_CANDIDATES + 20; f++) {
      for (let e = 0; e <= SCAN_PHOTO_PEERS_SEARCHED; e++) {
        const found = ids("F", f);
        const extras = ids("E", e);
        expect(rankCandidateList(found, extras, SCAN_MAX_CANDIDATES)).toEqual(before(found, extras));
      }
    }
  });

  it("a short found list keeps every candidate and every photo peer", () => {
    expect(rankCandidateList(ids("F", 3), ids("E", 2), SCAN_MAX_CANDIDATES)).toEqual(["F0", "F1", "F2", "E0", "E1"]);
    expect(rankCandidateList([], ids("E", 2), SCAN_MAX_CANDIDATES)).toEqual(["E0", "E1"]);
  });

  it("photo peers past the cap: never more than the cap (main went over it); can't happen in the scan", () => {
    // The scan takes at most SCAN_PHOTO_PEERS_SEARCHED photo peers, far below
    // the cap, so this case never reaches collectors either way.
    expect(SCAN_PHOTO_PEERS_SEARCHED).toBeLessThan(SCAN_MAX_CANDIDATES);
    const extras = ids("E", SCAN_MAX_CANDIDATES + 5);
    const now = rankCandidateList(ids("F", 10), extras, SCAN_MAX_CANDIDATES);
    expect(now).toEqual(extras.slice(0, SCAN_MAX_CANDIDATES));
    expect(before(ids("F", 10), extras).length).toBeGreaterThan(SCAN_MAX_CANDIDATES);
  });
});
