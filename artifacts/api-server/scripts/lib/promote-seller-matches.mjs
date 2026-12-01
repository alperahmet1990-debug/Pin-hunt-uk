/**
 * Promote authorised-seller photo matches confirmed in STAGING to PRODUCTION
 * without matching them again (#823). Used by scripts/promote-seller-matches.mjs.
 *
 * The maintainer's confirmation (seller photo → PinHunt pin) is what carries
 * over: staging and production give each Pin & Pop pin the same PinHunt id.
 * The photo goes over as the ORIGINAL the matcher saw, never the staging
 * cleaned file (staging cleans with PIXIAN_TEST_MODE, so those carry Pixian's
 * test watermark). In production each promoted photo is a `confirmed` Bulk
 * Image Matcher item; the existing pipeline cleans it with live Pixian, and
 * the admin publishes it from the batch's Publish tab (PinHunt watermark and
 * seller credit, as for any seller photo). Nothing here publishes.
 *
 * All database and storage access is injected, so this file is tested with
 * fakes and never touches a real project.
 */
import { createHash, randomUUID } from "node:crypto";

export const MANIFEST_VERSION = 1;
export const BULK_BUCKET = "bulk-image-matcher";
/** Bulk item states that mean "the maintainer confirmed this match". */
export const CONFIRMED_STATES = ["confirmed", "cleaning", "cleaned", "published"];
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PINHUNT_ID_RE = /^PHUK-\d{8}$/;
/** bulk_image_items.match_method values (076). */
export const MATCH_METHODS = ["suggested_top", "suggested_alternative", "manual_search"];
/** Seller listing fields carried over so the production listing row (and its credit) exists. */
export const LISTING_FIELDS = [
  "title", "listing_url", "listed_at", "listing_state", "ended_at", "category", "pin_name", "characters", "franchise",
  "release_year", "edition_type", "edition_size", "manufacturer", "release_location", "series", "set_name",
];

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const one = (v) => (Array.isArray(v) ? v[0] : v) ?? null;

/** Admin-facing note on the production item: where the confirmation came from. */
export function promotionNote(row) {
  const when = row.confirmedAt ? String(row.confirmedAt).slice(0, 10) : "unknown date";
  const by = row.stagingConfirmedBy ? `by staging profile ${row.stagingConfirmedBy}` : "by an unknown staging reviewer";
  return `Promoted from staging bulk item ${row.stagingItemId} (confirmed in staging ${by} on ${when}; method ${row.matchMethod ?? "unknown"}). Not re-matched.`.slice(0, 2000);
}

/**
 * export: build the manifest from staging and save each confirmed photo's
 * ORIGINAL bytes. `db` reads staging: confirmedSellerPhotos(sellerUsername?)
 * returns seller_photos joined to their bulk item, listing and seller.
 * `download(path)` reads the bulk bucket; `writeFile(name, bytes)` saves.
 */
export async function runExport({ db, download, writeFile, seller = null, now = () => new Date().toISOString(), log = () => {} }) {
  const rows = await db.confirmedSellerPhotos(seller);
  const stats = { found: rows.length, exported: 0, notConfirmed: 0, noPin: 0, noMatchMethod: 0, duplicatePhoto: 0, downloadFailed: 0 };
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    const item = one(r.bulk_item);
    const listing = one(r.item);
    const s = one(r.seller);
    if (!item || !CONFIRMED_STATES.includes(item.status)) { stats.notConfirmed++; continue; }
    if (!item.matched_pinhunt_id || !PINHUNT_ID_RE.test(item.matched_pinhunt_id)) { stats.noPin++; continue; }
    // How the match was confirmed is part of the record: never guessed.
    if (!MATCH_METHODS.includes(item.match_method)) { stats.noMatchMethod++; continue; }
    if (seen.has(item.id)) { stats.duplicatePhoto++; continue; }
    seen.add(item.id);
    let bytes;
    try {
      bytes = await download(item.original_path); // the original the matcher saw; never cleaned_path
    } catch {
      stats.downloadFailed++;
      continue;
    }
    const bytesSha = sha256(bytes);
    const file = `photos/${bytesSha}.jpg`;
    await writeFile(file, bytes);
    const listingFields = {};
    for (const k of LISTING_FIELDS) if (listing?.[k] !== undefined && listing?.[k] !== null) listingFields[k] = listing[k];
    out.push({
      stagingItemId: item.id,
      stagingBatchId: item.batch_id,
      stagingStatus: item.status,
      pinhuntId: item.matched_pinhunt_id,
      matchMethod: item.match_method ?? null,
      confirmedAt: item.confirmed_at ?? null,
      stagingConfirmedBy: UUID_RE.test(String(item.confirmed_by ?? "")) ? item.confirmed_by : null, // staging profile uuid only: no names or emails
      originalSha256: item.original_sha256,
      bytesSha256: bytesSha,
      file,
      width: item.width ?? null,
      height: item.height ?? null,
      originalFilename: item.original_filename ?? null,
      seller: { platform: s?.platform ?? "ebay", username: s?.platform_username ?? null, displayName: s?.display_name ?? null },
      listing: { source: listing?.source ?? null, externalId: listing?.external_id ?? null, ...listingFields },
      photo: { imageKey: r.image_key, position: r.position ?? 0, sourceUrl: r.source_url ?? null },
    });
    stats.exported++;
    log(`export: ${stats.exported} photos`);
  }
  return { manifest: { version: MANIFEST_VERSION, exportedAt: now(), rows: out }, stats };
}

