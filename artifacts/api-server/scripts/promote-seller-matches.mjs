#!/usr/bin/env node
/**
 * Promote authorised-seller photo matches confirmed in STAGING to PRODUCTION,
 * without matching them again (#823). Runbook: scripts/SELLER-IMAGES.md,
 * "Promote confirmed matches to production".
 *
 * Run by the maintainer on their own machine. Agents never run it.
 *
 *   export --out <dir> [--seller <username>]
 *       STAGING settings file, read-only. Writes <dir>/manifest.json and the
 *       ORIGINAL photo of every confirmed seller match (never the staging
 *       cleaned file: staging cleans in Pixian test mode).
 *   check --in <dir>
 *       PRODUCTION settings file, read-only. What import would do, per photo.
 *   import --in <dir> --confirmed-by <your production profile id> [--apply]
 *       PRODUCTION settings file. Without --apply it is the same as check.
 *       With --apply (and the production ref typed at the prompt) it creates
 *       one bulk batch per seller with the photos already confirmed. Then
 *       open Admin → Bulk Image Matcher → that batch: the photos are cleaned
 *       with live Pixian and you publish them from the Publish tab.
 *
 * Usage (from artifacts/api-server, Node 22.18+):
 *   node --env-file=<staging settings file>    scripts/promote-seller-matches.mjs export --out ~/pinhunt-promote
 *   node --env-file=<production settings file> scripts/promote-seller-matches.mjs check  --in ~/pinhunt-promote
 *   node --env-file=<production settings file> scripts/promote-seller-matches.mjs import --in ~/pinhunt-promote --confirmed-by <uuid> --apply
 *
 * Pins created with the staging matcher's "Create new pin" are carried too:
 * export saves their catalogue record, and import creates each in production
 * (same PinHunt id) before its photo. Existing production pins are never changed.
 *
 * Prints counts only. Never publishes, never replaces a pin's photo.
 * import --apply is refused while bulk publishing is paused (the default since
 * 9 Dec 2026): it needs BULK_AUTOMATION_ENABLED=true in the settings file.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRestClient, restHeaders } from "./lib/rest-client.mjs";
import { assertProductionMarker, assertProductionTarget, confirmWrite } from "./lib/production-guard.mjs";
import {
  BULK_BUCKET, CONFIRMED_STATES, NEW_PIN_FIELDS, UUID_RE, readManifest, runCheck, runExport, runImport,
} from "./lib/promote-seller-matches.mjs";

const expand = (p) => path.resolve(String(p).replace(/^~(?=$|\/)/, os.homedir()));
const must = ({ data, error }, what) => {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
};

export function parseArgs(argv) {
  const mode = argv[0];
  if (!["export", "check", "import"].includes(mode)) throw new Error("mode must be export, check or import");
  const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const o = { mode, apply: argv.includes("--apply"), out: opt("--out"), in: opt("--in"), seller: opt("--seller"), confirmedBy: opt("--confirmed-by") };
  if (mode === "export" && !o.out) throw new Error("export needs --out <dir>");
  if (mode !== "export" && !o.in) throw new Error(`${mode} needs --in <dir> (the folder export wrote)`);
  if (o.apply && mode !== "import") throw new Error("--apply only goes with import");
  if (mode === "import" && o.apply && !UUID_RE.test(String(o.confirmedBy ?? ""))) throw new Error("import --apply needs --confirmed-by <your production profile id>");
  return o;
}

// ── Staging (export) ─────────────────────────────────────────────────────────
async function exportFromStaging(o, env, log, deps = {}) {
  const { requireStaging } = await import("./lib/staging-guard.mjs");
  const createClient = deps.createClient ?? (await import("@supabase/supabase-js")).createClient;
  // Refuses production or an unidentified project before any request.
  const target = await requireStaging(env, { createClient, ...(deps.exit ? { exit: deps.exit } : {}) });
  const db = createClient(target.url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const dir = expand(o.out);
  await fs.mkdir(path.join(dir, "photos"), { recursive: true });
  const repo = {
    // From the confirmed matcher items (hundreds) to their seller photos, a
    // chunk at a time by bulk_item_id: one join across every seller photo
    // (tens of thousands) hit the statement timeout on staging.
    async confirmedSellerPhotos(seller) {
      const items = [];
      for (let from = 0; ; from += 1000) {
        const page = must(await db.from("bulk_image_items")
          .select("id, batch_id, status, matched_pinhunt_id, match_method, confirmed_by, confirmed_at, original_path, original_sha256, original_filename, width, height, description")
          .in("status", CONFIRMED_STATES).order("created_at").order("id").range(from, from + 999), "bulk_image_items");
        items.push(...page);
        if (page.length < 1000) break;
      }
      const want = seller ? String(seller).toLowerCase() : null;
      const out = [];
      for (let i = 0; i < items.length; i += 100) {
        const chunk = items.slice(i, i + 100);
        const byId = new Map(chunk.map((it) => [it.id, it]));
        const photos = must(await db.from("seller_photos")
          .select("image_key, position, source_url, bulk_item_id, item:seller_items(*), seller:authorised_sellers!inner(platform, platform_username, display_name)")
          .in("bulk_item_id", chunk.map((it) => it.id)), "seller_photos");
        for (const { bulk_item_id: id, ...ph } of photos) {
          if (want && String(ph.seller?.platform_username ?? "").toLowerCase() !== want) continue;
          out.push({ ...ph, bulk_item: byId.get(id) });
        }
      }
      return out;
    },
    /** Staging pins by PinHunt id, with character and category names (for matcher-created pins). */
    async stagingPins(ids) {
      const out = new Map();
      for (let i = 0; i < ids.length; i += 100) {
        const rows = must(await db.from("pins")
          .select(`pinhunt_id, external_identifiers, ${NEW_PIN_FIELDS.join(", ")}, pin_characters(characters(name)), pin_categories(categories(name))`)
          .in("pinhunt_id", ids.slice(i, i + 100)), "pins");
        for (const r of rows) {
          out.set(r.pinhunt_id, {
            ...r,
            characters: (r.pin_characters ?? []).map((x) => x.characters?.name).filter(Boolean),
            categories: (r.pin_categories ?? []).map((x) => x.categories?.name).filter(Boolean),
          });
        }
      }
      return out;
    },
  };
  const download = async (p) => {
    const { data, error } = await db.storage.from(BULK_BUCKET).download(p);
    if (error) throw new Error("download failed");
    return Buffer.from(await data.arrayBuffer());
  };
  const writeFile = (name, bytes) => fs.writeFile(path.join(dir, name), bytes);
  const { manifest, stats } = await runExport({ db: repo, download, writeFile, seller: o.seller ?? null, log });
  await fs.writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  log(`export: ${JSON.stringify(stats)}`);
  log(`Saved to ${dir}. Next: check it against production (see the runbook).`);
}

