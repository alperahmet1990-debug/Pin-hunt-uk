// Promote staging-confirmed seller matches to production (#823). Every
// database, bucket and file here is a fake: nothing leaves the process.
import { describe, expect, it } from "vitest";
import {
  readManifest, runCheck, runExport, runImport, sellerProblem, sha256,
} from "./promote-seller-matches.mjs";
import { main, parseArgs } from "../promote-seller-matches.mjs";

const ORIGINAL = (n) => Buffer.from(`original-${n}`);
const CLEANED = Buffer.from("cleaned-with-test-watermark");

function stagingRow(n, over = {}) {
  return {
    image_key: `KEY${n}`, position: 0, source_url: `https://i.ebayimg.com/images/g/KEY${n}/s-l1600.jpg`,
    bulk_item: {
      id: `11111111-1111-4111-8111-00000000000${n}`, batch_id: "B1", status: "confirmed", matched_pinhunt_id: `PHUK-1010000${n}`,
      match_method: "suggested_top", confirmed_by: "44444444-4444-4444-8444-444444444444", confirmed_at: "2026-11-30T19:00:00Z", original_path: `B1/${n}/original.jpg`, cleaned_path: `B1/${n}/cleaned-1.jpg`,
      original_sha256: `sha-${n}`, original_filename: `listing ${n}`, width: 1600, height: 1600, ...(over.bulk_item ?? {}),
    },
    item: { source: "ebay_active", external_id: `v1|22700000000${n}|0`, title: `Pin ${n} LE 500`, edition_size: 500, ...(over.item ?? {}) },
    seller: { platform: "ebay", platform_username: "qualitypins4u", display_name: "QualityPins4U" },
  };
}

async function exportOf(rows) {
  const files = new Map();
  const downloaded = [];
  const { manifest, stats } = await runExport({
    db: { confirmedSellerPhotos: async () => rows },
    download: async (p) => { downloaded.push(p); return p.includes("cleaned") ? CLEANED : ORIGINAL(p.split("/")[1]); },
    writeFile: async (name, bytes) => files.set(name, bytes),
    now: () => "2026-11-30T20:00:00Z",
  });
  return { manifest, stats, files, downloaded };
}

const PROD_SELLER = {
  id: "S1", platform: "ebay", platform_username: "qualitypins4u", display_name: "QualityPins4U", status: "active", revoked_at: null,
  allow_public_display: true, allow_modification: true, ebay_api_storage_cleared: true, permission_basis: "written_permission", permission_evidence: "eBay message",
};

function prodDb({ pins = {}, sellers = [PROD_SELLER], promoted = [], photos = [], listings = [] } = {}) {
  const db = {
    batches: [], items: [], listings: [...listings], photos: [...photos], deleted: [], listingWrites: 0,
    pinsByPinhuntId: async (ids) => new Map(ids.filter((id) => id in pins).map((id) => [id, pins[id]])),
    sellersByUsername: async (_p, names) => new Map(sellers.filter((s) => names.map((n) => n.toLowerCase()).includes(s.platform_username.toLowerCase())).map((s) => [s.platform_username.toLowerCase(), s])),
    promotedHashes: async (shas) => new Set([...promoted, ...db.items.map((i) => i.original_sha256)].filter((s) => shas.includes(s))),
    createBatch: async (row) => { db.batches.push(row); },
    deleteBatch: async (id) => { db.batches = db.batches.filter((b) => b.id !== id); db.items = db.items.filter((i) => i.batch_id !== id); },
    insertItem: async (row) => { db.items.push(row); },
    deleteItem: async (id) => { db.deleted.push(id); db.items = db.items.filter((i) => i.id !== id); },
    sellerPhotosByKey: async (sellerId, keys) => new Map(db.photos.filter((p) => p.seller_id === sellerId && keys.includes(p.image_key)).map((p) => [p.image_key, p])),
    ensureListing: async (row) => {
      const found = db.listings.find((l) => l.seller_id === row.seller_id && l.source === row.source && l.external_id === row.external_id);
      if (found) return { id: found.id, created: false }; // never overwritten
      db.listingWrites++;
      const id = `L-${row.external_id}`;
      db.listings.push({ ...row, id });
      return { id, created: true };
    },
    deleteListing: async (id) => { db.listings = db.listings.filter((l) => l.id !== id); db.photos = db.photos.filter((x) => x.item_id !== id); },
    deletePhoto: async (id) => { db.photos = db.photos.filter((x) => !(x.id === id && !x.bulk_item_id)); },
    retirePhoto: async (id) => { const x = db.photos.find((y) => y.id === id && !y.bulk_item_id); if (x) x.status = "rejected"; },
    ensurePhoto: async (row) => {
      let found = db.photos.find((p) => p.seller_id === row.seller_id && p.image_key === row.image_key);
      let created = false;
      if (!found) { found = { ...row, id: `PH-${row.image_key}`, bulk_item_id: null }; db.photos.push(found); created = true; }
      return found.bulk_item_id || !["discovered", "stored", "queued"].includes(found.status) ? null : { id: found.id, created };
    },
    linkPhoto: async (id, link) => {
      const p = db.photos.find((x) => x.id === id && !x.bulk_item_id);
      if (!p) return false;
      Object.assign(p, link, { status: "queued" });
      return true;
    },
  };
  return db;
}