/** Parse and sanity-check a manifest read from disk. */
export function readManifest(text) {
  const m = JSON.parse(text);
  if (m?.version !== MANIFEST_VERSION || !Array.isArray(m.rows)) throw new Error("not a promote-seller-matches manifest (version 1).");
  for (const r of m.rows) {
    if (!PINHUNT_ID_RE.test(String(r.pinhuntId)) || !r.originalSha256 || !r.bytesSha256 || !r.file || !r.seller?.username || !r.photo?.imageKey || !r.listing?.externalId || !r.listing?.source) {
      throw new Error("manifest row is incomplete; export it again.");
    }
    if (!/^photos\/[0-9a-f]{64}\.jpg$/.test(r.file)) throw new Error("manifest photo path is not one export writes.");
    if (!MATCH_METHODS.includes(r.matchMethod)) throw new Error("no_match_method: a manifest row has no staging match method; export it again.");
  }
  return m;
}

/** Why a seller can't take promoted photos in production, or null. */
export function sellerProblem(seller, listingSource) {
  if (!seller) return "seller_not_registered";
  if (seller.status !== "active" || seller.revoked_at) return "seller_not_active";
  if (!seller.allow_public_display || !seller.allow_modification) return "seller_no_display_permission";
  if (String(listingSource).startsWith("ebay_") && !seller.ebay_api_storage_cleared) return "seller_not_ebay_cleared";
  if (!["written_permission", "licence", "other"].includes(seller.permission_basis)) return "seller_unknown_permission_basis";
  return null;
}

export const CHECK_RESULTS = ["ready", "file_problem", "pin_missing", "pin_has_photo", "seller_not_registered", "seller_not_active",
  "seller_no_display_permission", "seller_not_ebay_cleared", "seller_unknown_permission_basis", "seller_photo_exists", "already_promoted",
  "duplicate_pin_in_manifest"];
/** A production seller photo row in these states, with no bulk item, can take a promoted photo. */
export const PHOTO_TAKEABLE = ["discovered", "stored", "queued"];

/**
 * check: what import would do with each manifest row, against production.
 * `db` reads production: pinsByPinhuntId(ids) → Map(id → {id, image_url}),
 * sellersByUsername(platform, usernames) → Map(lowercase username → seller row),
 * promotedHashes(shas) → Set of original_sha256 already in production bulk items,
 * sellerPhotosByKey(sellerId, keys) → Map(image_key → {bulk_item_id, status}).
 * `readFile(name)` returns the saved bytes (or throws).
 */
export async function runCheck({ db, manifest, readFile }) {
  const rows = manifest.rows;
  const pins = await db.pinsByPinhuntId([...new Set(rows.map((r) => r.pinhuntId))]);
  const sellers = new Map();
  for (const platform of new Set(rows.map((r) => r.seller.platform))) {
    const found = await db.sellersByUsername(platform, [...new Set(rows.filter((r) => r.seller.platform === platform).map((r) => r.seller.username))]);
    for (const [k, v] of found) sellers.set(`${platform}:${k}`, v);
  }
  const promoted = await db.promotedHashes(rows.map((r) => r.originalSha256));
  const photosBySeller = new Map();
  for (const seller of new Set([...sellers.values()])) {
    const keys = rows.filter((r) => sellers.get(`${r.seller.platform}:${String(r.seller.username).toLowerCase()}`) === seller).map((r) => r.photo.imageKey);
    photosBySeller.set(seller.id, await db.sellerPhotosByKey(seller.id, [...new Set(keys)]));
  }
  const counts = Object.fromEntries(CHECK_RESULTS.map((k) => [k, 0]));
  const takenPins = new Set();
  const plan = [];
  for (const r of rows) {
    const seller = sellers.get(`${r.seller.platform}:${String(r.seller.username).toLowerCase()}`) ?? null;
    const pin = pins.get(r.pinhuntId) ?? null;
    let result = "ready";
    let bytes = null;
    if (promoted.has(r.originalSha256)) result = "already_promoted";
    else {
      try {
        bytes = await readFile(r.file);
        if (sha256(bytes) !== r.bytesSha256) result = "file_problem";
      } catch {
        result = "file_problem";
      }
      if (result === "ready") {
        if (!pin) result = "pin_missing";
        else if (pin.image_url) result = "pin_has_photo"; // never replaced by a promotion
        else result = sellerProblem(seller, r.listing.source) ?? (takenPins.has(r.pinhuntId) ? "duplicate_pin_in_manifest" : "ready");
        if (result === "ready") {
          const existing = photosBySeller.get(seller.id)?.get(r.photo.imageKey);
          if (existing && (existing.bulk_item_id || !PHOTO_TAKEABLE.includes(existing.status))) result = "seller_photo_exists";
        }
      }
    }
    if (result === "ready") takenPins.add(r.pinhuntId);
    counts[result]++;
    plan.push({ row: r, result, pin, seller, bytes: result === "ready" ? bytes : null });
  }
  return { counts, plan };
}

