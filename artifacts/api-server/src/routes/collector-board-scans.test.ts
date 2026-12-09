import request from "supertest";
import sharp from "sharp";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Collector board scans (#923): the flag, the photo permission, the daily
// caps (which fail closed), only your own board, a collector-safe view, and
// "Send this photo" → a pending contribution, never a published one.

const SUPABASE = "https://proj.supabase.test";

const state = vi.hoisted(() => ({
  userId: "collector-1",
  mine: 0,
  mineByUser: {} as Record<string, number>,
  everyone: 0,
  countFails: false,
  reserveFails: false,
  reserveCalls: [] as Array<Record<string, unknown>>,
  existing: null as null | Record<string, unknown>,
  inserted: [] as Array<Record<string, unknown>>,
  uploads: [] as string[],
  enqueued: [] as string[],
  scans: new Map<string, Record<string, unknown>>(),
  items: new Map<string, Record<string, unknown>>(),
  itemUpdates: [] as Array<[string, Record<string, unknown>]>,
  photoCapOk: true,
  pending: false,
  contributions: [] as Array<{ userId: string; pinId: string; storagePath: string; consentGranted: boolean }>,
  published: 0,
  removed: [] as string[],
  featureAllowed: true as boolean | "error",
  featureChecks: [] as Array<[string, string]>,
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    // A "user:<id>" token signs in as that collector, so parallel requests can
    // be different people; any other token is state.userId.
    auth: {
      getUser: async (token?: string) => ({
        data: { user: { id: token?.startsWith("user:") ? token.slice(5) : state.userId } },
        error: null,
      }),
    },
  }),
}));
vi.mock("@workspace/integrations-openai-ai-server", () => ({
  isAiConfigured: () => true,
  getOpenAIClient: () => ({}),
}));
vi.mock("../services/usage-caps", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/usage-caps")>()),
  withinPhotoCap: async () => state.photoCapOk,
}));
vi.mock("../services/contributed-images", () => ({
  publishContributedImage: async () => { state.published += 1; },
}));
vi.mock("@workspace/pin-repository", () => ({
  createSupabasePinRepository: () => ({
    getPinByPinhuntId: async (id: string) => (id === "PHUK-GONE" ? null : { id, title: id }),
  }),
  createSupabaseUserRepository: () => ({
    hasPendingContributedImage: async (userId: string, pinId: string) =>
      state.pending || state.contributions.some((c) => c.userId === userId && c.pinId === pinId),
    createContributedImage: async (userId: string, pinId: string, o: { storagePath: string; consentGranted: boolean }) => {
      state.contributions.push({ userId, pinId, ...o });
      return { id: `img-${state.contributions.length}`, status: "pending" };
    },
  }),
}));
vi.mock("../services/boardScan/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/boardScan/store")>()),
  countCollectorScansSince: async (_since: string, createdBy?: string) => {
    if (state.countFails) throw new Error("database down");
    if (!createdBy) return state.everyone;
    return createdBy === state.userId ? state.mine : (state.mineByUser[createdBy] ?? 0);
  },
  findScanByHash: async () => state.existing,
  insertScan: async (row: Record<string, unknown>) => {
    state.inserted.push(row);
    return { id: "scan-new", created_at: new Date().toISOString(), stats: {}, ...row };
  },
  // Mirrors reserve_collector_board_scan (migration 112): the counts and the
  // insert happen with nothing in between, as under its advisory lock.
  reserveCollectorScan: async (input: { userId: string; imageSha256: string; width: number; height: number; userLimit: number; globalLimit: number }) => {
    state.reserveCalls.push(input);
    await new Promise((r) => setTimeout(r, 1)); // let parallel requests interleave up to here
    if (state.reserveFails) throw new Error("database down");
    // Each collector has their own count: state.mine for the default collector,
    // state.mineByUser for anyone else.
    const mine = input.userId === state.userId ? state.mine : (state.mineByUser[input.userId] ?? 0);
    if (mine >= input.userLimit) return { outcome: "user_cap" };
    if (state.everyone >= input.globalLimit) return { outcome: "global_cap" };
    if (input.userId === state.userId) state.mine += 1;
    else state.mineByUser[input.userId] = mine + 1;
    state.everyone += 1;
    const row = {
      created_by: input.userId, mode: "collector", status: "queued", image_path: "pending",
      image_sha256: input.imageSha256, image_width: input.width, image_height: input.height,
      permission_basis: "own_photo", permission_processing: true, permission_public_display: false,
      not_third_party_catalogue: true,
    };
    state.inserted.push(row);
    return { outcome: "ok", scan: { id: "scan-new", created_at: new Date().toISOString(), stats: {}, ...row } };
  },
  canUseFeature: async (userId: string, key: string) => {
    state.featureChecks.push([userId, key]);
    if (state.featureAllowed === "error") throw new Error("database down");
    return state.featureAllowed;
  },
  updateScan: async () => {},
  uploadObject: async (bucket: string, path: string) => { state.uploads.push(`${bucket}/${path}`); },
  downloadObject: async () => Buffer.from("crop"),
  removeObjects: async (bucket: string, paths: string[]) => { state.removed.push(...paths.map((p) => `${bucket}/${p}`)); },
  getScan: async (id: string) => state.scans.get(id) ?? null,
  listItems: async (scanId: string) => [...state.items.values()].filter((i) => i.board_scan_id === scanId),
  getItem: async (scanId: string, id: string) => {
    const i = state.items.get(id);
    return i && i.board_scan_id === scanId ? i : null;
  },
  updateItem: async (id: string, patch: Record<string, unknown>) => {
    state.itemUpdates.push([id, patch]);
    return Object.assign(state.items.get(id)!, patch);
  },
  setItemImageIfUnset: async (id: string, pinImageId: string) => {
    const item = state.items.get(id)!;
    if (item.pin_image_id) return false;
    state.itemUpdates.push([id, { pin_image_id: pinImageId }]);
    item.pin_image_id = pinImageId;
    return true;
  },
  signedUrls: async (_b: string, paths: string[]) => Object.fromEntries(paths.filter(Boolean).map((p) => [p, `https://signed.test/${p}`])),
}));
vi.mock("../services/boardScan/pipeline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/boardScan/pipeline")>()),
  enqueue: (id: string) => { state.enqueued.push(id); },
  reconcileStale: async (s: unknown) => s,
  isRunning: () => false,
}));

