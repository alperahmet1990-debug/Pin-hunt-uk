import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { DetectedPin } from "../boardScan/detect";
import { GROUP_CROP_CONTEXT, hintContext, parseHint } from "./match";
import { BUCKET, matchItem } from "./pipeline";
import { photoCreditForBulkItem } from "./publish";
import {
  cannotSplit, hintForSplitPin, MAX_SPLIT, parseSplitBoxes, previewSplit, sourceItemIdFor, splitItem, SplitError, type SplitDeps,
} from "./split";
import { createFakeDb } from "./fakeDb.test-helper";

const group = () => sharp({ create: { width: 400, height: 300, channels: 3, background: "#777" } })
  .composite([
    { input: { create: { width: 100, height: 100, channels: 3, background: "#d33" } }, left: 40, top: 100 },
    { input: { create: { width: 100, height: 100, channels: 3, background: "#3d3" } }, left: 260, top: 100 },
  ])
  .jpeg().toBuffer();

const detected = (x: number, extra: Partial<DetectedPin> = {}): DetectedPin => ({
  box: { x, y: 0.3, w: 0.25, h: 0.33 }, characters: ["Kermit"], keywords: [], text: "", occluded: false, partial: false, ...extra,
});

const sellerHint = {
  title: "Muppets 50th Anniversary boxed set of 2 pins LE 500",
  sets: ["Muppets 50th"], candidates: ["PHUK-00000001", "PHUK-00000002"], textStrong: true, skipIfPinHasImage: true,
};

async function setup(status = "suggested") {
  const parent = {
    id: "P", batch_id: "B", status, original_path: "B/P/original.jpg", original_filename: "muppets-set.jpg",
    original_sha256: "sha-P", review_notes: null, description: { pinCount: 2, hint: sellerHint },
  };
  const fake = createFakeDb({ bulk_image_items: [{ ...parent }] });
  await fake.db.storage.from(BUCKET).upload(parent.original_path, await group());
  const detect = vi.fn<SplitDeps["detect"]>(async () => ({
    pins: [detected(0.1), detected(0.65, { characters: ["Fozzie"], text: "50" }), detected(0.9, { box: { x: 0.9, y: 0.9, w: 0.01, h: 0.01 } })],
    truncated: false, usage: { calls: 1, inputTokens: 0, outputTokens: 0 },
  }));
  const deps: SplitDeps = { db: fake.db, detect, env: { BULK_AI_DAILY_CALLS: "100" } as NodeJS.ProcessEnv, retry: { sleep: async () => {} }, now: () => 1 };
  return { fake, parent, detect, deps };
}