/** Batch permission basis for a seller's basis, or null when it isn't a known value (authorised_sellers check: 090). */
export function batchPermissionBasis(basis) {
  return ["written_permission", "licence", "other"].includes(basis) ? basis : null;
}

/**
 * import: write the ready rows to production. Per seller, one new batch;
 * per photo, in this order:
 *   1. the seller listing and photo rows, insert-if-absent (an existing row's
 *      fields are never overwritten);
 *   2. the original into the bulk bucket;
 *   3. the `confirmed` bulk item carrying the staging confirmation;
 *   4. the photo row linked to that item (only while it has no bulk item),
 *      which is how publishing finds the seller credit.
 * When a photo fails, everything this run made for it is undone: the bulk
 * item, the upload, and the listing/photo rows it created (a photo row that
 * can't be deleted is retired to `rejected`). A batch that ends with no
 * imported photo is deleted. Every undo step that fails is counted in
 * undoFailed and reported by id or storage path. No AI, no Pixian, no publishing.
 * `db` writes production: createBatch(row), deleteBatch(id),
 * ensureListing(row) → {id, created}, deleteListing(id, {missingOk}),
 * listingPhotoCount(listingId) → number,
 * ensurePhoto(row) → {id, created} | null (null: the row exists and is taken),
 * deletePhoto(id, {missingOk}), retirePhoto(id, {missingOk}), insertItem(row), deleteItem(id),
 * linkPhoto(photoId, {bulk_batch_id, bulk_item_id}) → boolean.
 * ensureListing/ensurePhoto use the `id` this run puts on the row, so a row the run
 * may have written is known even when the call fails after writing it. Every delete
 * throws when it removes nothing (missingOk: a row that may never have been written).
 * `storage` has upload(path, bytes) and remove(path) (both throw on failure).
 */
