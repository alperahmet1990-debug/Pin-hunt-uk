import { describe, expect, it } from "vitest";
import { PINANDPOP_SOURCE, normalisePinAndPop, pinhuntIdFor, writePinAndPopBatch } from "./pinandpop.mjs";

/**
 * In-memory stand-in for the service-role client: just the PostgREST calls
 * the writer makes, plus a log of every write so tests can assert that an
 * unchanged catalogue writes nothing.
 */
function fakeDb(seed = {}) {
  const tables = { pins: [], pin_sets: [], pin_set_memberships: [], pin_external_ids: [], pin_images: [], ...seed };
  const writes = [];
  let n = 0;
  const newId = (t) => `${t}-${++n}`;
  const conflictKeys = {
    pins: ["pinhunt_id"], pin_sets: ["normalised_series"], pin_set_memberships: ["pin_id", "set_id"], pin_external_ids: ["source", "external_id"],
  };
  class Q {
    constructor(table) { Object.assign(this, { table, filters: [], op: "select", wantRows: true }); }
    select() { if (this.op !== "select") this.wantRows = true; return this; }
    in(c, vs) { this.filters.push((r) => vs.includes(r[c])); return this; }
    eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
    is(c, v) { this.filters.push((r) => (r[c] ?? null) === v); return this; }
    order() { return this; }
    range() { return this; }
    limit() { return this; }
    insert(rows) { Object.assign(this, { op: "insert", rows, wantRows: false }); return this; }
    upsert(rows, { onConflict, ignoreDuplicates = false } = {}) { Object.assign(this, { op: "upsert", rows, ignoreDuplicates, wantRows: false }); return this; }
    update(values) { Object.assign(this, { op: "update", values }); return this; }
    delete() { this.op = "delete"; return this; }
    match(r) { return this.filters.every((f) => f(r)); }
    run() {
      const rows = tables[this.table];
      if (this.op === "select") return rows.filter((r) => this.match(r)).map((r) => ({ ...r }));
      writes.push({ table: this.table, op: this.op, count: this.rows?.length ?? rows.filter((r) => this.match(r)).length });
      if (this.op === "update") { for (const r of rows) if (this.match(r)) Object.assign(r, this.values); return null; }
      if (this.op === "delete") { tables[this.table] = rows.filter((r) => !this.match(r)); return null; }
      const out = [];
      for (const incoming of this.rows) {
        const keys = conflictKeys[this.table];
        const hit = this.op === "upsert" && rows.find((r) => keys.every((k) => r[k] === incoming[k]));
        if (hit) { if (!this.ignoreDuplicates) Object.assign(hit, incoming); out.push(hit); continue; }
        const row = { id: newId(this.table), ...incoming };
        rows.push(row);
        out.push(row);
      }
      return this.wantRows ? out.map((r) => ({ ...r })) : null;
    }
    then(resolve, reject) { try { resolve({ data: this.run(), error: null }); } catch (e) { reject(e); } }
  }
  return { from: (t) => new Q(t), tables, writes };
}

const item = (id, over = {}) => normalisePinAndPop({
  id, name: `Pin ${id}`, series: "Lava Lamp Series", origin: "Disney Store", edition: "LE 300", release_year: "2026",
  cover_image: `https://cdn.example/${id}.jpg`, url: `https://pinandpop.com/pins/${id}`,
  series_url: "https://pinandpop.com/series/lava-lamp", added_at: "2026-11-10T05:51:27.000000Z", ...over,
});

async function seeded(records) {
  const db = fakeDb();
  await writePinAndPopBatch(db, records);
  db.writes.length = 0;
  return db;
}