const fakeStorage = () => {
  const s = { uploaded: new Map(), removed: [] };
  s.upload = async (p, bytes) => { s.uploaded.set(p, bytes); };
  s.remove = async (p) => { s.removed.push(p); s.uploaded.delete(p); };
  return s;
};

let ids = 0;
const newId = () => `22222222-2222-4222-8222-${String(++ids).padStart(12, "0")}`;
const ADMIN = "33333333-3333-4333-8333-333333333333";

describe("export (staging)", () => {
  it("keeps confirmed matches with a pin, saves the ORIGINAL photo and never the cleaned file", async () => {
    const { manifest, stats, files, downloaded } = await exportOf([
      stagingRow(1),
      stagingRow(2, { bulk_item: { status: "cleaned" } }),
      stagingRow(3, { bulk_item: { status: "suggested" } }),
      stagingRow(4, { bulk_item: { matched_pinhunt_id: null } }),
    ]);
    expect(stats).toMatchObject({ found: 4, exported: 2, notConfirmed: 1, noPin: 1 });
    expect(downloaded).toEqual(["B1/1/original.jpg", "B1/2/original.jpg"]);
    expect(downloaded.some((p) => p.includes("cleaned"))).toBe(false);
    const r = manifest.rows[0];
    expect(r).toMatchObject({ pinhuntId: "PHUK-10100001", originalSha256: "sha-1", matchMethod: "suggested_top", stagingConfirmedBy: "44444444-4444-4444-8444-444444444444", seller: { username: "qualitypins4u" } });
    expect(r.listing).toMatchObject({ source: "ebay_active", externalId: "v1|227000000001|0", title: "Pin 1 LE 500", edition_size: 500 });
    expect(files.get(r.file)).toEqual(ORIGINAL(1));
    expect(r.bytesSha256).toBe(sha256(ORIGINAL(1)));
    expect(() => readManifest(JSON.stringify(manifest))).not.toThrow();
  });

  it("skips a confirmed match with no staging match method, and never substitutes one", async () => {
    const { manifest, stats } = await exportOf([stagingRow(1), stagingRow(2, { bulk_item: { match_method: null } }), stagingRow(3, { bulk_item: { match_method: "guess" } })]);
    expect(stats).toMatchObject({ exported: 1, noMatchMethod: 2 });
    expect(manifest.rows.map((r) => r.matchMethod)).toEqual(["suggested_top"]);
    const tampered = { ...manifest, rows: [{ ...manifest.rows[0], matchMethod: null }] };
    expect(() => readManifest(JSON.stringify(tampered))).toThrow(/no_match_method/);
  });

  it("rejects a manifest that isn't one export wrote", () => {
    expect(() => readManifest(JSON.stringify({ version: 2, rows: [] }))).toThrow(/manifest/);
    expect(() => readManifest(JSON.stringify({ version: 1, rows: [{ pinhuntId: "PHUK-10100001" }] }))).toThrow(/incomplete/);
  });
});