export async function runImport({ db, storage, plan, confirmedBy, now = () => new Date().toISOString(), newId = randomUUID, log = () => {} }) {
  if (!UUID_RE.test(String(confirmedBy ?? ""))) throw new Error("--confirmed-by <your production profile id> is required.");
  const ready = plan.filter((p) => p.result === "ready");
  for (const p of ready) {
    if (!batchPermissionBasis(p.seller?.permission_basis)) throw new Error("a seller has no known permission basis in production. Nothing was changed.");
    if (!MATCH_METHODS.includes(p.row?.matchMethod)) throw new Error("no_match_method: a row has no staging match method. Nothing was changed.");
  }
  // listingIds: run-created listings left in place (delete failed, or other photo rows
  // still use them). retiredPhotoIds: run-created photo rows that couldn't be deleted
  // and were set to 'rejected' instead (not a failure, but left in production).
  const undo = { itemIds: [], storagePaths: [], listingIds: [], photoIds: [], batchIds: [], retiredPhotoIds: [] };
  const stats = { batches: 0, imported: 0, failed: 0, skippedPhotoTaken: 0, emptyBatchesRemoved: 0, undoFailed: 0, undo, batchIds: [] };
  const attempt = async (fn, list, id) => {
    try {
      await fn();
      return true;
    } catch {
      stats.undoFailed++;
      list.push(id);
      return false;
    }
  };
  // A run-created listing is removed only while no seller photo row uses it any more
  // (another writer may have attached one during the run); otherwise it is kept and listed.
  const undoListing = (id, missingOk) => attempt(async () => {
    if ((await db.listingPhotoCount(id)) > 0) throw new Error("listing still has photo rows");
    await db.deleteListing(id, { missingOk });
  }, undo.listingIds, id);
  const bySeller = new Map();
  for (const p of ready) {
    const key = p.seller.id;
    if (!bySeller.has(key)) bySeller.set(key, []);
    bySeller.get(key).push(p);
  }
  const day = now().slice(0, 10);
  for (const group of bySeller.values()) {
    const seller = group[0].seller;
    const batchId = newId();
    await db.createBatch({
      id: batchId,
      created_by: confirmedBy,
      title: `${seller.display_name} · promoted from staging ${day} (${group.length})`.slice(0, 120),
      supplier_name: String(seller.display_name).slice(0, 200),
      permission_basis: batchPermissionBasis(seller.permission_basis),
      permission_public_display: !!seller.allow_public_display,
      permission_notes: `Authorised seller ${seller.platform}:${seller.platform_username} (authorised_sellers ${seller.id}). Evidence: ${seller.permission_evidence ?? ""}. Matches confirmed in staging and promoted (#823).`.slice(0, 2000),
      permission_recorded_by: confirmedBy,
    });
    let importedHere = 0;
    const failedItemIds = [];
    for (const p of group) {
      const r = p.row;
      const itemId = newId();
      const path = `${batchId}/${itemId}/original.jpg`;
      // maybe*: the id this run put on a row whose write may or may not have happened.
      const made = { listing: null, photo: null, maybeListing: null, maybePhoto: null, uploaded: false, item: false };
      try {
        // 1. Seller rows first (insert-if-absent).
        const listingId = newId();
        made.maybeListing = listingId;
        const listing = await db.ensureListing({
          id: listingId,
          seller_id: seller.id,
          source: r.listing.source,
          external_id: r.listing.externalId,
          ...Object.fromEntries(LISTING_FIELDS.filter((k) => r.listing[k] !== undefined).map((k) => [k, r.listing[k]])),
        });
        made.maybeListing = null;
        if (listing.created) made.listing = listing.id;
        const photoId = newId();
        made.maybePhoto = photoId;
        const photo = await db.ensurePhoto({
          id: photoId,
          item_id: listing.id,
          seller_id: seller.id,
          position: r.photo.position ?? 0,
          image_key: r.photo.imageKey,
          source_url: r.photo.sourceUrl,
          sha256: r.originalSha256,
          width: r.width,
          height: r.height,
          status: "queued",
        });
        made.maybePhoto = null;
        if (!photo) {
          stats.skippedPhotoTaken++;
          if (made.listing) await undoListing(made.listing, false);
          continue;
        }
        if (photo.created) made.photo = photo.id;
        // 2-3. The original, then the confirmed bulk item.
        await storage.upload(path, p.bytes);
        made.uploaded = true;
        await db.insertItem({
          id: itemId,
          batch_id: batchId,
          created_by: confirmedBy,
          status: "confirmed",
          original_filename: r.originalFilename,
          original_path: path,
          original_sha256: r.originalSha256,
          width: r.width,
          height: r.height,
          matched_pinhunt_id: r.pinhuntId,
          match_method: r.matchMethod,
          confirmed_by: confirmedBy,
          confirmed_at: now(),
          review_notes: promotionNote(r),
        });
        made.item = true;
        // 4. Link the photo row (the seller credit). Without it the item must not stay.
        let linked = false;
        try {
          linked = await db.linkPhoto(photo.id, { bulk_batch_id: batchId, bulk_item_id: itemId });
        } catch {
          linked = false;
        }
        if (!linked) throw new Error("photo link failed");
        stats.imported++;
        importedHere++;
      } catch {
        stats.failed++;
        // Undo, newest first. Each failed step is counted and reported.
        if (made.item && !(await attempt(() => db.deleteItem(itemId), undo.itemIds, itemId))) failedItemIds.push(itemId);
        if (made.uploaded) await attempt(() => storage.remove(path), undo.storagePaths, path);
        const photoRow = made.photo ?? made.maybePhoto;
        if (photoRow) {
          const missingOk = !made.photo;
          const deleted = await db.deletePhoto(photoRow, { missingOk }).then(() => true, () => false);
          if (!deleted) {
            if (await attempt(() => db.retirePhoto(photoRow, { missingOk }), undo.photoIds, photoRow)) undo.retiredPhotoIds.push(photoRow);
          }
        }
        const listingRow = made.listing ?? made.maybeListing;
        if (listingRow) await undoListing(listingRow, !made.listing);
      }
      log(`import: ${stats.imported}/${ready.length}`);
    }
    if (importedHere === 0) {
      if (await attempt(() => db.deleteBatch(batchId), undo.batchIds, batchId)) {
        stats.emptyBatchesRemoved++;
        // Deleting the batch removed its items too: they're no longer left behind.
        for (const id of failedItemIds) {
          const i = undo.itemIds.indexOf(id);
          if (i >= 0) { undo.itemIds.splice(i, 1); stats.undoFailed--; }
        }
      } else { stats.batches++; stats.batchIds.push(batchId); }
    } else {
      stats.batches++;
      stats.batchIds.push(batchId);
    }
  }
  return stats;
}
