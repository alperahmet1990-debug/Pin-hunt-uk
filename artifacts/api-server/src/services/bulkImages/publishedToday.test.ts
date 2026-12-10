import { describe, expect, it } from "vitest";
import { imageSource, listPublishedToday, personName, ukDayStart } from "./publishedToday";

describe("ukDayStart", () => {
  it("starts the day at UK midnight in winter (GMT) and summer (BST)", () => {
    expect(ukDayStart(new Date("2026-12-09T15:00:00Z"))).toEqual({ date: "2026-12-09", since: "2026-12-09T00:00:00.000Z" });
    expect(ukDayStart(new Date("2026-07-01T12:00:00Z"))).toEqual({ date: "2026-07-01", since: "2026-06-30T23:00:00.000Z" });
    // 23:30 UTC in summer is already tomorrow in the UK.
    expect(ukDayStart(new Date("2026-07-01T23:30:00Z")).date).toBe("2026-07-02");
  });

  it("uses the offset at midnight on the clock-change days", () => {
    // 29 Mar 2026: clocks go forward at 01:00 GMT, so midnight was still GMT.
    expect(ukDayStart(new Date("2026-03-29T12:00:00Z")).since).toBe("2026-03-29T00:00:00.000Z");
    // 25 Oct 2026: clocks go back at 01:00 GMT, so midnight was BST.
    expect(ukDayStart(new Date("2026-10-25T12:00:00Z")).since).toBe("2026-10-24T23:00:00.000Z");
  });
});

describe("helpers", () => {
  it("names the route a pin_images row came through", () => {
    expect(imageSource({ source: "pinhunt_board_scan", uploaded_by: "a", reviewed_by: "a" })).toBe("board_scan");
    expect(imageSource({ source: null, uploaded_by: "a", reviewed_by: "a" })).toBe("admin");
    expect(imageSource({ source: null, uploaded_by: "u", reviewed_by: "a" })).toBe("contributor");
    expect(imageSource({ source: null, uploaded_by: null, reviewed_by: "a" })).toBe("contributor");
    expect(imageSource({ source: "authorised_seller", uploaded_by: "a", reviewed_by: "a" })).toBe("other");
  });

  it("never shows an email address as a name", () => {
    expect(personName({ username: "alper", display_name: "x@y.com" })).toBe("alper");
    expect(personName({ username: null, display_name: "Alper" })).toBe("Alper");
    expect(personName({ username: null, display_name: "x@y.com" })).toBeNull();
    expect(personName(undefined)).toBeNull();
  });
});

/** A fake Supabase client: rows per table, and every filter recorded. */
function fakeDb(tables: Record<string, Array<Record<string, unknown>>>, counts: Record<string, number> = {}) {
  const calls: Array<{ table: string; ops: Array<[string, ...unknown[]]> }> = [];
  const db = {
    from(table: string) {
      const call = { table, ops: [] as Array<[string, ...unknown[]]> };
      calls.push(call);
      const q: Record<string, unknown> = {};
      for (const op of ["select", "eq", "gte", "order", "range", "in", "or"]) {
        q[op] = (...args: unknown[]) => { call.ops.push([op, ...args]); return q; };
      }
      q.then = (resolve: (v: unknown) => void) => {
        let rows = tables[table] ?? [];
        for (const [op, col, val] of call.ops) {
          if (op === "in") rows = rows.filter((r) => (val as unknown[]).includes(r[col as string]));
          // Only the "source is null or isn't X" form is used.
          const m = op === "or" ? /^source\.is\.null,source\.neq\.(.+)$/.exec(col as string) : null;
          if (m) rows = rows.filter((r) => r.source == null || r.source !== m[1]);
        }
        const range = call.ops.find((o) => o[0] === "range") as [string, number, number] | undefined;
        const count = counts[table] ?? rows.length;
        if (range) rows = rows.slice(range[1], range[2] + 1);
        resolve({ data: rows, error: null, count });
      };
      return q;
    },
    storage: { from: (bucket: string) => ({ getPublicUrl: (path: string) => ({ data: { publicUrl: `https://cdn/${bucket}/${path}` } }) }) },
  };
  return { db: db as never, calls };
}