// ── Production (check / import) ──────────────────────────────────────────────
function productionRepo(db) {
  return {
    async pinsByPinhuntId(ids) {
      const out = new Map();
      for (let i = 0; i < ids.length; i += 100) {
        for (const p of must(await db.from("pins").select("id,pinhunt_id,image_url").in("pinhunt_id", ids.slice(i, i + 100)), "pins")) out.set(p.pinhunt_id, p);
      }
      return out;
    },
    async sellersByUsername(platform, usernames) {
      const rows = must(await db.from("authorised_sellers").select("*").eq("platform", platform), "authorised_sellers");
      const want = new Set(usernames.map((u) => String(u).toLowerCase()));
      return new Map(rows.filter((r) => want.has(String(r.platform_username).toLowerCase())).map((r) => [String(r.platform_username).toLowerCase(), r]));
    },
    async promotedHashes(shas) {
      const out = new Set();
      for (let i = 0; i < shas.length; i += 100) {
        for (const r of must(await db.from("bulk_image_items").select("original_sha256").in("original_sha256", shas.slice(i, i + 100)), "bulk_image_items")) out.add(r.original_sha256);
      }
      return out;
    },
    async isAdmin(profileId) {
      const rows = must(await db.from("profiles").select("id,is_admin").eq("id", profileId).limit(1), "profiles");
      return !!rows[0]?.is_admin;
    },
    async sellerPhotosByKey(sellerId, keys) {
      const out = new Map();
      for (let i = 0; i < keys.length; i += 100) {
        for (const r of must(await db.from("seller_photos").select("image_key,bulk_item_id,status").eq("seller_id", sellerId).in("image_key", keys.slice(i, i + 100)), "seller_photos")) out.set(r.image_key, r);
      }
      return out;
    },
    /**
     * A matcher-created pin, from the manifest's newPin. Plain insert: if the
     * PinHunt id already exists in production it fails, and nothing is overwritten.
     */
    async createPin(n) {
      const id = randomUUID();
      const row = { id, pinhunt_id: n.pinhuntId, external_identifiers: n.external_identifiers ?? {}, catalogue_source: "pinhunt_import", is_user_submitted: false };
      for (const k of NEW_PIN_FIELDS) if (n[k] !== undefined) row[k] = n[k];
      must(await db.from("pins").insert([row]), "pins insert");
      try {
        for (const [names, table, junction, col] of [[n.characters, "characters", "pin_characters", "character_id"], [n.categories, "categories", "pin_categories", "category_id"]]) {
          if (!names?.length) continue;
          must(await db.from(table).upsert(names.map((name) => ({ name })), { onConflict: "name", ignoreDuplicates: true }), table);
          const ids = must(await db.from(table).select("id").in("name", names), table);
          if (ids.length) must(await db.from(junction).insert(ids.map((r) => ({ pin_id: id, [col]: r.id }))), junction);
        }
      } catch (e) {
        await this.deletePin(id).catch(() => {});
        throw e;
      }
      return id;
    },
    /** Undo of createPin: only a pin this run created (its uuid). */
    async deletePin(id) {
      must(await db.from("pin_characters").delete().eq("pin_id", id), "pin_characters delete");
      must(await db.from("pin_categories").delete().eq("pin_id", id), "pin_categories delete");
      must(await db.from("pins").delete().eq("id", id), "pins delete");
    },
    async createBatch(row) { must(await db.from("bulk_image_batches").insert(row), "bulk_image_batches"); },
    async insertItem(row) { must(await db.from("bulk_image_items").insert(row), "bulk_image_items"); },
    async deleteItem(id) { must(await db.from("bulk_image_items").delete().eq("id", id), "bulk_image_items delete"); },
    /** Insert-if-absent: an existing listing row is reused as it is, never overwritten. */
    async ensureListing(row) {
      const find = async () => must(await db.from("seller_items").select("id").eq("seller_id", row.seller_id).eq("source", row.source).eq("external_id", row.external_id).limit(1), "seller_items")[0]?.id;
      const existing = await find();
      if (existing) return { id: existing, created: false };
      const id = randomUUID();
      // ignoreDuplicates: if another writer got there first, theirs is kept and reused.
      must(await db.from("seller_items").upsert([{ ...row, id }], { onConflict: "seller_id,source,external_id", ignoreDuplicates: true }), "seller_items");
      const found = await find();
      if (!found) throw new Error("seller listing row not written");
      return { id: found, created: found === id };
    },
    async deleteListing(id) { must(await db.from("seller_items").delete().eq("id", id), "seller_items delete"); },
    /** Insert-if-absent; an existing row is usable only while it has no bulk item and hasn't moved past queued. */
    async ensurePhoto(row) {
      const find = async () => must(await db.from("seller_photos").select("id,bulk_item_id,status").eq("seller_id", row.seller_id).eq("image_key", row.image_key).limit(1), "seller_photos")[0];
      let existing = await find();
      let created = false;
      if (!existing) {
        const id = randomUUID();
        must(await db.from("seller_photos").upsert([{ ...row, id }], { onConflict: "seller_id,image_key", ignoreDuplicates: true }), "seller_photos");
        existing = await find();
        created = existing?.id === id;
      }
      if (!existing || existing.bulk_item_id || !["discovered", "stored", "queued"].includes(existing.status)) return null;
      return { id: existing.id, created };
    },
    async deletePhoto(id) { must(await db.from("seller_photos").delete().eq("id", id).is("bulk_item_id", null), "seller_photos delete"); },
    /** Fallback when a created photo row can't be deleted: take it out of the queue. */
    async retirePhoto(id) { must(await db.from("seller_photos").update({ status: "rejected", error: "promotion from staging failed" }).eq("id", id).is("bulk_item_id", null), "seller_photos retire"); },
    async deleteBatch(id) { must(await db.from("bulk_image_batches").delete().eq("id", id), "bulk_image_batches delete"); },
    /** Links the photo row to the new bulk item, only while it has none. */
    async linkPhoto(photoId, link) {
      const rows = must(await db.from("seller_photos").update({ ...link, status: "queued" }).eq("id", photoId).is("bulk_item_id", null).select("id"), "seller_photos link");
      return (rows?.length ?? 0) === 1;
    },
  };
}