import app from "../app";
import { readFileSync } from "node:fs";
import { resetCollectorUploadLimitForTests } from "./collector-board-scans";
import { COLLECTOR_BOARD_NOTES, COLLECTOR_PIN_NOTES } from "../services/boardScan/collector";

let photo = "";
beforeAll(async () => {
  const board = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="48"><rect width="64" height="48" fill="#346"/><circle cx="18" cy="24" r="10" fill="#e8a33c"/><rect x="36" y="12" width="18" height="24" fill="#c33"/></svg>`;
  photo = (await sharp(Buffer.from(board)).jpeg().toBuffer()).toString("base64");
});

const permission = { ownPhoto: true, processing: true, notThirdPartyCatalogue: true };
const upload = (body: Record<string, unknown> = {}) =>
  request(app).post("/api/scan/board").set("Authorization", "Bearer t").send({ imageBase64: photo, permission, ...body });

function board(id: string, extra: Record<string, unknown> = {}) {
  state.scans.set(id, {
    id, mode: "collector", created_by: "collector-1", status: "ready", image_path: `${id}/board.jpg`,
    created_at: "2026-12-07T10:00:00Z", stats: {}, permission_basis: "own_photo", ...extra,
  });
}

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("BOARD_SCAN_COLLECTOR_ENABLED", "true");
  vi.stubEnv("SUPABASE_URL", SUPABASE);
  Object.assign(state, {
    userId: "collector-1", mine: 0, mineByUser: {}, everyone: 0, countFails: false, reserveFails: false, reserveCalls: [],
    existing: null, inserted: [], uploads: [], enqueued: [],
    itemUpdates: [], photoCapOk: true, pending: false, contributions: [], published: 0, removed: [],
    featureAllowed: true, featureChecks: [],
  });
  state.scans.clear();
  state.items.clear();
  resetCollectorUploadLimitForTests();
  board("b1", { stats: { inputTokens: 5000, outputTokens: 900, costLimitStopped: 2 }, detection_truncated: true });
  board("admin-board", { mode: "catalogue_capture", created_by: "collector-1" });
  board("other", { created_by: "collector-2" });
  state.items.set("i1", {
    id: "i1", board_scan_id: "b1", position: 1, box: { x: 0, y: 0, w: 0.5, h: 0.5 }, crop_path: "b1/crops/001.jpg",
    decision: "undecided", match_status: "suggested", pin_image_id: null, error: null,
    candidates: [
      { pinId: "PHUK-1", title: "Grogu", collection: "Mandalorian", confidence: 92, verified: true, imageUrl: `${SUPABASE}/storage/v1/object/public/pin-catalogue/PHUK-1.jpg` },
      { pinId: "PHUK-2", title: "Remy", collection: "Ratatouille", confidence: 40, verified: false, imageUrl: "https://pinandpop.example/2.jpg" },
      { pinId: "PHUK-3", title: "Woody", collection: "Toy Story", confidence: 30, verified: false, imageUrl: `${SUPABASE}/storage/v1/object/sign/pin-catalogue/PHUK-3.jpg?token=x` },
    ],
  });
  state.items.set("i2", { id: "i2", board_scan_id: "b1", position: 2, box: {}, crop_path: "b1/crops/002.jpg", decision: "excluded", candidates: [] });
});

describe("collector board scans (#923)", () => {
  it("is off unless BOARD_SCAN_COLLECTOR_ENABLED=true", async () => {
    for (const value of [undefined, "false", "1"]) {
      vi.stubEnv("BOARD_SCAN_COLLECTOR_ENABLED", value as string);
      expect((await upload()).status).toBe(404);
      expect((await request(app).get("/api/scan/board/b1").set("Authorization", "Bearer t")).status).toBe(404);
    }
    expect(state.inserted).toEqual([]);
  });

  it("only accounts the collector_board_scan flag covers may start a board or send a photo (#924)", async () => {
    state.featureAllowed = false;
    const start = await upload();
    expect(start.status).toBe(404);
    expect(start.body).toEqual({ error: "Not found" });
    const sent = await request(app).post("/api/scan/board/b1/pins/i1/send").set("Authorization", "Bearer t")
      .send({ pinId: "PHUK-1", consentGranted: true });
    expect(sent.status).toBe(404);
    expect(state.featureChecks).toEqual([["collector-1", "collector_board_scan"], ["collector-1", "collector_board_scan"]]);
    expect(state.inserted).toEqual([]);
    expect(state.uploads).toEqual([]);
    expect(state.contributions).toEqual([]);
    // Reading your own board isn't paid work and isn't gated.
    expect((await request(app).get("/api/scan/board/b1").set("Authorization", "Bearer t")).status).toBe(200);
  });

  it("the per-minute limits run before the flag check, so refused accounts can't make unlimited reads", async () => {
    state.featureAllowed = false;
    for (let i = 0; i < 6; i++) expect((await upload()).status).toBe(404);
    expect((await upload()).status).toBe(429);
    expect(state.featureChecks).toHaveLength(6);
    const send = () => request(app).post("/api/scan/board/b1/pins/i1/send").set("Authorization", "Bearer t").send({ pinId: "PHUK-1", consentGranted: true });
    for (let i = 0; i < 30; i++) expect((await send()).status).toBe(404);
    expect((await send()).status).toBe(429);
    expect(state.featureChecks).toHaveLength(36);
  });

  it("a flag check that fails is a 503, never let through", async () => {
    state.featureAllowed = "error";
    const res = await upload();
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).not.toContain("database down");
    expect(state.inserted).toEqual([]);
  });

  it("needs a signed-in collector", async () => {
    expect((await request(app).post("/api/scan/board").send({ imageBase64: photo, permission })).status).toBe(401);
  });

  it("needs the photo permission before anything is stored", async () => {
    for (const p of [{}, { ...permission, ownPhoto: false }, { ...permission, processing: undefined }, { ...permission, notThirdPartyCatalogue: false }]) {
      const res = await upload({ permission: p });
      expect(res.status).toBe(400);
    }
    expect(state.inserted).toEqual([]);
    expect(state.uploads).toEqual([]);
  });

  it("stores a collector board that can never be published, and starts matching", async () => {
    const res = await upload({ permission: { ...permission, publicDisplay: true } });
    expect(res.status).toBe(202);
    expect(state.inserted[0]).toMatchObject({
      created_by: "collector-1", mode: "collector", permission_basis: "own_photo",
      permission_processing: true, permission_public_display: false, not_third_party_catalogue: true,
    });
    expect(state.uploads).toEqual(["board-scans/scan-new/board.jpg"]);
    expect(state.enqueued).toEqual(["scan-new"]);
    expect(res.body.board).toMatchObject({ id: "scan-new", maxPins: 60 });
    // The caps and the row are one database step, with the configured limits.
    expect(state.reserveCalls).toEqual([expect.objectContaining({ userId: "collector-1", userLimit: 3, globalLimit: 66 })]);
  });

  it("migration 112 stores only a private collector board, and only the API can call it", () => {
    const sql = readFileSync(new URL("../../../../supabase/migrations/112_collector_board_scans.sql", import.meta.url), "utf8");
    const fn = sql.slice(sql.indexOf("create or replace function reserve_collector_board_scan"));
    expect(fn).toContain("pg_advisory_xact_lock");
    expect(fn).toMatch(/values \(\s*p_user, 'collector', 'queued', 'pending', p_image_sha256, p_image_width, p_image_height,\s*'own_photo', true, false, true\s*\)/);
    expect(fn).not.toMatch(/security definer/i);
    expect(fn).toContain("set search_path = public, pg_temp");
    expect(fn).toMatch(/revoke all on function reserve_collector_board_scan\([^)]*\)\s*from public, anon, authenticated;/);
    expect(fn).toMatch(/grant execute on function reserve_collector_board_scan\([^)]*\)\s*to service_role;/);
    expect(sql).toContain("--   drop function if exists reserve_collector_board_scan(uuid, text, integer, integer, integer, integer);");
  });

  describe("daily caps", () => {
    it("refuses a collector's 4th board in 24 hours", async () => {
      state.mine = 3;
      const res = await upload();
      expect(res.status).toBe(429);
      expect(res.body.code).toBe("daily_board_cap");
      expect(state.inserted).toEqual([]);
    });

    it("refuses once everyone's boards together reach the daily budget ($10 ÷ $0.15 = 66 boards)", async () => {
      state.everyone = 65;
      expect((await upload()).status).toBe(202);
      state.everyone = 66;
      const res = await upload();
      expect(res.status).toBe(429);
      expect(res.body.code).toBe("global_board_cap");
    });

    it("fails closed when the boards can't be counted", async () => {
      state.countFails = true;
      const res = await upload();
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("cap_unavailable");
      expect(state.inserted).toEqual([]);
      expect(state.enqueued).toEqual([]);
    });

    it("fails closed when the board can't be reserved", async () => {
      state.reserveFails = true;
      const res = await upload();
      expect(res.status).toBe(503);
      expect(res.body.code).toBe("cap_unavailable");
      expect(state.inserted).toEqual([]);
      expect(state.uploads).toEqual([]);
      expect(state.enqueued).toEqual([]);
    });

    it("parallel uploads can't get past a collector's daily limit", async () => {
      state.mine = 1; // two left today
      const results = await Promise.all(Array.from({ length: 5 }, () => upload()));
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([202, 202, 429, 429, 429]);
      expect(results.filter((r) => r.status === 429).every((r) => r.body.code === "daily_board_cap")).toBe(true);
      expect(state.inserted).toHaveLength(2);
      expect(state.enqueued).toHaveLength(2);
    });

    it("parallel uploads can't get past everyone's daily budget", async () => {
      state.everyone = 64; // two boards left for everyone today
      const users = ["c-a", "c-b", "c-c", "c-d"];
      // Each request carries its own token, so each signs in as a different
      // collector, none of whom is near their own limit.
      const results = await Promise.all(users.map((u) =>
        request(app).post("/api/scan/board").set("Authorization", `Bearer user:${u}`).send({ imageBase64: photo, permission })));
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual([202, 202, 429, 429]);
      expect(results.filter((r) => r.status === 429).every((r) => r.body.code === "global_board_cap")).toBe(true);
      // Four different collectors reached the reservation, and only two boards exist.
      expect(new Set(state.reserveCalls.map((c) => c.userId))).toEqual(new Set(users));
      expect(state.inserted).toHaveLength(2);
      expect(new Set(state.inserted.map((r) => r.created_by)).size).toBe(2);
    });

    it("refuses a photo over the pixel limit from its header, before any full decode", async () => {
      // A PNG whose header says 9,000 x 9,000 (81 MP) but carries no real image
      // data: sharp can only refuse it from the header.
      const { crc32 } = await import("node:zlib");
      const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
        const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body) >>> 0);
        return Buffer.concat([len, body, crc]);
      };
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(9000, 0); ihdr.writeUInt32BE(9000, 4);
      ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
      const png = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", ihdr), chunk("IDAT", Buffer.alloc(0)), chunk("IEND", Buffer.alloc(0)),
      ]);
      const res = await upload({ imageBase64: png.toString("base64") });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("photo_too_large");
      expect(state.reserveCalls).toEqual([]);
      expect(state.inserted).toEqual([]);
    });

    it("a collector at their limit costs no photo decode", async () => {
      state.mine = 3;
      const res = await upload({ imageBase64: Buffer.from("not a photo at all").toString("base64") });
      expect(res.status).toBe(429); // not 400: refused before the photo is read
      expect(res.body.code).toBe("daily_board_cap");
      expect(state.reserveCalls).toEqual([]);
    });

    it("limits uploads per collector per minute", async () => {
      state.mine = 3; // refused cheaply, but each still counts as an upload attempt
      const statuses: number[] = [];
      for (let i = 0; i < 7; i += 1) statuses.push((await upload()).status);
      expect(statuses.slice(0, 6).every((s) => s === 429)).toBe(true);
      const last = await upload();
      expect(last.status).toBe(429);
      expect(last.body.code).toBe("rate_limited");
    });

    it("the same photo again returns the earlier board without using a scan", async () => {
      state.mine = 2;
      state.existing = state.scans.get("b1")!;
      const res = await upload();
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ duplicate: true, board: { id: "b1" } });
      expect(state.inserted).toEqual([]);
      expect(state.reserveCalls).toEqual([]);
    });
  });

  describe("reading a board", () => {
    const get = (id: string) => request(app).get(`/api/scan/board/${id}`).set("Authorization", "Bearer t");

    it("a runaway client is slowed: 60 reads a minute, then 429", async () => {
      for (let i = 0; i < 60; i++) expect((await get("b1")).status).toBe(200);
      const res = await get("b1");
      expect(res.status).toBe(429);
      expect(res.body.code).toBe("rate_limited");
    });

    it("another collector's board, or an admin's catalogue board, is not found", async () => {
      expect((await get("other")).status).toBe(404);
      expect((await get("admin-board")).status).toBe(404);
      expect((await get("missing")).status).toBe(404);
      state.userId = "collector-2";
      expect((await get("b1")).status).toBe(404);
    });

    it("shows only what a collector needs: no costs, permission record or Pin & Pop pictures", async () => {
      const res = await get("b1");
      expect(res.status).toBe(200);
      expect(res.body.board).toMatchObject({ id: "b1", pinCount: 1, pinLimitReached: true, costLimitReached: true, maxPins: 60, deleteAfter: "2027-01-06T10:00:00.000Z" });
      const text = JSON.stringify(res.body);
      for (const hidden of ["inputTokens", "permission_basis", "created_by", "pinandpop", "stats", "image_sha256"]) expect(text).not.toContain(hidden);
      expect(res.body.pins).toHaveLength(1); // the excluded box isn't shown
      expect(res.body.pins[0].cropUrl).toBe("https://signed.test/b1/crops/001.jpg");
      expect(res.body.pins[0].candidates.map((c: { imageUrl: string | null }) => c.imageUrl)).toEqual([
        `${SUPABASE}/storage/v1/object/public/pin-catalogue/PHUK-1.jpg`, null, null,
      ]);
      expect(res.body.pins[0].candidates[0]).toMatchObject({ pinId: "PHUK-1", checkedAgainstPhoto: true });
    });

    it("never shows a collector the stored error text, only short notes", async () => {
      board("broken", { status: "failed", error: "OpenAI 500: upstream connect error at 10.0.0.7" });
      state.items.set("f1", {
        id: "f1", board_scan_id: "broken", position: 1, box: {}, crop_path: "broken/crops/001.jpg", decision: "undecided",
        match_status: "failed", error: "duplicate key value violates unique constraint \"pin_images_pkey\"", candidates: [],
      });
      state.items.set("f2", {
        id: "f2", board_scan_id: "broken", position: 2, box: {}, crop_path: "broken/crops/002.jpg", decision: "undecided",
        match_status: "suggested", error: "Couldn't look up reference pictures, so the match wasn't checked against a picture.", candidates: [],
      });
      state.items.set("f3", {
        id: "f3", board_scan_id: "broken", position: 3, box: {}, crop_path: "broken/crops/003.jpg", decision: "undecided",
        match_status: "unmatched", error: "Not matched: this board reached its scanning limit.", candidates: [],
      });
      const res = await get("broken");
      expect(res.status).toBe(200);
      expect(res.body.board.error).toBe(COLLECTOR_BOARD_NOTES.failed);
      expect(res.body.pins.map((p: { note: string | null }) => p.note)).toEqual([
        COLLECTOR_PIN_NOTES.failed, COLLECTOR_PIN_NOTES.notPictureChecked, COLLECTOR_PIN_NOTES.costLimit,
      ]);
      const text = JSON.stringify(res.body);
      for (const raw of ["OpenAI", "10.0.0.7", "duplicate key", "pin_images_pkey"]) expect(text).not.toContain(raw);
    });

    it("a board with no pins says so in collector words", async () => {
      board("empty", { status: "ready", error: "No pins were found in this photo. You can add pins by hand." });
      const res = await get("empty");
      expect(res.body.board.error).toBe(COLLECTOR_BOARD_NOTES.noPins);
    });
  });

  describe("Send this photo", () => {
    const send = (body: Record<string, unknown>, item = "i1", scan = "b1") =>
      request(app).post(`/api/scan/board/${scan}/pins/${item}/send`).set("Authorization", "Bearer t").send(body);

    it("turns the crop into a pending contribution with the rights tick, and never publishes it", async () => {
      const res = await send({ pinId: "PHUK-1", consentGranted: true });
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ sent: true, imageId: "img-1" });
      expect(state.uploads).toEqual(["pin-contributed-images/collector-1/PHUK-1/board-i1.jpg"]);
      expect(state.contributions).toEqual([{ userId: "collector-1", pinId: "PHUK-1", storagePath: "collector-1/PHUK-1/board-i1.jpg", consentGranted: true }]);
      expect(state.itemUpdates).toEqual([["i1", { pin_image_id: "img-1" }]]);
      expect(state.published).toBe(0);

      // Sending the same crop again is refused.
      const again = await send({ pinId: "PHUK-1", consentGranted: true });
      expect(again.status).toBe(409);
      expect(again.body.code).toBe("already_sent");
    });

    it("needs the rights tick", async () => {
      const res = await send({ pinId: "PHUK-1" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("consent_required");
      expect(state.contributions).toEqual([]);
    });

    it("keeps the daily photo cap (which fails closed)", async () => {
      state.photoCapOk = false;
      const res = await send({ pinId: "PHUK-1", consentGranted: true });
      expect(res.status).toBe(429);
      expect(res.body.code).toBe("daily_photo_cap");
      expect(state.uploads).toEqual([]);
    });

    it("refuses a pin that doesn't exist, or one already waiting for review", async () => {
      expect((await send({ pinId: "PHUK-GONE", consentGranted: true })).status).toBe(404);
      state.pending = true;
      expect((await send({ pinId: "PHUK-1", consentGranted: true })).status).toBe(409);
      expect(state.contributions).toEqual([]);
    });

    it("only from your own board, and only a pin that's on it", async () => {
      expect((await send({ pinId: "PHUK-1", consentGranted: true }, "i1", "other")).status).toBe(404);
      expect((await send({ pinId: "PHUK-1", consentGranted: true }, "i2")).status).toBe(404); // excluded box
      expect((await send({ pinId: "PHUK-1", consentGranted: true }, "nope")).status).toBe(404);
      state.userId = "collector-2";
      expect((await send({ pinId: "PHUK-1", consentGranted: true })).status).toBe(404);
      expect(state.contributions).toEqual([]);
    });

    it("two parallel sends of the same crop record one contribution", async () => {
      const [a, b] = await Promise.all([send({ pinId: "PHUK-1", consentGranted: true }), send({ pinId: "PHUK-1", consentGranted: true })]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect([a.body.code, b.body.code]).toContain("already_sent");
      expect(state.contributions).toHaveLength(1);
    });

    it("two parallel sends of the same pin from different crops leave one waiting for review", async () => {
      state.items.set("i3", { ...state.items.get("i1")!, id: "i3", position: 3, crop_path: "b1/crops/003.jpg", pin_image_id: null });
      const [a, b] = await Promise.all([send({ pinId: "PHUK-1", consentGranted: true }), send({ pinId: "PHUK-1", consentGranted: true }, "i3")]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect([a.body.code, b.body.code]).toContain("already_pending");
      expect(state.contributions).toHaveLength(1);
    });

    it("removes the copied photo if the contribution can't be recorded", async () => {
      const repo = await import("@workspace/pin-repository");
      const spy = vi.spyOn(repo, "createSupabaseUserRepository").mockReturnValue({
        hasPendingContributedImage: async () => false,
        createContributedImage: async () => { throw new Error("insert failed"); },
      } as never);
      const res = await send({ pinId: "PHUK-1", consentGranted: true });
      expect(res.status).toBe(500);
      expect(state.removed).toEqual(["pin-contributed-images/collector-1/PHUK-1/board-i1.jpg"]);
      expect(state.itemUpdates).toEqual([]);
      spy.mockRestore();
    });
  });

  it("offers no clean-up, approve or publish route to collectors", async () => {
    for (const path of ["approve", "approve-ready", "pins/i1/approve", "pins/i1/clean", "items/i1/approve", "rescan", "resume"]) {
      const res = await request(app).post(`/api/scan/board/b1/${path}`).set("Authorization", "Bearer t").send({});
      expect(res.status).toBe(404);
    }
    expect(state.published).toBe(0);
  });
});
