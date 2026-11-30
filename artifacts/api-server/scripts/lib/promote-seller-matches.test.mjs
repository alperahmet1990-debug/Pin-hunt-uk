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
      match_method: "suggested_top", confirmed_at: "2026-11-30T19:00:00Z", original_path: `B1/${n}/original.jpg`, cleaned_path: `B1/${n}/cleaned-1.jpg`,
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

function prodDb({ pins = {}, sellers = [PROD_SELLER], promoted = [] } = {}) {
  const db = {
    batches: [], items: [], listings: [], photos: [], deleted: [],
    pinsByPinhuntId: async (ids) => new Map(ids.filter((id) => id in pins).map((id) => [id, pins[id]])),
    sellersByUsername: async (_p, names) => new Map(sellers.filter((s) => names.map((n) => n.toLowerCase()).includes(s.platform_username.toLowerCase())).map((s) => [s.platform_username.toLowerCase(), s])),
    promotedHashes: async (shas) => new Set([...promoted, ...db.items.map((i) => i.original_sha256)].filter((s) => shas.includes(s))),
    createBatch: async (row) => { db.batches.push(row); },
    insertItem: async (row) => { db.items.push(row); },
    deleteItem: async (id) => { db.deleted.push(id); db.items = db.items.filter((i) => i.id !== id); },
    upsertListing: async (row) => { db.listings.push(row); return `L-${row.external_id}`; },
    upsertPhoto: async (row) => { db.photos.push(row); },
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
    expect(r).toMatchObject({ pinhuntId: "PHUK-10100001", originalSha256: "sha-1", matchMethod: "suggested_top", seller: { username: "qualitypins4u" } });
    expect(r.listing).toMatchObject({ source: "ebay_active", externalId: "v1|227000000001|0", title: "Pin 1 LE 500", edition_size: 500 });
    expect(files.get(r.file)).toEqual(ORIGINAL(1));
    expect(r.bytesSha256).toBe(sha256(ORIGINAL(1)));
    expect(() => readManifest(JSON.stringify(manifest))).not.toThrow();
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

  it("creates one confirmed batch with the originals, the listing and the credit link; publishes nothing; re-running adds nothing", async () => {
    const db = prodDb({ pins: PINS });
    const storage = fakeStorage();
    const stats = await runImport({ db, storage, plan: await plan(db), confirmedBy: ADMIN, newId, now: () => "2026-12-01T10:00:00Z" });
    expect(stats).toMatchObject({ batches: 1, imported: 2, failed: 0 });
    expect(db.batches[0]).toMatchObject({ supplier_name: "QualityPins4U", permission_public_display: true, permission_basis: "written_permission" });
    expect(db.items.map((i) => i.status)).toEqual(["confirmed", "confirmed"]);
    expect(db.items[0]).toMatchObject({ matched_pinhunt_id: "PHUK-10100001", confirmed_by: ADMIN, original_sha256: "sha-1" });
    expect(db.items[0].review_notes).toMatch(/Promoted from staging bulk item .* Not re-matched/);
    expect(db.items.some((i) => "cleaned_path" in i || "published_at" in i)).toBe(false);
    expect([...storage.uploaded.values()]).toEqual([ORIGINAL(1), ORIGINAL(2)]);
    expect(db.photos[0]).toMatchObject({ seller_id: "S1", image_key: "KEY1", bulk_item_id: db.items[0].id, status: "queued" });
    expect(db.listings[0]).toMatchObject({ seller_id: "S1", source: "ebay_active", external_id: "v1|227000000001|0" });

    const again = await plan(db);
    expect(again.every((p) => p.result === "already_promoted")).toBe(true);
    expect(await runImport({ db, storage, plan: again, confirmedBy: ADMIN, newId })).toMatchObject({ batches: 0, imported: 0 });
  });

  it("needs --confirmed-by", async () => {
    const db = prodDb({ pins: PINS });
    await expect(runImport({ db, storage: fakeStorage(), plan: await plan(db), confirmedBy: "me" })).rejects.toThrow(/confirmed-by/);
  });

  it("undoes a photo whose seller row can't be written, so nothing publishes without its credit", async () => {
    const db = prodDb({ pins: PINS });
    db.upsertPhoto = async () => { throw new Error("unique"); };
    const storage = fakeStorage();
    const stats = await runImport({ db, storage, plan: await plan(db), confirmedBy: ADMIN, newId });
    expect(stats).toMatchObject({ imported: 0, failed: 2 });
    expect(db.items).toHaveLength(0);
    expect(storage.uploaded.size).toBe(0);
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

  it("refuses a staging (or unidentified) project as the production target before any request", async () => {
    const staging = { PINHUNT_ENV: "staging", PRODUCTION_PROJECT_REF: "a".repeat(20), STAGING_PROJECT_REF: "b".repeat(20), SUPABASE_URL: `https://${"b".repeat(20)}.supabase.co`, SUPABASE_SERVICE_ROLE_KEY: "x" };
    await expect(main(["check", "--in", "/nowhere"], staging)).rejects.toThrow(/PINHUNT_ENV must be "production"/);
    const wrongUrl = { ...staging, PINHUNT_ENV: "production" };
    await expect(main(["check", "--in", "/nowhere"], wrongUrl)).rejects.toThrow(/SUPABASE_URL/);
  });
});