function productionStorage(env, fetchImpl = fetch) {
  const base = String(env.SUPABASE_URL).replace(/\/$/, "");
  const headers = restHeaders(env.SUPABASE_SERVICE_ROLE_KEY);
  const objectUrl = (p) => `${base}/storage/v1/object/${BULK_BUCKET}/${p.split("/").map(encodeURIComponent).join("/")}`;
  return {
    async upload(p, bytes) {
      const res = await fetchImpl(objectUrl(p), { method: "POST", headers: { ...headers, "Content-Type": "image/jpeg", "x-upsert": "false" }, body: bytes, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`storage upload failed (${res.status})`);
    },
    async remove(p) {
      const res = await fetchImpl(`${base}/storage/v1/object/${BULK_BUCKET}`, { method: "DELETE", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: [p] }), signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`storage remove failed (${res.status})`);
    },
  };
}

async function inProduction(o, env, log, confirm) {
  const { ref } = assertProductionTarget(env, env.PRODUCTION_PROJECT_REF);
  const db = createRestClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  await assertProductionMarker(db);
  log("target confirmed: PRODUCTION (settings, address, database marker, no staging marker).");
  const dir = expand(o.in);
  const manifest = readManifest(await fs.readFile(path.join(dir, "manifest.json"), "utf8"));
  const repo = productionRepo(db);
  const { counts, plan } = await runCheck({ db: repo, manifest, readFile: (name) => fs.readFile(path.join(dir, name)) });
  log(`check (${manifest.rows.length} confirmed photos in the manifest): ${JSON.stringify(counts)}`);
  if (o.mode === "check" || !o.apply) {
    log(o.mode === "check" ? "check only: nothing written." : "dry run: nothing written. Add --apply to import.");
    return;
  }
  if (!counts.ready) { log("Nothing ready to import."); return; }
  if (!(await repo.isAdmin(o.confirmedBy))) throw new Error("--confirmed-by must be an admin profile in production. Nothing was changed.");
  await confirm(ref, `add ${counts.ready} confirmed seller photos to the Bulk Image Matcher${counts.readyNewPin ? `, creating ${counts.readyNewPin} new catalogue pin(s) for them first` : ""} (nothing is published)`);
  const stats = await runImport({ db: repo, storage: productionStorage(env), plan, confirmedBy: o.confirmedBy, log });
  log(`import: ${JSON.stringify({ batches: stats.batches, imported: stats.imported, pinsCreated: stats.pinsCreated, failed: stats.failed, skippedPhotoTaken: stats.skippedPhotoTaken, emptyBatchesRemoved: stats.emptyBatchesRemoved, undoFailed: stats.undoFailed })}`);
  if (stats.undoFailed) {
    // Ids and storage paths only: clean these up in production before publishing (runbook, "Rollback").
    const u = stats.undo;
    log(`WARNING: ${stats.undoFailed} clean-up step(s) failed.`);
    if (u.itemIds.length) log(`  bulk items not deleted: ${u.itemIds.join(", ")}`);
    if (u.storagePaths.length) log(`  ${BULK_BUCKET} objects not removed: ${u.storagePaths.join(", ")}`);
    if (u.listingIds.length) log(`  seller_items not deleted: ${u.listingIds.join(", ")}`);
    if (u.photoIds.length) log(`  seller_photos not deleted or retired: ${u.photoIds.join(", ")}`);
    if (u.batchIds.length) log(`  empty bulk batches not deleted: ${u.batchIds.join(", ")}`);
    if (u.pinIds.length) log(`  new pins not deleted (pins.id): ${u.pinIds.join(", ")}`);
    process.exitCode = 1;
  }
  log("Next: Admin → Bulk Image Matcher → the new \"promoted from staging\" batch. The photos are cleaned there; publish them from the Publish tab.");
}

export async function main(argv = process.argv.slice(2), env = process.env, { log = (m) => console.log(m), confirm = confirmWrite, createClient, exit } = {}) {
  const o = parseArgs(argv);
  // Paused with the matcher's bulk confirming (services/bulkImages/automation.ts): check and dry runs still work.
  if (o.apply && env.BULK_AUTOMATION_ENABLED !== "true") {
    throw new Error("importing is paused while seller additions are reviewed (9 Dec 2026). Set BULK_AUTOMATION_ENABLED=true in the production settings file to lift the pause.");
  }
  if (o.mode === "export") return exportFromStaging(o, env, log, { createClient, exit });
  return inProduction(o, env, log, confirm);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`promote-seller-matches: ${e.message}`); process.exit(1); });
}