describe("check (production, read-only)", () => {
  it("reports pin missing, pin with a photo, seller not cleared, already promoted and duplicates", async () => {
    const { manifest, files } = await exportOf([stagingRow(1), stagingRow(2), stagingRow(3), stagingRow(4), stagingRow(5), stagingRow(6, { bulk_item: { matched_pinhunt_id: "PHUK-10100001" } })]);
    const db = prodDb({
      pins: {
        "PHUK-10100001": { id: "P1", image_url: null },
        "PHUK-10100002": { id: "P2", image_url: "https://cdn/pin2.jpg" },
        "PHUK-10100004": { id: "P4", image_url: null },
        "PHUK-10100005": { id: "P5", image_url: null },
      },
      promoted: ["sha-4"],
    });
    manifest.rows[4].bytesSha256 = "0".repeat(64); // photo 5's file no longer matches
    const { counts, plan } = await runCheck({ db, manifest, readFile: async (n) => files.get(n) });
    expect(counts).toMatchObject({ ready: 1, pin_has_photo: 1, pin_missing: 1, already_promoted: 1, file_problem: 1, duplicate_pin_in_manifest: 1 });
    expect(plan.find((p) => p.result === "ready").row.pinhuntId).toBe("PHUK-10100001");
  });

  it("reports a production seller photo that is already taken", async () => {
    const { manifest, files } = await exportOf([stagingRow(1), stagingRow(2)]);
    const db = prodDb({
      pins: { "PHUK-10100001": { id: "P1", image_url: null }, "PHUK-10100002": { id: "P2", image_url: null } },
      photos: [
        { id: "PH1", seller_id: "S1", image_key: "KEY1", status: "queued", bulk_item_id: "other-item" },
        { id: "PH2", seller_id: "S1", image_key: "KEY2", status: "rejected", bulk_item_id: null },
      ],
    });
    const { counts } = await runCheck({ db, manifest, readFile: async (n) => files.get(n) });
    expect(counts).toMatchObject({ ready: 0, seller_photo_exists: 2 });
  });

  it("refuses sellers that aren't registered, active or cleared in production", async () => {
    expect(sellerProblem(null, "ebay_active")).toBe("seller_not_registered");
    expect(sellerProblem({ ...PROD_SELLER, revoked_at: "2026-11-01" }, "ebay_active")).toBe("seller_not_active");
    expect(sellerProblem({ ...PROD_SELLER, allow_public_display: false }, "ebay_active")).toBe("seller_no_display_permission");
    expect(sellerProblem({ ...PROD_SELLER, ebay_api_storage_cleared: false }, "ebay_active")).toBe("seller_not_ebay_cleared");
    expect(sellerProblem({ ...PROD_SELLER, ebay_api_storage_cleared: false }, "seller_upload")).toBeNull();
    const { manifest, files } = await exportOf([stagingRow(1)]);
    const { counts } = await runCheck({ db: prodDb({ pins: { "PHUK-10100001": { id: "P1", image_url: null } }, sellers: [] }), manifest, readFile: async (n) => files.get(n) });
    expect(counts).toMatchObject({ ready: 0, seller_not_registered: 1 });
  });
});

