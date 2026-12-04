import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { allowedStages, runProcess, supabaseSettings } from "./cli";
import { BUCKET } from "./pipeline";
import type { BulkMatchResult } from "./match";
import { createFakeDb } from "./fakeDb.test-helper";

const photo = async () => sharp({ create: { width: 40, height: 40, channels: 3, background: "#0a0" } }).jpeg().toBuffer();
const ok: BulkMatchResult = {
  candidates: [{ pinhuntId: "PHUK-1", title: "t", collection: "c", brand: "b", edition: null, characters: [], imageUrl: null, confidence: 80, reasoning: "r" }],
  description: { characters: [], keywords: [] }, topConfidence: 80, band: "possible", verified: false, aiCalls: 3, inputTokens: 0, outputTokens: 0,
};

describe("allowedStages", () => {
  it("runs a stage only when its keys are set", () => {
    expect(allowedStages(["match", "clean"], { OPENAI_API_KEY: "k" })).toEqual({
      run: ["match"], skipped: [{ stage: "clean", reason: "PIXIAN_API_ID / PIXIAN_API_SECRET are not set" }],
    });
    expect(allowedStages(["match"], {}).run).toEqual([]);
  });
});

describe("supabaseSettings", () => {
  it("names the missing settings", () => {
    expect(() => supabaseSettings({})).toThrow("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set");
    expect(() => supabaseSettings({ SUPABASE_URL: "u" })).toThrow("SUPABASE_SERVICE_ROLE_KEY is not set");
    expect(supabaseSettings({ SUPABASE_URL: "u", SUPABASE_SERVICE_ROLE_KEY: "k" })).toEqual({ url: "u", key: "k" });
  });
});

describe("runProcess", () => {
  it("matches waiting photos in every batch with work, and never confirms or publishes", async () => {
    const fake = createFakeDb({
      bulk_image_batches: [{ id: "B1", title: "Seller one", stats: {} }, { id: "B2", title: "Seller two", stats: {} }, { id: "B3", title: "done", stats: {} }],
      bulk_image_items: [
        { id: "a", batch_id: "B1", status: "uploaded", original_path: "B1/a.jpg", match_attempts: 0, created_at: "1" },
        { id: "b", batch_id: "B2", status: "uploaded", original_path: "B2/b.jpg", match_attempts: 0, created_at: "2" },
        { id: "c", batch_id: "B3", status: "published", original_path: "B3/c.jpg", match_attempts: 1, created_at: "0" },
      ],
    });
    for (const p of ["B1/a.jpg", "B2/b.jpg"]) await fake.db.storage.from(BUCKET).upload(p, await photo());
    const match = vi.fn(async () => ok);
    const clean = vi.fn();
    const r = await runProcess({ stages: ["match"] }, { db: fake.db, deps: { db: fake.db, match, clean } });
    expect(r.batches.map((b) => b.batchId)).toEqual(["B1", "B2"]);
    expect(match).toHaveBeenCalledTimes(2);
    expect(clean).not.toHaveBeenCalled();
    const statuses = Object.fromEntries(fake.tables.bulk_image_items.map((i) => [i.id, i.status]));
    expect(statuses).toEqual({ a: "suggested", b: "suggested", c: "published" });
    expect(r.batches[0]).toMatchObject({ title: "Seller one", before: { uploaded: 1 }, after: { suggested: 1 } });
  });

  it("only the batches named, when given", async () => {
    const fake = createFakeDb({
      bulk_image_batches: [{ id: "B1", stats: {} }, { id: "B2", stats: {} }],
      bulk_image_items: [
        { id: "a", batch_id: "B1", status: "uploaded", original_path: "B1/a.jpg", match_attempts: 0, created_at: "1" },
        { id: "b", batch_id: "B2", status: "uploaded", original_path: "B2/b.jpg", match_attempts: 0, created_at: "2" },
      ],
    });
    for (const p of ["B1/a.jpg", "B2/b.jpg"]) await fake.db.storage.from(BUCKET).upload(p, await photo());
    const match = vi.fn(async () => ok);
    const r = await runProcess({ stages: ["match"], batchIds: ["B2"] }, { db: fake.db, deps: { db: fake.db, match, clean: vi.fn() } });
    expect(r.batches.map((b) => b.batchId)).toEqual(["B2"]);
    expect(fake.tables.bulk_image_items.find((i) => i.id === "a")!.status).toBe("uploaded");
  });

  it("stops at the daily match limit and leaves the rest waiting", async () => {
    const fake = createFakeDb({
      bulk_image_batches: [{ id: "B1", stats: {} }, { id: "B2", stats: {} }],
      bulk_image_items: [
        { id: "a", batch_id: "B1", status: "uploaded", original_path: "B1/a.jpg", match_attempts: 0, created_at: "1" },
        { id: "b", batch_id: "B2", status: "uploaded", original_path: "B2/b.jpg", match_attempts: 0, created_at: "2" },
        // Already matched today: with a limit of 1, today's allowance is used.
        { id: "z", batch_id: "B0", status: "suggested", original_path: "B0/z.jpg", match_attempts: 1, created_at: "0", matched_at: new Date().toISOString() },
      ],
    });
    for (const p of ["B1/a.jpg", "B2/b.jpg"]) await fake.db.storage.from(BUCKET).upload(p, await photo());
    const match = vi.fn(async () => ok);
    const r = await runProcess({ stages: ["match"] }, { db: fake.db, deps: { db: fake.db, match, clean: vi.fn(), env: { BULK_MATCH_DAILY_LIMIT: "1" } } });
    expect(match).not.toHaveBeenCalled();
    expect(r.batches).toHaveLength(1);
    expect(r.batches[0].paused.match).toMatch(/limit/i);
  });

  it("does nothing without the keys for any stage", async () => {
    const r = await runProcess({ stages: [] });
    expect(r).toEqual({ stages: [], skipped: [], batches: [] });
  });
});
