import { beforeEach, describe, expect, it, vi } from "vitest";

// Collector boards (#923): the 30-day retention sweep, which pictures a
// collector may see, and the limits from the #921 decision.

const mem = vi.hoisted(() => ({
  scans: [] as Array<Record<string, unknown>>,
  objects: new Set<string>(),
  deleted: [] as string[],
  failDelete: new Set<string>(),
  failList: new Set<string>(),
  listedBefore: [] as string[],
}));

vi.mock("@workspace/integrations-openai-ai-server", () => ({ isAiConfigured: () => true, getOpenAIClient: () => ({}) }));
vi.mock("./store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store")>()),
  // Like the real query: before `before`, from `from` (inclusive), oldest first, `limit` rows.
  listCollectorScansBefore: async (before: string, limit = 100, from?: string) => {
    mem.listedBefore.push(before);
    return mem.scans
      .filter((s) => String(s.created_at) < before && (!from || String(s.created_at) >= from))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)))
      .slice(0, limit);
  },
  listObjects: async (bucket: string, folder: string) => {
    if (mem.failList.has(folder.split("/")[0])) throw new Error("Could not list images: storage unavailable");
    return [...mem.objects].filter((k) => k.startsWith(`${bucket}/${folder}/`)).map((k) => k.slice(bucket.length + 1));
  },
  removeObjects: async (bucket: string, paths: string[]) => { for (const p of paths) mem.objects.delete(`${bucket}/${p}`); },
  deleteScan: async (id: string) => {
    if (mem.failDelete.has(id)) throw new Error("delete failed");
    mem.deleted.push(id);
  },
}));

import { isPublicCatalogueUrl, purgeExpiredCollectorBoards } from "./collector";
import { collectorBoardCeilingUsd, collectorGlobalDailyBoards, collectorMaxPins, collectorUserDailyBoards, usageUsd } from "./collectorLimits";