describe("import (production)", () => {
  async function plan(db) {
    const { manifest, files } = await exportOf([stagingRow(1), stagingRow(2)]);
    return (await runCheck({ db, manifest, readFile: async (n) => files.get(n) })).plan;
  }
  const PINS = { "PHUK-10100001": { id: "P1", image_url: null }, "PHUK-10100002": { id: "P2", image_url: null } };

  it("carries each photo's pin box across, so publish crops to the pin; a bad or missing box is left out", async () => {
    const { manifest, files } = await exportOf([
      stagingRow(1, { bulk_item: { description: { box: [0.2, 0.3, 0.8, 0.9], pinCount: 1 } } }),
      stagingRow(2, { bulk_item: { description: { box: [0.9, 0.3, 0.2, 0.9] } } }),
    ]);
    expect(manifest.rows.map((r) => r.pinBox)).toEqual([[0.2, 0.3, 0.8, 0.9], null]);
    const db = prodDb({ pins: PINS });
    const { plan: p } = await runCheck({ db, manifest, readFile: async (n) => files.get(n) });
    await runImport({ db, storage: fakeStorage(), plan: p, confirmedBy: ADMIN, newId });
    expect(db.items[0].description).toEqual({ box: [0.2, 0.3, 0.8, 0.9] });
    expect("description" in db.items[1]).toBe(false);
  });

  it("creates one confirmed batch with the originals, the listing and the credit link; publishes nothing; re-running adds nothing", async () => {
    const db = prodDb({ pins: PINS });
    const storage = fakeStorage();
    const stats = await runImport({ db, storage, plan: await plan(db), confirmedBy: ADMIN, newId, now: () => "2026-12-01T10:00:00Z" });
    expect(stats).toMatchObject({ batches: 1, imported: 2, failed: 0 });
    expect(db.batches[0]).toMatchObject({ supplier_name: "QualityPins4U", permission_public_display: true, permission_basis: "written_permission" });
    expect(db.items.map((i) => i.status)).toEqual(["confirmed", "confirmed"]);
    expect(db.items[0]).toMatchObject({ matched_pinhunt_id: "PHUK-10100001", confirmed_by: ADMIN, original_sha256: "sha-1" });
    expect(db.items[0].review_notes).toMatch(/Promoted from staging bulk item .*by staging profile 44444444-4444-4444-8444-444444444444.* Not re-matched/);
    expect(db.items.some((i) => "cleaned_path" in i || "published_at" in i)).toBe(false);
    expect([...storage.uploaded.values()]).toEqual([ORIGINAL(1), ORIGINAL(2)]);
    expect(db.photos[0]).toMatchObject({ seller_id: "S1", image_key: "KEY1", bulk_item_id: db.items[0].id, status: "queued" });
    expect(db.listings[0]).toMatchObject({ seller_id: "S1", source: "ebay_active", external_id: "v1|227000000001|0" });

    const again = await plan(db);
    expect(again.every((p) => p.result === "already_promoted")).toBe(true);
    expect(await runImport({ db, storage, plan: again, confirmedBy: ADMIN, newId })).toMatchObject({ batches: 0, imported: 0 });
  });

  it("refuses a plan row with no match method", async () => {
    const db = prodDb({ pins: PINS });
    const p = (await plan(db)).map((x) => ({ ...x, row: { ...x.row, matchMethod: undefined } }));
    await expect(runImport({ db, storage: fakeStorage(), plan: p, confirmedBy: ADMIN, newId })).rejects.toThrow(/no_match_method/);
    expect(db.batches).toHaveLength(0);
  });

  it("needs --confirmed-by", async () => {
    const db = prodDb({ pins: PINS });
    await expect(runImport({ db, storage: fakeStorage(), plan: await plan(db), confirmedBy: "me" })).rejects.toThrow(/confirmed-by/);
  });

  it("writes seller rows first: if they fail, nothing is uploaded or inserted", async () => {
    const db = prodDb({ pins: PINS });
    db.ensurePhoto = async () => { throw new Error("unique"); };
    const storage = fakeStorage();
    const stats = await runImport({ db, storage, plan: await plan(db), confirmedBy: ADMIN, newId });
    expect(stats).toMatchObject({ imported: 0, failed: 2, undoFailed: 0, batches: 0, emptyBatchesRemoved: 1 });
    expect(db.items).toHaveLength(0);
    expect(storage.uploaded.size).toBe(0);
    expect(db.listings).toHaveLength(0); // the listing rows this run created are removed
    expect(db.batches).toHaveLength(0);
  });

  it("undoes the item when the credit link fails, and counts and names an undo that fails", async () => {
    const db = prodDb({ pins: PINS });
    db.linkPhoto = async () => false;
    const storage = fakeStorage();
    let stats = await runImport({ db, storage, plan: await plan(db), confirmedBy: ADMIN, newId });
    expect(stats).toMatchObject({ imported: 0, failed: 2, undoFailed: 0 });
    expect(db.items).toHaveLength(0);
    expect(storage.uploaded.size).toBe(0);

    const db2 = prodDb({ pins: PINS });
    db2.linkPhoto = async () => { throw new Error("down"); };
    db2.deleteItem = async () => { throw new Error("down"); };
    stats = await runImport({ db: db2, storage: fakeStorage(), plan: await plan(db2), confirmedBy: ADMIN, newId });
    expect(stats.undoFailed).toBe(2);
    expect(stats.undo.itemIds).toHaveLength(2);
    expect(stats.undo).toMatchObject({ storagePaths: [], listingIds: [], photoIds: [], batchIds: [] });
  });

  it("counts every failed undo step separately: storage, rows and the empty batch", async () => {
    const db = prodDb({ pins: PINS });
    db.insertItem = async () => { throw new Error("down"); };
    db.deletePhoto = async () => { throw new Error("down"); };
    db.retirePhoto = async () => { throw new Error("down"); };
    db.deleteListing = async () => { throw new Error("down"); };
    db.deleteBatch = async () => { throw new Error("down"); };
    const storage = fakeStorage();
    storage.remove = async () => { throw new Error("storage remove failed (500)"); };
    const stats = await runImport({ db, storage, plan: await plan(db), confirmedBy: ADMIN, newId });
    expect(stats).toMatchObject({ imported: 0, failed: 2, batches: 1, emptyBatchesRemoved: 0 });
    expect(stats.undo.storagePaths).toHaveLength(2);
    expect(stats.undo.storagePaths[0]).toMatch(/\/original\.jpg$/);
    expect(stats.undo.photoIds).toEqual(["PH-KEY1", "PH-KEY2"]);
    expect(stats.undo.listingIds).toEqual(["L-v1|227000000001|0", "L-v1|227000000002|0"]);
    expect(stats.undo.batchIds).toHaveLength(1);
    expect(stats.undo.itemIds).toEqual([]);
    expect(stats.undoFailed).toBe(2 + 2 + 2 + 1);
  });

  it("retires a created photo row that can't be deleted, and keeps rows it didn't create", async () => {
    const existingListing = { id: "L-OLD", seller_id: "S1", source: "ebay_active", external_id: "v1|227000000001|0", title: "kept" };
    const db = prodDb({ pins: PINS, listings: [existingListing] });
    db.linkPhoto = async () => false;
    db.deletePhoto = async () => { throw new Error("down"); };
    const stats = await runImport({ db, storage: fakeStorage(), plan: await plan(db), confirmedBy: ADMIN, newId });
    expect(stats).toMatchObject({ imported: 0, failed: 2, undoFailed: 0 });
    expect(db.listings).toEqual([existingListing]); // not created by the run, so not deleted
    expect(db.photos.filter((x) => x.item_id === "L-OLD").map((x) => x.status)).toEqual(["rejected"]);
  });

  it("keeps a batch that has at least one imported photo", async () => {
    const db = prodDb({ pins: PINS });
    let calls = 0;
    db.linkPhoto = async (id, link) => { calls++; if (calls === 2) return false; const x = db.photos.find((y) => y.id === id); Object.assign(x, link); return true; };
    const stats = await runImport({ db, storage: fakeStorage(), plan: await plan(db), confirmedBy: ADMIN, newId });
    expect(stats).toMatchObject({ imported: 1, failed: 1, batches: 1, emptyBatchesRemoved: 0 });
    expect(db.batches).toHaveLength(1);
    expect(db.listings).toHaveLength(1);
  });

  it("never overwrites an existing listing and only fills a free photo row", async () => {
    const existingListing = { id: "L-OLD", seller_id: "S1", source: "ebay_active", external_id: "v1|227000000001|0", title: "Seller's own title" };
    const freePhoto = { id: "PH-FREE", seller_id: "S1", image_key: "KEY1", status: "stored", bulk_item_id: null, item_id: "L-OLD" };
    const db = prodDb({ pins: PINS, listings: [existingListing], photos: [freePhoto] });
    const stats = await runImport({ db, storage: fakeStorage(), plan: await plan(db), confirmedBy: ADMIN, newId });
    expect(stats.imported).toBe(2);
    expect(db.listings.find((l) => l.id === "L-OLD")).toEqual(existingListing);
    expect(db.listingWrites).toBe(1); // only the second listing was new
    expect(db.photos.find((p) => p.id === "PH-FREE")).toMatchObject({ bulk_item_id: db.items[0].id, status: "queued" });
  });

  it("refuses a seller with an unknown permission basis", async () => {
    const db = prodDb({ pins: PINS, sellers: [{ ...PROD_SELLER, permission_basis: "verbal" }] });
    const p = await plan(db);
    expect(p.every((x) => x.result === "seller_unknown_permission_basis")).toBe(true);
    const forced = p.map((x) => ({ ...x, result: "ready" }));
    await expect(runImport({ db, storage: fakeStorage(), plan: forced, confirmedBy: ADMIN, newId })).rejects.toThrow(/permission basis/);
    expect(db.batches).toHaveLength(0);
  });
});

