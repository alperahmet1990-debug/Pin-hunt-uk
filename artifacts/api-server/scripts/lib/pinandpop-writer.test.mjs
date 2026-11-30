import { describe, expect, it } from "vitest";
import { PINANDPOP_SOURCE, REFRESH_ARCHIVED_KEY, fullRefresh, normalisePinAndPop, pinhuntIdFor, writePinAndPopBatch } from "./pinandpop.mjs";

/**
 * In-memory stand-in for the service-role client: just the PostgREST calls
 * the writer makes, plus a log of every write so tests can assert that an
 * unchanged catalogue writes nothing.
 */
function fakeDb(seed = {}) {
  const tables = { pins: [], pin_sets: [], pin_set_memberships: [], pin_external_ids: [], pin_images: [], catalogue_sources: [], ...seed };
  const writes = [];
  let n = 0;
  const newId = (t) => `${t}-${++n}`;
  const conflictKeys = {
    pins: ["pinhunt_id"], pin_sets: ["normalised_series"], pin_set_memberships: ["pin_id", "set_id"], pin_external_ids: ["source", "external_id"], catalogue_sources: ["id"],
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
    insert(rows) { Object.assign(this, { op: "insert", rows: [rows].flat(), wantRows: false }); return this; }
    upsert(rows, { onConflict, ignoreDuplicates = false } = {}) { Object.assign(this, { op: "upsert", rows: [rows].flat(), ignoreDuplicates, wantRows: false }); return this; }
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
    then(resolve, reject) {
      // PostgREST (no ?columns=) rejects a bulk write whose rows don't all have the same keys.
      if ((this.op === "insert" || this.op === "upsert") && new Set(this.rows.map((r) => Object.keys(r).sort().join())).size > 1) {
        resolve({ data: null, error: { code: "PGRST102", message: "All object keys must match" } });
        return;
      }
      try { resolve({ data: this.run(), error: null }); } catch (e) { reject(e); }
    }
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

  it("updates a changed cover in place (same id) and resets it to approved", async () => {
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

  it("restores a pin the refresh archived, with its earlier visibility, and clears the marker", async () => {
    const db = await seeded([item(1)]);
    const pin = db.tables.pins[0];
    Object.assign(pin, {
      catalogue_status: "archived", is_searchable: false, archived_at: "2026-11-29T03:30:00Z",
      raw_import_data: { ...pin.raw_import_data, [REFRESH_ARCHIVED_KEY]: { at: "2026-11-29T03:30:00Z", catalogue_status: "trusted", is_searchable: false } },
    });
    const s = await writePinAndPopBatch(db, [item(1)]);
    expect(s).toMatchObject({ restored: 1, archivedStillListed: 0, pins: 1 });
    expect(pin).toMatchObject({ catalogue_status: "trusted", is_searchable: false, archived_at: null });
    expect(pin.raw_import_data[REFRESH_ARCHIVED_KEY]).toBeUndefined();
  });

  it("restores a pin carrying the marker supabase/data/2026-11-30_mark_refresh_archived_pins.sql writes", async () => {
    const db = await seeded([item(1)]);
    const pin = db.tables.pins[0];
    // Exactly what the SQL writes, under the literal key it uses: a UTC time
    // with microseconds, active/searchable.
    expect(REFRESH_ARCHIVED_KEY).toBe("refresh_archived");
    Object.assign(pin, {
      catalogue_status: "archived", is_searchable: false, archived_at: "2026-11-29T04:45:23.76+00:00",
      raw_import_data: { ...pin.raw_import_data, refresh_archived: { at: "2026-11-29T04:45:23.760000Z", catalogue_status: "active", is_searchable: true } },
    });
    const s = await writePinAndPopBatch(db, [item(1)]);
    expect(s).toMatchObject({ restored: 1, archivedStillListed: 0, pins: 1 });
    expect(pin).toMatchObject({ catalogue_status: "active", is_searchable: true, archived_at: null });
    expect(pin.raw_import_data.refresh_archived).toBeUndefined();
  });

  it("leaves a pin an admin archived archived", async () => {
    const db = await seeded([item(1)]);
    Object.assign(db.tables.pins[0], { catalogue_status: "archived", is_searchable: false, archived_at: "2026-11-20T00:00:00Z" });
    const s = await writePinAndPopBatch(db, [item(1)]);
    expect(s).toMatchObject({ restored: 0, archivedStillListed: 1, pins: 0 });
    expect(db.tables.pins[0]).toMatchObject({ catalogue_status: "archived", archived_at: "2026-11-20T00:00:00Z" });
    expect(db.writes).toEqual([]);
  });

  it("restores one pin and rewrites an edited admin-archived pin in the same batch, keeping the archive", async () => {
    const db = await seeded([item(1), item(2)]);
    const [restore, admin] = db.tables.pins;
    Object.assign(restore, {
      catalogue_status: "archived", is_searchable: false, archived_at: "2026-11-29T03:30:00Z",
      raw_import_data: { ...restore.raw_import_data, [REFRESH_ARCHIVED_KEY]: { at: "2026-11-29T03:30:00Z", catalogue_status: "active", is_searchable: true } },
    });
    Object.assign(admin, { catalogue_status: "archived", is_searchable: false, archived_at: "2026-11-20T00:00:00Z" });
    const s = await writePinAndPopBatch(db, [item(1), item(2, { name: "Pin 2 (renamed)" })]);
    expect(s).toMatchObject({ restored: 1, archivedStillListed: 1, pins: 2 });
    expect(restore).toMatchObject({ catalogue_status: "active", is_searchable: true, archived_at: null });
    expect(admin).toMatchObject({ title: "Pin 2 (renamed)", catalogue_status: "archived", is_searchable: false, archived_at: "2026-11-20T00:00:00Z" });
  });

  it("clears a stale marker on a pin an admin already restored, without touching its status", async () => {
    const db = await seeded([item(1)]);
    const pin = db.tables.pins[0];
    Object.assign(pin, { is_searchable: false, raw_import_data: { ...pin.raw_import_data, [REFRESH_ARCHIVED_KEY]: { at: "x", catalogue_status: "active", is_searchable: true } } });
    const s = await writePinAndPopBatch(db, [item(1)]);
    expect(s.restored).toBe(0);
    expect(pin.raw_import_data[REFRESH_ARCHIVED_KEY]).toBeUndefined();
    expect(pin).toMatchObject({ is_searchable: false, archived_at: null });
    // and a later admin archive is then kept
    Object.assign(pin, { catalogue_status: "archived", archived_at: "2026-12-01T00:00:00Z" });
    expect((await writePinAndPopBatch(db, [item(1)])).archivedStillListed).toBe(1);
  });

  it("full refresh archives unlisted pins with the marker, and restores them when they're listed again", async () => {
    const recs = Array.from({ length: 10 }, (_, i) => item(i + 1));
    const db = await seeded(recs);
    const raw = (id) => ({ id, name: `Pin ${id}`, series: "Lava Lamp Series", origin: "Disney Store", edition: "LE 300", release_year: "2026",
      cover_image: `https://cdn.example/${id}.jpg`, url: `https://pinandpop.com/pins/${id}`, series_url: "https://pinandpop.com/series/lava-lamp",
      added_at: "2026-11-10T05:51:27.000000Z" });
    const client = (ids) => ({ requestCount: 1, async *pages() { yield { items: ids.map(raw), hasMore: false }; } });
    const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

    const first = await fullRefresh({ supabase: db, client: client(ten.slice(0, 9)), apply: true });
    expect(first).toMatchObject({ noLongerReturned: 1, archived: 1, written: 0, unchanged: 9 });
    const gone = db.tables.pins.find((p) => p.pinhunt_id === pinhuntIdFor(10));
    expect(gone).toMatchObject({ catalogue_status: "archived", is_searchable: false });
    expect(gone.raw_import_data[REFRESH_ARCHIVED_KEY]).toMatchObject({ catalogue_status: "active", is_searchable: true });

    const second = await fullRefresh({ supabase: db, client: client(ten), apply: true });
    expect(second).toMatchObject({ restored: 1, noLongerReturned: 0 });
    expect(gone).toMatchObject({ catalogue_status: "active", is_searchable: true, archived_at: null });
    expect(gone.raw_import_data[REFRESH_ARCHIVED_KEY]).toBeUndefined();
  });

  it("full refresh leaves a pin an admin archived without archived_at archived when it's relisted", async () => {
    const recs = Array.from({ length: 10 }, (_, i) => item(i + 1));
    const db = await seeded(recs);
    const raw = (id) => ({ id, name: `Pin ${id}`, series: "Lava Lamp Series", origin: "Disney Store", edition: "LE 300", release_year: "2026",
      cover_image: `https://cdn.example/${id}.jpg`, url: `https://pinandpop.com/pins/${id}`, series_url: "https://pinandpop.com/series/lava-lamp",
      added_at: "2026-11-10T05:51:27.000000Z" });
    const client = (ids) => ({ requestCount: 1, async *pages() { yield { items: ids.map(raw), hasMore: false }; } });
    const ten = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const pin = db.tables.pins.find((p) => p.pinhunt_id === pinhuntIdFor(10));
    Object.assign(pin, { catalogue_status: "archived", is_searchable: false, archived_at: null });

    const first = await fullRefresh({ supabase: db, client: client(ten.slice(0, 9)), apply: true });
    expect(first).toMatchObject({ noLongerReturned: 0, archived: 0 });
    expect(pin.raw_import_data[REFRESH_ARCHIVED_KEY]).toBeUndefined();

    const second = await fullRefresh({ supabase: db, client: client(ten), apply: true });
    expect(second).toMatchObject({ restored: 0 });
    expect(pin).toMatchObject({ catalogue_status: "archived", is_searchable: false });
  });

  it("keys stored pins by PinHunt ID", () => {
    expect(pinhuntIdFor(1)).toBe("PHUK-10000001");
  });
});