describe("listPublishedToday", () => {
  const NOW = new Date("2026-12-09T15:00:00Z");
  const tables = {
    bulk_image_items: [
      { id: "b1", batch_id: "B7", matched_pinhunt_id: "PHUK-1", published_image_url: "https://cdn/pin-catalogue/p1/bulk.jpg", published_by: "admin-1", published_at: "2026-12-09T10:00:00Z" },
    ],
    pin_images: [
      { id: "i1", pin_id: "u2", image_url: "board/crop.jpg", source: "pinhunt_board_scan", uploaded_by: "admin-1", reviewed_by: "admin-1", reviewed_at: "2026-12-09T12:00:00Z" },
      { id: "i2", pin_id: "u3", image_url: "user-9/x.jpg", source: null, uploaded_by: "user-9", reviewed_by: "admin-1", reviewed_at: "2026-12-09T09:00:00Z" },
      { id: "i3", pin_id: "u1", image_url: "https://cdn/pin-catalogue/p1/bulk.jpg", source: "pinhunt_bulk_upload", uploaded_by: "admin-1", reviewed_by: "admin-1", reviewed_at: "2026-12-09T10:00:00Z" },
      { id: "i4", pin_id: "u4", image_url: "admin-1/y.jpg", source: null, uploaded_by: "admin-1", reviewed_by: "admin-1", reviewed_at: "2026-12-09T08:00:00Z" },
    ],
    pins: [
      { id: "u1", pinhunt_id: "PHUK-1", title: "Stitch Surfing" },
      { id: "u2", pinhunt_id: "PHUK-2", title: "Witch Minnie" },
      { id: "u3", pinhunt_id: "PHUK-3", title: "Figment" },
      { id: "u4", pinhunt_id: "PHUK-4", title: "Dumbo" },
    ],
    profiles: [{ id: "admin-1", username: "alper", display_name: null }],
  };

  it("lists every route's photos newest first, counting matcher photos once", async () => {
    const { db, calls } = fakeDb(tables);
    const r = await listPublishedToday(db, NOW);
    expect(r.date).toBe("2026-12-09");
    expect(r.counts).toEqual({ matcher: 1, board_scan: 1, admin: 1, contributor: 1, other: 0 });
    expect(r.total).toBe(4);
    expect(r.truncated).toBe(false);
    expect(r.photos.map((p) => [p.source, p.pinhuntId, p.pinTitle])).toEqual([
      ["board_scan", "PHUK-2", "Witch Minnie"],
      ["matcher", "PHUK-1", "Stitch Surfing"],
      ["contributor", "PHUK-3", "Figment"],
      ["admin", "PHUK-4", "Dumbo"],
    ]);
    expect(r.photos[0]).toMatchObject({ thumbUrl: "https://cdn/pin-catalogue/u2/contributed-i1.jpg", publishedBy: "alper", batchId: null });
    expect(r.photos[1]).toMatchObject({ thumbUrl: "https://cdn/pin-catalogue/p1/bulk.jpg", batchId: "B7", publishedBy: "alper" });

    // Today since UK midnight, published / approved rows only.
    const bulk = calls.find((c) => c.table === "bulk_image_items")!.ops;
    expect(bulk).toContainEqual(["eq", "status", "published"]);
    expect(bulk).toContainEqual(["gte", "published_at", "2026-12-09T00:00:00.000Z"]);
    const images = calls.find((c) => c.table === "pin_images")!.ops;
    expect(images).toContainEqual(["eq", "status", "approved"]);
    expect(images).toContainEqual(["gte", "reviewed_at", "2026-12-09T00:00:00.000Z"]);
    // Matcher rows are dropped in the query, before the 500 limit applies.
    const orAt = images.findIndex((o) => o[0] === "or");
    expect(images[orAt]).toEqual(["or", "source.is.null,source.neq.pinhunt_bulk_upload"]);
    expect(orAt).toBeLessThan(images.findIndex((o) => o[0] === "range"));
  });

  it("says when a busy day is cut short, still counting matcher photos in full", async () => {
    const { db } = fakeDb(tables, { bulk_image_items: 700 });
    const r = await listPublishedToday(db, NOW);
    expect(r.truncated).toBe(true);
    expect(r.counts.matcher).toBe(700);
    expect(r.total).toBe(703);
  });

  it("still lists and counts every other route when matcher rows alone exceed the limit", async () => {
    const at = "2026-12-09T11:00:00Z";
    const provenance = Array.from({ length: 1200 }, (_, i) => ({ id: `m${i}`, pin_id: "u1", image_url: "x", source: "pinhunt_bulk_upload", uploaded_by: "admin-1", reviewed_by: "admin-1", reviewed_at: at }));
    const boards = Array.from({ length: 1600 }, (_, i) => ({ id: `s${i}`, pin_id: "u2", image_url: "c.jpg", source: "pinhunt_board_scan", uploaded_by: "admin-1", reviewed_by: "admin-1", reviewed_at: at }));
    const { db, calls } = fakeDb({
      ...tables,
      pin_images: [
        { id: "a1", pin_id: "u4", image_url: "a.jpg", source: null, uploaded_by: "admin-1", reviewed_by: "admin-1", reviewed_at: "2026-12-09T14:00:00Z" },
        { id: "c1", pin_id: "u3", image_url: "c.jpg", source: null, uploaded_by: "user-9", reviewed_by: "admin-1", reviewed_at: "2026-12-09T13:00:00Z" },
        ...provenance, ...boards,
      ],
    });
    const r = await listPublishedToday(db, NOW);
    // Matcher provenance rows never take up the 500-row window.
    expect(r.photos.some((p) => p.key.startsWith("image:m"))).toBe(false);
    expect(r.photos.map((p) => p.key)).toEqual(expect.arrayContaining(["image:a1", "image:c1", "bulk:b1"]));
    expect(r.photos.filter((p) => p.key.startsWith("image:"))).toHaveLength(500);
    // Counts cover the whole day, read in pages beyond the list.
    expect(r.counts).toEqual({ matcher: 1, board_scan: 1600, admin: 1, contributor: 1, other: 0 });
    expect(r.total).toBe(1603);
    expect(r.truncated).toBe(true);
    expect(calls.filter((c) => c.table === "pin_images")).toHaveLength(3); // list + two count pages
  });

  it("is empty on a quiet day", async () => {
    const { db } = fakeDb({});
    const r = await listPublishedToday(db, NOW);
    expect(r.total).toBe(0);
    expect(r.photos).toEqual([]);
  });
});