describe("writePinAndPopBatch writes only what changed", () => {
  it("inserts new pins with their set, membership, external id and reference image", async () => {
    const db = fakeDb();
    const s = await writePinAndPopBatch(db, [item(1), item(2)]);
    expect(s).toMatchObject({ pins: 2, unchanged: 0, memberships: 2, externalIds: 2, images: 2 });
    expect(db.tables.pins).toHaveLength(2);
    expect(db.tables.pin_sets).toHaveLength(1);
    expect(db.tables.pin_images.every((i) => i.source === PINANDPOP_SOURCE)).toBe(true);
  });

  it("writes nothing when Pin & Pop hasn't changed anything", async () => {
    const db = await seeded([item(1), item(2)]);
    const s = await writePinAndPopBatch(db, [item(1), item(2)]);
    expect(s).toMatchObject({ pins: 0, unchanged: 2, setsUpdated: 0, images: 0, imagesUpdated: 0 });
    expect(db.writes).toEqual([]);
  });

  it("compares stored jsonb regardless of key order", async () => {
    const db = await seeded([item(1)]);
    const pin = db.tables.pins[0];
    pin.raw_import_data = Object.fromEntries(Object.entries(pin.raw_import_data).reverse());
    expect((await writePinAndPopBatch(db, [item(1)])).unchanged).toBe(1);
    expect(db.writes).toEqual([]);
  });

  it("rewrites an edited pin but keeps its photo, visibility and archive state", async () => {
    const db = await seeded([item(1)]);
    Object.assign(db.tables.pins[0], {
      image_url: "https://storage.example/contributed.jpg", needs_front_image: false,
      is_searchable: false, catalogue_status: "archived", archived_at: "2026-11-20T00:00:00Z",
    });
    const s = await writePinAndPopBatch(db, [item(1, { name: "Pin 1 (corrected)" })]);
    expect(s).toMatchObject({ pins: 1, unchanged: 0, archivedStillListed: 1 });
    expect(db.tables.pins[0]).toMatchObject({
      title: "Pin 1 (corrected)", image_url: "https://storage.example/contributed.jpg", needs_front_image: false,
      is_searchable: false, catalogue_status: "archived", archived_at: "2026-11-20T00:00:00Z",
    });
  });

  it("updates a changed cover in place (same id) and sends it back for review", async () => {
    const db = await seeded([item(1)]);
    const before = db.tables.pin_images[0];
    Object.assign(before, { status: "rejected" });
    const s = await writePinAndPopBatch(db, [item(1, { cover_image: "https://cdn.example/1-v2.jpg" })]);
    expect(s).toMatchObject({ imagesUpdated: 1, images: 0, unchanged: 1 });
    expect(db.tables.pin_images).toHaveLength(1);
    expect(db.tables.pin_images[0]).toMatchObject({ id: before.id, image_url: "https://cdn.example/1-v2.jpg", status: "approved" });
    expect(db.writes.filter((w) => w.op === "delete")).toEqual([]);
  });

  it("never touches photos from other sources", async () => {
    const db = await seeded([item(1)]);
    db.tables.pin_images.push({ id: "own-1", pin_id: db.tables.pins[0].id, source: "contributed", image_url: "https://storage.example/a.jpg" });
    await writePinAndPopBatch(db, [item(1, { cover_image: "" })]);
    expect(db.tables.pin_images.map((i) => i.id)).toEqual(["own-1"]);
  });

  it("puts back a reference image an interrupted run left missing", async () => {
    const db = await seeded([item(1)]);
    db.tables.pin_images.length = 0;
    const s = await writePinAndPopBatch(db, [item(1)]);
    expect(s).toMatchObject({ images: 1, pins: 0 });
    expect(db.tables.pin_images[0].image_url).toBe("https://cdn.example/1.jpg");
  });

  it("puts back memberships and external ids an interrupted run left missing", async () => {
    const db = await seeded([item(1), item(2)]);
    db.tables.pin_set_memberships.length = 0;
    db.tables.pin_external_ids.splice(0, 1);
    const s = await writePinAndPopBatch(db, [item(1), item(2)]);
    expect(s).toMatchObject({ pins: 0, unchanged: 2, memberships: 2, externalIds: 1 });
    expect(db.tables.pin_set_memberships).toHaveLength(2);
    expect(db.tables.pin_external_ids.map((e) => e.external_id).sort()).toEqual(["1", "2"]);
  });

  it("moves a pin out of its old Pin & Pop set only, leaving other sets alone", async () => {
    const db = await seeded([item(1)]);
    const pinId = db.tables.pins[0].id;
    db.tables.pin_set_memberships.push({ pin_id: pinId, set_id: "curated-set" });
    await writePinAndPopBatch(db, [item(1, { series: "Other", series_url: "https://pinandpop.com/series/other" })]);
    const newSet = db.tables.pin_sets.find((s) => s.normalised_series.endsWith("other"));
    expect(db.tables.pin_set_memberships.map((m) => m.set_id).sort()).toEqual(["curated-set", newSet.id].sort());
  });

  it("updates a set only when its details change, and its year only moves earlier", async () => {
    const db = await seeded([item(1)]);
    expect((await writePinAndPopBatch(db, [item(2, { release_year: "2027" })])).setsUpdated).toBe(0);
    db.writes.length = 0;
    const s = await writePinAndPopBatch(db, [item(3, { release_year: "2020" })]);
    expect(s.setsUpdated).toBe(1);
    expect(db.tables.pin_sets[0].release_year).toBe(2020);
  });

  it("keys stored pins by PinHunt ID", () => {
    expect(pinhuntIdFor(1)).toBe("PHUK-10000001");
  });
});
