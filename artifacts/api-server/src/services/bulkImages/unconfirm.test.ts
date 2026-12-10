import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { createFakeDb } from "./fakeDb.test-helper";
import { planUnconfirm, reopenedStatus, unconfirmItems } from "./unconfirm";
import { BUCKET, cleanItem } from "./pipeline";

const cand = [{ pinhuntId: "PHUK-1" }, { pinhuntId: "PHUK-2" }];
const confirmedFields = {
  matched_pinhunt_id: "PHUK-1", match_method: "suggested_top", confirmed_by: "admin-1", confirmed_at: "2026-12-10T12:00:00Z",
};

describe("planUnconfirm", () => {
  it("undoes confirmed, cleaning and cleaned photos; leaves open ones; refuses published and missing ones", () => {
    const rows = [
      { id: "a", status: "confirmed", candidates: cand },
      { id: "b", status: "cleaning", candidates: cand },
      { id: "c", status: "cleaned", candidates: [] },
      { id: "d", status: "suggested", candidates: cand },
      { id: "e", status: "published", candidates: cand },
    ];
    const plan = planUnconfirm(["a", "b", "c", "d", "e", "zz", "a"], rows);
    expect(plan.revert.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(plan.unchanged).toEqual(["d"]);
    expect(plan.refused).toEqual([{ id: "e", status: "published" }, { id: "zz", status: null }]);
  });

  it("goes back to suggested with suggestions, unmatched without", () => {
    expect(reopenedStatus({ candidates: cand })).toBe("suggested");
    expect(reopenedStatus({ candidates: [] })).toBe("unmatched");
    expect(reopenedStatus({ candidates: null })).toBe("unmatched");
  });
});

describe("unconfirmItems", () => {
  it("puts the photos back to be checked and forgets the pin they were confirmed as", async () => {
    const fake = createFakeDb({ bulk_image_items: [
      { id: "a", batch_id: "B", status: "confirmed", candidates: cand, ...confirmedFields },
      { id: "b", batch_id: "B", status: "cleaned", candidates: [], cleaned_path: "B/b/cleaned-1.jpg", ...confirmedFields },
      { id: "c", batch_id: "B", status: "published", candidates: cand, ...confirmedFields },
      { id: "x", batch_id: "OTHER", status: "confirmed", candidates: cand, ...confirmedFields },
    ] });
    const out = await unconfirmItems(fake.db as never, ["a", "b", "c", "x"], "B");
    expect(out.undone).toEqual([{ id: "a", status: "suggested" }, { id: "b", status: "unmatched" }]);
    expect(out.refused).toEqual([{ id: "c", status: "published" }, { id: "x", status: null }]);
    const [a, b, c, x] = fake.tables.bulk_image_items;
    expect(a).toMatchObject({ status: "suggested", matched_pinhunt_id: null, match_method: null, confirmed_by: null, confirmed_at: null });
    // The cleaned file stays: confirming again needs no new Pixian call.
    expect(b).toMatchObject({ status: "unmatched", matched_pinhunt_id: null, cleaned_path: "B/b/cleaned-1.jpg" });
    expect(c).toMatchObject({ status: "published", matched_pinhunt_id: "PHUK-1" });
    expect(x).toMatchObject({ status: "confirmed" }); // another batch's photo is never touched
  });

  it("reports photos that were never confirmed as unchanged", async () => {
    const fake = createFakeDb({ bulk_image_items: [{ id: "a", batch_id: "B", status: "suggested", candidates: cand }] });
    expect(await unconfirmItems(fake.db as never, ["a"], "B")).toEqual({ undone: [], unchanged: ["a"], refused: [] });
  });
});

describe("a clean that finishes after the undo", () => {
  it("keeps the paid-for file and the call count, but leaves the photo to be checked", async () => {
    const fake = createFakeDb({ bulk_image_items: [
      { id: "a", batch_id: "B", status: "confirmed", original_path: "B/a/original.jpg", cleaned_path: null, pixian_calls: 0, candidates: cand, ...confirmedFields },
    ] });
    const bytes = await sharp({ create: { width: 900, height: 900, channels: 3, background: "#c33" } }).jpeg().toBuffer();
    await fake.db.storage.from(BUCKET).upload("B/a/original.jpg", bytes);
    const row = fake.tables.bulk_image_items[0];
    // Undo lands while Pixian is running.
    const clean = vi.fn(async (b: Buffer) => {
      expect(row.status).toBe("cleaning");
      await unconfirmItems(fake.db as never, ["a"], "B");
      return b;
    });
    expect(await cleanItem({ ...(row as Record<string, unknown>) } as never, { db: fake.db, match: vi.fn(), clean })).toBe("skipped");
    expect(row).toMatchObject({ status: "suggested", matched_pinhunt_id: null, cleaned_path: "B/a/cleaned-1.jpg", pixian_calls: 1 });

    // Confirmed again: no second Pixian call.
    row.status = "confirmed";
    expect(await cleanItem({ ...(row as Record<string, unknown>) } as never, { db: fake.db, match: vi.fn(), clean })).toBe("cleaned");
    expect(clean).toHaveBeenCalledTimes(1);
  });
});