describe("command line and guards", () => {
  it("validates modes and options", () => {
    expect(() => parseArgs(["publish"])).toThrow(/mode/);
    expect(() => parseArgs(["export"])).toThrow(/--out/);
    expect(() => parseArgs(["check"])).toThrow(/--in/);
    expect(() => parseArgs(["check", "--in", "x", "--apply"])).toThrow(/only goes with import/);
    expect(() => parseArgs(["import", "--in", "x", "--apply"])).toThrow(/confirmed-by/);
    expect(parseArgs(["import", "--in", "x", "--apply", "--confirmed-by", ADMIN])).toMatchObject({ apply: true, confirmedBy: ADMIN });
  });

  it("refuses a production (or unidentified) project as the staging source before any request", async () => {
    const calls = [];
    const createClient = (...a) => { calls.push(a); throw new Error("no client may be created"); };
    const prodRef = "a".repeat(20);
    const prod = { PINHUNT_ENV: "production", PRODUCTION_PROJECT_REF: prodRef, STAGING_PROJECT_REF: "b".repeat(20), SUPABASE_URL: `https://${prodRef}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: "x" };
    let exited = null;
    await expect(main(["export", "--out", "/nowhere"], prod, { createClient, exit: (c) => { exited = c; } })).rejects.toThrow(/PINHUNT_ENV/);
    await expect(main(["export", "--out", "/nowhere"], {}, { createClient, exit: () => {} })).rejects.toThrow();
    expect(exited).toBe(1);
    expect(calls).toHaveLength(0);
  });

  it("refuses a staging (or unidentified) project as the production target before any request", async () => {
    const staging = { PINHUNT_ENV: "staging", PRODUCTION_PROJECT_REF: "a".repeat(20), STAGING_PROJECT_REF: "b".repeat(20), SUPABASE_URL: `https://${"b".repeat(20)}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: "x" };
    await expect(main(["check", "--in", "/nowhere"], staging)).rejects.toThrow(/PINHUNT_ENV must be "production"/);
    const wrongUrl = { ...staging, PINHUNT_ENV: "production" };
    await expect(main(["check", "--in", "/nowhere"], wrongUrl)).rejects.toThrow(/SUPABASE_URL/);
  });

  it("refuses import --apply while bulk publishing is paused, before anything connects", async () => {
    const ADMIN_ID = "22222222-2222-4222-8222-000000000002";
    const args = ["import", "--in", "/nowhere", "--apply", "--confirmed-by", ADMIN_ID];
    await expect(main(args, {})).rejects.toThrow(/paused/);
    await expect(main(args, { BULK_AUTOMATION_ENABLED: "false" })).rejects.toThrow(/paused/);
    // Lifted: it goes on to the production guard (and fails there, on the empty env).
    await expect(main(args, { BULK_AUTOMATION_ENABLED: "true" })).rejects.toThrow(/PINHUNT_ENV|SUPABASE_URL|PRODUCTION/);
    // A dry run is never paused.
    await expect(main(["import", "--in", "/nowhere", "--confirmed-by", ADMIN_ID], {})).rejects.not.toThrow(/paused/);
  });
});

describe("pins created in the staging matcher (Create new pin)", () => {
  const ITEM1 = "11111111-1111-4111-8111-000000000001";
  const stagingPin = (over = {}) => ({
    pinhunt_id: "PHUK-10100001", title: "Witch Minnie", brand: "Disney", collection: "Halloween 2025", release_year: 2025,
    origin: "Walt Disney World", edition_type: "limited_edition", limited_edition_size: 2000, verification_status: "verified", status: "active",
    external_identifiers: { bulkImageItemId: ITEM1, sellerListingUrl: "https://www.ebay.com/itm/1" },
    characters: ["Minnie Mouse"], categories: [], ...over,
  });
  async function exportWith(rows, pins) {
    const files = new Map();
    const { manifest, stats } = await runExport({
      db: { confirmedSellerPhotos: async () => rows, stagingPins: async (ids) => new Map(pins.filter((p) => ids.includes(p.pinhunt_id)).map((p) => [p.pinhunt_id, p])) },
      download: async (p) => ORIGINAL(p.split("/")[1]),
      writeFile: async (name, bytes) => files.set(name, bytes),
    });
    return { manifest, stats, files };
  }
  const manual = (n) => stagingRow(n, { bulk_item: { match_method: "manual_search" } });
  function withPinCreation(db) {
    db.createdPins = [];
    db.createPin = async (n) => { db.createdPins.push(n); return `NEWPIN-${n.pinhuntId}`; };
    db.deletePin = async (id) => { db.createdPins = db.createdPins.filter((n) => `NEWPIN-${n.pinhuntId}` !== id); };
    return db;
  }

  it("exports the pin record only for a pin created from that very photo", async () => {
    const { manifest, stats } = await exportWith(
      [manual(1), manual(2), stagingRow(3)],
      [stagingPin(), stagingPin({ pinhunt_id: "PHUK-10100002", external_identifiers: { bulkImageItemId: "someone-else" } }), stagingPin({ pinhunt_id: "PHUK-10100003" })],
    );
    expect(stats.newPins).toBe(1);
    expect(manifest.rows[0].newPin).toMatchObject({ pinhuntId: "PHUK-10100001", title: "Witch Minnie", limited_edition_size: 2000, characters: ["Minnie Mouse"] });
    expect(manifest.rows[1].newPin).toBeUndefined(); // created from another photo
    expect(manifest.rows[2].newPin).toBeUndefined(); // not a manual pick
    expect(() => readManifest(JSON.stringify(manifest))).not.toThrow();
    const tampered = { ...manifest, rows: [{ ...manifest.rows[0], newPin: { ...manifest.rows[0].newPin, pinhuntId: "PHUK-99999999" } }] };
    expect(() => readManifest(JSON.stringify(tampered))).toThrow(/new pin/);
  });

  it("is ready when production lacks the pin, and creates the pin before the photo", async () => {
    const { manifest, files } = await exportWith([manual(1), stagingRow(2)], [stagingPin()]);
    const db = withPinCreation(prodDb({ pins: { "PHUK-10100002": { id: "P2", image_url: null } } }));
    const { counts, plan } = await runCheck({ db, manifest, readFile: async (n) => files.get(n) });
    expect(counts).toMatchObject({ ready: 2, readyNewPin: 1, pin_missing: 0 });
    const stats = await runImport({ db, storage: fakeStorage(), plan, confirmedBy: ADMIN, newId });
    expect(stats).toMatchObject({ imported: 2, pinsCreated: 1, failed: 0 });
    expect(db.createdPins).toHaveLength(1);
    expect(db.createdPins[0]).toMatchObject({ pinhuntId: "PHUK-10100001", title: "Witch Minnie" });
    expect(db.items.map((i) => i.matched_pinhunt_id).sort()).toEqual(["PHUK-10100001", "PHUK-10100002"]);
  });

  it("never touches a pin production already has", async () => {
    const { manifest, files } = await exportWith([manual(1)], [stagingPin()]);
    const db = withPinCreation(prodDb({ pins: { "PHUK-10100001": { id: "P1", image_url: null } } }));
    const { counts, plan } = await runCheck({ db, manifest, readFile: async (n) => files.get(n) });
    expect(counts).toMatchObject({ ready: 1, readyNewPin: 0 });
    await runImport({ db, storage: fakeStorage(), plan, confirmedBy: ADMIN, newId });
    expect(db.createdPins).toHaveLength(0);
  });

  it("removes the new pin again when its photo fails", async () => {
    const { manifest, files } = await exportWith([manual(1)], [stagingPin()]);
    const db = withPinCreation(prodDb());
    db.linkPhoto = async () => false;
    const { plan } = await runCheck({ db, manifest, readFile: async (n) => files.get(n) });
    const stats = await runImport({ db, storage: fakeStorage(), plan, confirmedBy: ADMIN, newId });
    expect(stats).toMatchObject({ imported: 0, failed: 1, pinsCreated: 0, undoFailed: 0 });
    expect(db.createdPins).toHaveLength(0);
  });
});