const NOW = Date.parse("2026-12-07T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();

beforeEach(() => {
  mem.scans = [
    { id: "old", mode: "collector", created_at: daysAgo(31), image_path: "old/board.jpg", stats: { original: { path: "old/original.jpg" } } },
    { id: "sent", mode: "collector", created_at: daysAgo(40), image_path: "sent/board.jpg", stats: {} },
    { id: "recent", mode: "collector", created_at: daysAgo(29), image_path: "recent/board.jpg", stats: {} },
    { id: "admin", mode: "catalogue_capture", created_at: daysAgo(90), image_path: "admin/board.jpg", stats: {} },
  ];
  mem.objects = new Set([
    "board-scans/old/board.jpg", "board-scans/old/original.jpg", "board-scans/old/crops/001.jpg", "board-scans/old/crops/002.jpg",
    "board-scans/sent/board.jpg", "board-scans/sent/crops/001.jpg",
    "pin-contributed-images/collector-1/PHUK-1/board-sent-item.jpg",
    "board-scans/recent/board.jpg", "board-scans/recent/crops/001.jpg",
    "board-scans/admin/board.jpg",
  ]);
  mem.deleted = [];
  mem.failDelete = new Set();
  mem.failList = new Set();
  mem.listedBefore = [];
});

describe("retention: collector boards go after 30 days", () => {
  it("deletes boards over 30 days old with their photo, original and crops; keeps sent-in copies", async () => {
    const result = await purgeExpiredCollectorBoards(NOW);
    expect(mem.listedBefore[0]).toBe(daysAgo(30));
    expect(result).toEqual({ deleted: 2, failed: 0 });
    expect(mem.deleted).toEqual(["sent", "old"]); // oldest first
    expect([...mem.objects].sort()).toEqual([
      "board-scans/admin/board.jpg",
      "board-scans/recent/board.jpg",
      "board-scans/recent/crops/001.jpg",
      // The crop sent in lives on as its contribution's own copy.
      "pin-contributed-images/collector-1/PHUK-1/board-sent-item.jpg",
    ]);
  });

  it("never touches an admin's catalogue board, even if one is listed", async () => {
    await purgeExpiredCollectorBoards(NOW);
    expect(mem.deleted).not.toContain("admin");
    expect(mem.objects.has("board-scans/admin/board.jpg")).toBe(true);
  });

  it("carries on past a board it can't delete, and counts it", async () => {
    mem.failDelete.add("old");
    expect(await purgeExpiredCollectorBoards(NOW)).toEqual({ deleted: 1, failed: 1 });
    expect(mem.deleted).toEqual(["sent"]);
  });

  it("keeps a board whose crops can't be listed, so its crops aren't orphaned (security review of #1012)", async () => {
    mem.failList.add("old");
    expect(await purgeExpiredCollectorBoards(NOW)).toEqual({ deleted: 1, failed: 1 });
    expect(mem.deleted).toEqual(["sent"]);
    // Nothing of the kept board was removed: the next sweep can still find and delete it all.
    expect(mem.objects.has("board-scans/old/board.jpg")).toBe(true);
    expect(mem.objects.has("board-scans/old/crops/001.jpg")).toBe(true);
    mem.failList.clear();
    mem.scans = mem.scans.filter((s) => !mem.deleted.includes(String(s.id)));
    expect(await purgeExpiredCollectorBoards(NOW)).toEqual({ deleted: 1, failed: 0 });
    expect(mem.objects.has("board-scans/old/crops/001.jpg")).toBe(false);
  });

  it("pages past boards it can't delete, so newer expired boards are still reached", async () => {
    // A full page of failing boards, oldest first, then one deletable board.
    mem.scans = [
      ...Array.from({ length: 3 }, (_, i) => ({ id: `stuck-${i}`, mode: "collector", created_at: daysAgo(60 - i), image_path: `stuck-${i}/board.jpg`, stats: {} })),
      { id: "newer", mode: "collector", created_at: daysAgo(35), image_path: "newer/board.jpg", stats: {} },
    ];
    for (let i = 0; i < 3; i++) mem.failDelete.add(`stuck-${i}`);
    expect(await purgeExpiredCollectorBoards(NOW, 3)).toEqual({ deleted: 1, failed: 3 });
    expect(mem.deleted).toEqual(["newer"]);
  });

  it("is safe to run again", async () => {
    await purgeExpiredCollectorBoards(NOW);
    mem.scans = mem.scans.filter((s) => !mem.deleted.includes(String(s.id)));
    expect(await purgeExpiredCollectorBoards(NOW)).toEqual({ deleted: 0, failed: 0 });
  });
});

describe("pictures a collector may see", () => {
  const base = "https://proj.supabase.test";
  it("only public PinHunt catalogue photos", () => {
    expect(isPublicCatalogueUrl(`${base}/storage/v1/object/public/pin-catalogue/PHUK-1.jpg`, base)).toBe(true);
    expect(isPublicCatalogueUrl(`${base}/storage/v1/object/public/pin-catalogue/a/b.jpg`, `${base}/`)).toBe(true);
    for (const url of [
      "https://pinandpop.example/1.jpg",
      `${base}/storage/v1/object/public/pin-references/1.jpg`,
      `${base}/storage/v1/object/sign/pin-catalogue/1.jpg?token=x`,
      `${base}/storage/v1/object/public/pin-catalogue/../pin-contributed-images/x.jpg`,
      `https://other.supabase.test/storage/v1/object/public/pin-catalogue/1.jpg`,
      null,
      "",
    ]) expect(isPublicCatalogueUrl(url, base)).toBe(false);
    expect(isPublicCatalogueUrl(`http://proj.test/storage/v1/object/public/pin-catalogue/1.jpg`, "http://proj.test")).toBe(false);
    expect(isPublicCatalogueUrl(`${base}/storage/v1/object/public/pin-catalogue/1.jpg`, undefined)).toBe(false);
  });
});

describe("limits (#921: $0.15 and 60 pins per board)", () => {
  it("defaults", () => {
    const env = {} as NodeJS.ProcessEnv;
    expect(collectorMaxPins(env)).toBe(60);
    expect(collectorBoardCeilingUsd(env)).toBe(0.15);
    expect(collectorUserDailyBoards(env)).toBe(3);
    expect(collectorGlobalDailyBoards(env)).toBe(66);
    expect(usageUsd({ inputTokens: 1_000_000, outputTokens: 1_000_000 }, env)).toBeCloseTo(1.4);
  });

  it("can be changed without a code change; nonsense falls back to the default", () => {
    const env = { BOARD_SCAN_COLLECTOR_MAX_USD: "0.2", BOARD_SCAN_COLLECTOR_DAILY_USD: "20", BOARD_SCAN_COLLECTOR_MAX_PINS: "abc", BOARD_SCAN_COLLECTOR_USER_DAILY: "-1" } as NodeJS.ProcessEnv;
    expect(collectorBoardCeilingUsd(env)).toBe(0.2);
    expect(collectorGlobalDailyBoards(env)).toBe(100);
    expect(collectorMaxPins(env)).toBe(60);
    expect(collectorUserDailyBoards(env)).toBe(3);
  });
});