describe("splitting a photo of several pins", () => {
  it("previews the pins found, dropping specks, and counts the detection against the AI budget", async () => {
    const { parent, deps, detect, fake } = await setup();
    const out = await previewSplit(parent, deps);
    expect(detect).toHaveBeenCalledOnce();
    expect(out.boxes).toHaveLength(2);
    expect(out.boxes[1].label).toBe("Fozzie · 50");
    expect(fake.ai.used).toBe(1); // a small photo: one detection call, no quarter passes
    expect(fake.tables.bulk_image_items).toHaveLength(1); // nothing saved
  });

  it("refuses the preview when the AI budget is spent, and makes no call", async () => {
    const { parent, deps, detect } = await setup();
    const err = await previewSplit(parent, { ...deps, env: { BULK_AI_DAILY_CALLS: "0" } as NodeJS.ProcessEnv }).catch((e) => e);
    expect(err).toBeInstanceOf(SplitError);
    expect(err.status).toBe(429);
    expect(detect).not.toHaveBeenCalled();
  });

  it("says so when fewer than two pins are found", async () => {
    const { parent, deps } = await setup();
    deps.detect = async () => ({ pins: [detected(0.1)], truncated: false, usage: { calls: 1, inputTokens: 0, outputTokens: 0 } });
    await expect(previewSplit(parent, deps)).rejects.toThrow(/Only one pin was found/);
  });

  it("makes one new photo per box, keeps the listing as a group clue, and skips the original", async () => {
    const { parent, deps, fake, detect } = await setup();
    const { itemIds } = await splitItem(parent, [{ x: 0.1, y: 0.3, w: 0.25, h: 0.33 }, { x: 0.65, y: 0.3, w: 0.25, h: 0.33 }], "admin", deps);
    expect(detect).not.toHaveBeenCalled(); // the split itself makes no AI call
    expect(fake.ai.used).toBe(0);
    expect(itemIds).toHaveLength(2);

    const rows = fake.tables.bulk_image_items;
    const original = rows.find((r) => r.id === "P")!;
    expect(original.status).toBe("skipped");
    expect(original.review_notes).toBe("Split into 2 pins");
    expect((original.description as { splitInto: string[] }).splitInto).toEqual(itemIds);

    const pins = rows.filter((r) => itemIds.includes(r.id as string));
    for (const [i, p] of pins.entries()) {
      expect(p.status).toBe("uploaded");
      expect(p.batch_id).toBe("B");
      expect(String(p.original_path)).toMatch(new RegExp(`^B/${p.id}/cropped-\\d+\\.jpg$`)); // cleaned as it is
      expect(p.original_filename).toBe(`muppets-set (pin ${i + 1} of 2).jpg`);
      expect(fake.files.has(`${BUCKET}/${p.original_path}`)).toBe(true);
      const d = p.description as { hint: Record<string, unknown>; split: Record<string, unknown> };
      expect(d.split).toMatchObject({ sourceItemId: "P", parentItemId: "P", index: i + 1, of: 2 });
      expect(d.hint).toMatchObject({ candidates: sellerHint.candidates, sets: sellerHint.sets, fromGroupPhoto: true, skipIfPinHasImage: true });
      expect(d.hint.textStrong).toBeUndefined(); // the title describes the group, not this pin
    }
    // The crops are different pictures (different pins).
    expect(pins[0].original_sha256).not.toBe(pins[1].original_sha256);

    // It can't be split again, reopened by mistake, or previewed again.
    const now = { ...parent, ...original };
    expect(cannotSplit(now)).toMatch(/already been split/);
    await expect(splitItem(parent, [{ x: 0, y: 0, w: 0.5, h: 0.5 }, { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }], "admin", deps))
      .rejects.toThrow(/changed while you were splitting/);
  });

  it("puts everything back when saving the pins fails", async () => {
    const { parent, deps, fake } = await setup();
    const realFrom = fake.db.from.bind(fake.db);
    const db = {
      ...fake.db,
      from: (t: string) => {
        const q = realFrom(t);
        return { ...q, insert: () => ({ then: (r: (v: unknown) => void) => r({ data: null, error: { message: "duplicate key" } }) }) };
      },
      storage: fake.db.storage,
    } as unknown as typeof fake.db;
    const removed: string[][] = [];
    const storage = { from: (b: string) => ({ ...fake.db.storage.from(b), remove: async (p: string[]) => { removed.push(p); return { data: [], error: null }; } }) };
    await expect(splitItem(parent, [{ x: 0.1, y: 0.3, w: 0.25, h: 0.33 }, { x: 0.65, y: 0.3, w: 0.25, h: 0.33 }], "admin",
      { ...deps, db: { ...db, storage } as unknown as typeof fake.db })).rejects.toThrow(/Could not save the pins/);
    const original = fake.tables.bulk_image_items.find((r) => r.id === "P")!;
    expect(original.status).toBe("suggested");
    expect((original.description as Record<string, unknown>).splitInto).toBeUndefined();
    expect(fake.tables.bulk_image_items).toHaveLength(1);
    expect(removed.flat()).toHaveLength(2);
  });

  it("only splits photos still under review", async () => {
    for (const status of ["confirmed", "cleaning", "cleaned", "published", "matching", "uploaded"]) {
      expect(cannotSplit({ id: "x", batch_id: "B", status, original_path: "p" })).toMatch(/can't be split now/);
    }
    expect(cannotSplit({ id: "x", batch_id: "B", status: "flagged", original_path: "p" })).toBeNull();
  });

  it("accepts 2 to 12 sensible boxes from the review page", () => {
    const box = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
    expect(parseSplitBoxes([box])).toBeNull();
    expect(parseSplitBoxes(Array(MAX_SPLIT + 1).fill(box))).toBeNull();
    expect(parseSplitBoxes([box, { x: 0.5, y: 0.5, w: 0.01, h: 0.3 }])).toBeNull(); // a speck
    expect(parseSplitBoxes([box, { x: "1", y: 0, w: 0.2, h: 0.2 }])).toBeNull();
    // A box running off the photo is trimmed to it.
    expect(parseSplitBoxes([box, { x: 0.9, y: 0.9, w: 0.3, h: 0.3 }])![1]).toEqual({ x: 0.9, y: 0.9, w: expect.closeTo(0.1), h: expect.closeTo(0.1) });
  });
});

describe("matching a split-off pin", () => {
  it("tells the model it is one pin from a group photo, with the title as the group's", () => {
    const hint = parseHint(hintForSplitPin(sellerHint))!;
    expect(hint.fromGroupPhoto).toBe(true);
    expect(hint.textStrong).toBeUndefined();
    expect(hintContext(hint)).toMatch(/describes the whole group/);
    expect(GROUP_CROP_CONTEXT).toMatch(/ONE pin from a seller's photo of several pins/);
  });

  it("keeps the link to its group photo when matched (and matched again)", async () => {
    const split = { sourceItemId: "P", parentItemId: "P", index: 1, of: 2, box: { x: 0, y: 0, w: 0.5, h: 0.5 } };
    const item = { id: "C", batch_id: "B", status: "uploaded", original_path: "B/C/cropped-1.jpg", match_attempts: 0, description: { hint: hintForSplitPin(sellerHint), split } };
    const fake = createFakeDb({ bulk_image_items: [{ ...item }] });
    await fake.db.storage.from(BUCKET).upload(item.original_path, await group());
    const match = vi.fn(async () => ({
      candidates: [], topConfidence: 0, band: "none" as const, verified: false, description: { characters: ["Kermit"], keywords: [] },
    }));
    await matchItem(item, { db: fake.db, match: match as never, clean: async (b) => b, reserve: async () => ({ allowed: true, used: 3, limit: 9 }) });
    const ctx = (match.mock.calls[0] as unknown as [Buffer, { hint: { fromGroupPhoto?: boolean } }])[1];
    expect(ctx.hint.fromGroupPhoto).toBe(true);
    expect((fake.tables.bulk_image_items[0].description as { split: unknown }).split).toEqual(split);
  });
});

describe("crediting a split-off pin", () => {
  const seller = (over: Record<string, unknown> = {}) => ({ display_name: "DisneyPinLocators23", attribution_text: null, allow_public_display: true, status: "active", ...over });
  const tables = (s: Record<string, unknown>) => ({
    bulk_image_items: [
      { id: "P", description: { splitInto: ["C"] } },
      { id: "C", description: { split: { sourceItemId: "P", parentItemId: "P", index: 1, of: 2 } } },
    ],
    seller_photos: [{ id: "sp", bulk_item_id: "P", seller: s }],
  });

  it("carries the seller's credit of the photo it was cut from", async () => {
    const { db } = createFakeDb(tables(seller()));
    expect(await sourceItemIdFor(db, "C")).toBe("P");
    expect(await photoCreditForBulkItem(db, "C")).toBe("DisneyPinLocators23");
  });

  it("gets no credit, and no PinHunt credit either, when the seller is suspended or hides their name", async () => {
    for (const s of [seller({ status: "suspended" }), seller({ allow_public_display: false })]) {
      const { db } = createFakeDb(tables(s));
      expect(await photoCreditForBulkItem(db, "C")).toBeNull();
    }
  });
});
