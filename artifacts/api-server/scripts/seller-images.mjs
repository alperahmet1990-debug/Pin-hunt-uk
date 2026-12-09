/**
 * Authorised seller images: acquire an authorised seller's photographs and
 * listing information into the private staging repository (migration 090),
 * then queue chosen batches into the existing Bulk Image Matcher.
 *
 * Run by the maintainer on their own machine, against STAGING, with their
 * own keys. Agents never run it: it calls eBay and a hosted database.
 * Every command is a dry run unless --apply is given.
 *
 *   probe            4 Browse calls, no downloads, no database: what is retrievable
 *   probe-soldgraph  reads Soldgraph's public API description (free): is there a seller filter?
 *   register         record the seller and their written permission
 *   status           what the repository holds for a seller
 *   discover         list active eBay listings (counts only until the eBay API-terms review is recorded)
 *   details          full gallery, description and item specifics (getItems, 20 per call),
 *                    listings with an unmatched photo first; those photos are matched again
 *   variations       multi-variation listings ("choose your pin"): one call per listing fetches every
 *                    pin with its own photos and keeps each as a listing of its own
 *   precheck         free catalogue check per listing (no AI/eBay/Pixian): pins that already have a photo are skipped later
 *   store-photos     download discovered eBay photos into the private bucket (needs the review)
 *   import-files     the seller's own photos (+ optional CSV manifest): the route that needs no eBay API
 *   queue            send N stored photos to the Bulk Image Matcher as one new batch
 *   drafts           possible new pins (no catalogue match, enough detail) → pin submissions for admin review
 *   sold-probe       1 Soldgraph page per country (dry run): how many sold listings, row field names
 *   sold-sync        the seller's sold listings of the last ~90 days (Soldgraph) → the same repository;
 *                    --mode backfill (resumable) | incremental; --all-enabled for the recurring sync
 *   sold-pilot       small backfill + precheck + photo resolution sample → pilot report (--out report.json)
 *
 * Usage (from artifacts/api-server, Node 22.18+):
 *   node --env-file=.env.staging scripts/seller-images.mjs probe --seller disneypinlocators23 [--out probe.json]
 *   node --env-file=.env.staging scripts/seller-images.mjs queue --seller disneypinlocators23 --limit 50 [--apply]
 *   details, store-photos and queue take --only missing_image (or any precheck results, comma-separated)
 *   queue also takes --since <time> and --source <seller_upload|ebay_active>: only photos added since then, from that kind of listing
 *   to work through the strong matches whose pin has no catalogue photo first.
 *
 * See scripts/SELLER-IMAGES.md for the full walkthrough.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import sharp from "sharp";
import { requireStaging } from "./lib/staging-guard.mjs";
import { loadMarketRefresh } from "./lib/market-refresh-loader.mjs";
import { DEFAULT_SOLD_COUNTRIES, assertSoldEligible, parseCountries, runSoldPilot, runSoldSync, soldSyncEnabled } from "./lib/seller-sold.mjs";
import { redact } from "./lib/catalogue-image-clean.mjs";
import {
  ATTRIBUTE_KEYS, DEFAULT_CATEGORY, characterLexicon, createEbayClient, parseArgs, parseCsv, runDetails, runDiscover, runImportFiles, runVariations,
  runDrafts, runPrecheck, runProbe, runQueue, runReextract, runStorePhotos, soldgraphSellerSupport,
} from "./lib/seller-images.mjs";

const ARCHIVE_BUCKET = "seller-archive";
const BULK_BUCKET = "bulk-image-matcher";
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const IMAGE_FILE = /\.(jpe?g|png|webp)$/i;

const SECRETS = [process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.EBAY_CLIENT_ID, process.env.EBAY_CLIENT_SECRET, process.env.SOLDGRAPH_API_KEY];
const API_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SOLD_COMMANDS = new Set(["sold-probe", "sold-sync", "sold-pilot"]);
const log = (msg) => console.log(redact(String(msg), SECRETS));
const fail = (msg) => {
  console.error(redact(String(msg), SECRETS));
  process.exit(1);
};
const show = (label, value) => log(`${label}\n${JSON.stringify(value, null, 2)}`);

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (err) {
  fail(`${err.message}\nSee the header of scripts/seller-images.mjs for usage.`);
}

const must = ({ data, error }, what) => {
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
};

/** Staging only: the guard refuses production before any client exists. */
async function connect() {
  const target = await requireStaging();
  return createClient(target.url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
}

function ebay(maxCalls) {
  return createEbayClient({
    clientId: process.env.EBAY_CLIENT_ID,
    clientSecret: process.env.EBAY_CLIENT_SECRET,
    sandbox: process.env.EBAY_ENVIRONMENT === "sandbox",
    maxCalls,
    log,
  });
}

/** A photo from eBay's picture server (i.ebayimg.com only), size-capped. */
async function fetchImage(url) {
  const u = new URL(url);
  if (u.protocol !== "https:" || !/(^|\.)ebayimg\.com$/i.test(u.hostname)) throw new Error(`refusing non-eBay image host ${u.hostname}`);
  const res = await fetch(u, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`image download failed (HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_IMAGE_BYTES) throw new Error("image too large");
  await new Promise((r) => setTimeout(r, 250)); // polite pacing
  return buf;
}

let lexiconPromise = null;
let limitedSearchMissing = false;

const isMissingFunction = (e) => e?.code === "PGRST202" || /could not find the function/i.test(e?.message ?? "");

/**
 * Word search with the status filter and the limit inside the query
 * (search_catalogue_pins_limited, migration 101), so the database stops once it
 * has enough rows. search_catalogue_pins (076) builds every matching pin first,
 * which made broad words read thousands of rows per call. Until 101 is applied
 * it falls back to 076, as before. Returns { data, error } like a query.
 */
async function catalogueWordSearch(db, tokens, cols, limit, activeOnly) {
  if (!limitedSearchMissing) {
    const res = await db.rpc("search_catalogue_pins_limited", { p_tokens: tokens, p_limit: limit, p_active_only: activeOnly }).select(cols);
    if (!res.error || !isMissingFunction(res.error)) return res;
    limitedSearchMissing = true;
  }
  let q = db.rpc("search_catalogue_pins", { p_tokens: tokens, p_character: null }).select(cols);
  if (activeOnly) q = q.eq("status", "active");
  return await q.limit(limit);
}

function repo(db) {
  return {
    async upsertItem(row) {
      const existing = must(await db.from("seller_items").select("id, details_fetched_at")
        .eq("seller_id", row.seller_id).eq("source", row.source).eq("external_id", row.external_id).maybeSingle(), "seller_items");
      if (existing) {
        // A re-discovery never replaces attributes that details already extracted.
        const patch = { ...row, last_seen_at: new Date().toISOString() };
        if (existing.details_fetched_at && row.source === "ebay_active") for (const k of ATTRIBUTE_KEYS) delete patch[k];
        must(await db.from("seller_items").update(patch).eq("id", existing.id), "seller_items update");
        return { created: false, itemId: existing.id };
      }
      const inserted = must(await db.from("seller_items").insert(row).select("id").single(), "seller_items insert");
      return { created: true, itemId: inserted.id };
    },
    /**
     * Save one page of listings in a few requests. Returns external_id → { itemId, created }.
     * A listing that details already filled keeps its extracted attributes.
     */
    async upsertItems(rows) {
      if (!rows.length) return new Map();
      const { seller_id, source } = rows[0];
      const ids = rows.map((r) => r.external_id);
      const existing = must(await db.from("seller_items").select("id, external_id, details_fetched_at")
        .eq("seller_id", seller_id).eq("source", source).in("external_id", ids), "seller_items");
      const byId = new Map(existing.map((e) => [e.external_id, e]));
      const now = new Date().toISOString();
      const detailed = [];
      const plain = [];
      for (const r of rows) {
        const e = byId.get(r.external_id);
        if (e?.details_fetched_at) {
          const patch = { ...r, last_seen_at: now };
          for (const k of ATTRIBUTE_KEYS) delete patch[k];
          detailed.push(patch);
        } else plain.push({ ...r, last_seen_at: now }); // same keys on every row of a bulk upsert
      }
      const out = new Map();
      for (const group of [plain, detailed]) {
        if (!group.length) continue;
        const saved = must(await db.from("seller_items")
          .upsert(group, { onConflict: "seller_id,source,external_id" }).select("id, external_id"), "seller_items upsert");
        for (const row of saved) out.set(row.external_id, { itemId: row.id, created: !byId.has(row.external_id) });
      }
      return out;
    },
    // ── Sold listings (Soldgraph, migration 093) ──────────────────────────────
    /** The seller's items with these plain eBay item numbers, any source: item number → row. */
    async itemsByEbayNumber(sellerId, numbers) {
      const out = new Map();
      for (let i = 0; i < numbers.length; i += 100) {
        const rows = must(await db.from("seller_items").select("id, source, ebay_item_id, ended_at, sold_at, provenance")
          .eq("seller_id", sellerId).in("ebay_item_id", numbers.slice(i, i + 100)), "seller_items");
        // An active-listing row wins over a sold one for the same item.
        for (const r of rows) if (!out.has(r.ebay_item_id) || r.source === "ebay_active") out.set(r.ebay_item_id, r);
      }
      return out;
    },
    async knownImageKeys(sellerId, keys) {
      const out = new Set();
      for (let i = 0; i < keys.length; i += 100) {
        const rows = must(await db.from("seller_photos").select("image_key").eq("seller_id", sellerId).in("image_key", keys.slice(i, i + 100)), "seller_photos");
        for (const r of rows) out.add(r.image_key);
      }
      return out;
    },
    /** New sold listings. Returns item number → seller_items id. */
    async insertSoldItems(rows) {
      if (!rows.length) return new Map();
      const now = new Date().toISOString();
      const saved = must(await db.from("seller_items")
        .upsert(rows.map((r) => ({ ...r, last_seen_at: now })), { onConflict: "seller_id,source,external_id" }).select("id, external_id"), "seller_items upsert");
      return new Map(saved.map((r) => [r.external_id, r.id]));
    },
    async saveSoldState(sellerId, state) {
      must(await db.from("authorised_sellers").update({ sold_sync_state: state }).eq("id", sellerId), "authorised_sellers sold_sync_state");
    },
    /** Catalogue-check counts for sold listings this run touched. */
    async soldItemChecks(sellerId, since) {
      const rows = must(await db.from("seller_items").select("catalogue_check")
        .eq("seller_id", sellerId).not("sold_at", "is", null).gte("updated_at", since).limit(20_000), "seller_items");
      const out = { checked: 0 };
      for (const r of rows) {
        out[r.catalogue_check] = (out[r.catalogue_check] ?? 0) + 1;
        if (r.catalogue_check !== "unchecked") out.checked++;
      }
      return out;
    },
    async soldPhotoUrls(sellerId, since, limit) {
      const rows = must(await db.from("seller_photos").select("source_url, seller_items!inner(sold_at)")
        .eq("seller_id", sellerId).gte("created_at", since).not("seller_items.sold_at", "is", null).limit(limit), "seller_photos");
      return rows.map((r) => r.source_url).filter(Boolean);
    },
    async itemsBelowExtractor(sellerId, version, limit) {
      return must(await db.from("seller_items").select("id, title, item_specifics, description_text")
        .eq("seller_id", sellerId).lt("extractor_version", version).order("created_at", { ascending: true }).limit(limit), "seller_items");
    },
    async updateItem(id, patch) {
      must(await db.from("seller_items").update(patch).eq("id", id), "seller_items update");
    },
    async addPhotos(rows) {
      if (!rows.length) return 0;
      const data = must(await db.from("seller_photos").upsert(rows, { onConflict: "seller_id,image_key", ignoreDuplicates: true }).select("id"), "seller_photos");
      return data?.length ?? 0;
    },
    async addPhotosReturning(rows) {
      must(await db.from("seller_photos").upsert(rows, { onConflict: "seller_id,image_key", ignoreDuplicates: true }), "seller_photos");
      return must(await db.from("seller_photos").select("id, status, position, image_key")
        .eq("seller_id", rows[0].seller_id).in("image_key", rows.map((r) => r.image_key)), "seller_photos");
    },
    /** The seller's stored entries of multi-variation listings (Browse id v1|<listing>|<variation>, variation ≠ 0). */
    async variationEntries(sellerId) {
      const out = [];
      for (let from = 0; ; from += 1000) {
        const rows = must(await db.from("seller_items").select("id, external_id")
          .eq("seller_id", sellerId).eq("source", "ebay_active").eq("listing_state", "active")
          .like("external_id", "v1|%").not("external_id", "like", "%|0")
          .order("created_at", { ascending: true }).range(from, from + 999), "seller_items");
        out.push(...(rows ?? []));
        if ((rows ?? []).length < 1000) return out;
      }
    },
    /** The search entry's group shots (not one pin's photos): set aside unless already queued. */
    async setAsideGroupPhotos(itemId, keepKeys) {
      let q = db.from("seller_photos").update({ status: "rejected", error: "Multi-variation listing: a photo of the whole listing, not one pin (see `variations`)." })
        .eq("item_id", itemId).in("status", ["discovered", "stored"]);
      if (keepKeys.length) q = q.not("image_key", "in", `(${keepKeys.map((k) => `"${k}"`).join(",")})`);
      return (must(await q.select("id"), "seller_photos update") ?? []).length;
    },
    async updatePhoto(id, patch) {
      must(await db.from("seller_photos").update(patch).eq("id", id), "seller_photos update");
    },
    async itemsNeedingDetails(sellerId, limit, { includeImaged = false, includeNonPins = false, only = null } = {}) {
      // Listings the precheck set aside cost no getItem calls.
      const skip = [...(includeImaged ? [] : ["has_image"]), ...(includeNonPins ? [] : ["not_a_pin"])];
      const base = () => {
        let q = db.from("seller_items").select("id, external_id, title, category, catalogue_check")
          .eq("seller_id", sellerId).eq("source", "ebay_active").is("details_fetched_at", null);
        if (skip.length) q = q.not("catalogue_check", "in", `(${skip.join(",")})`);
        if (only?.length) q = q.in("catalogue_check", only);
        return q;
      };
      // In DETAILS_PRIORITY order (lib/seller-images.mjs).
      const out = [];
      const seen = new Set();
      const add = (rows, priority) => {
        for (const r of rows ?? []) {
          if (out.length >= limit || seen.has(r.id)) continue;
          seen.add(r.id);
          out.push({ ...r, priority });
        }
      };
      // 1. Listings with a queued photo the matcher couldn't place.
      const unmatched = new Set();
      for (let from = 0; ; from += 1000) {
        const rows = must(await db.from("seller_photos").select("item_id, bulk_image_items!inner(status)")
          .eq("seller_id", sellerId).not("bulk_item_id", "is", null).eq("bulk_image_items.status", "unmatched")
          .order("id", { ascending: true }).range(from, from + 999), "seller_photos");
        for (const r of rows ?? []) unmatched.add(r.item_id);
        if ((rows ?? []).length < 1000) break;
      }
      const ids = [...unmatched];
      for (let i = 0; i < ids.length && out.length < limit; i += 200) {
        add(must(await base().in("id", ids.slice(i, i + 200)).order("created_at", { ascending: true }).limit(limit), "seller_items"), "unmatched");
      }
      // 2. Titles that gave no year or no edition; 3. the rest.
      if (out.length < limit) add(must(await base().or("release_year.is.null,edition_type.is.null").order("created_at", { ascending: true }).limit(limit), "seller_items"), "no_year_or_edition");
      if (out.length < limit) add(must(await base().not("release_year", "is", null).not("edition_type", "is", null).order("created_at", { ascending: true }).limit(limit), "seller_items"), "rest");
      return out;
    },
    /**
     * After a listing's details arrived: its photos the matcher left
     * "unmatched" go back to "uploaded" with a hint built from the fresh
     * details (makeHint), so the next matcher run tries them again. Only
     * unmatched photos: nothing suggested, confirmed or published changes.
     */
    async rematchUnmatched(itemId, makeHint) {
      const item = must(await db.from("seller_items")
        .select("title, pin_name, characters, franchise, release_year, edition_size, release_location, set_name, series")
        .eq("id", itemId).single(), "seller_items");
      const photos = must(await db.from("seller_photos").select("bulk_item_id").eq("item_id", itemId).not("bulk_item_id", "is", null), "seller_photos");
      const bulkIds = [...new Set((photos ?? []).map((p) => p.bulk_item_id))];
      if (!bulkIds.length) return 0;
      const rows = must(await db.from("bulk_image_items").select("id, description").in("id", bulkIds).eq("status", "unmatched"), "bulk_image_items");
      let n = 0;
      for (const b of rows ?? []) {
        const description = { ...(b.description ?? {}), hint: makeHint(b.description?.hint, item) };
        const done = must(await db.from("bulk_image_items").update({ status: "uploaded", match_attempts: 0, description })
          .eq("id", b.id).eq("status", "unmatched").select("id"), "bulk_image_items update");
        n += (done ?? []).length;
      }
      return n;
    },
    async photosToStore(sellerId, positions, limit, skip = {}) {
      return must(await skipPrechecked(db.from("seller_photos").select("id, source_url, position, item:seller_items!inner(title, category, catalogue_check)")
        .eq("seller_id", sellerId).eq("status", "discovered").in("position", positions).not("source_url", "is", null), skip)
        .order("created_at", { ascending: true }).limit(limit), "seller_photos");
    },
    async itemsToPrecheck(sellerId, limit, recheckBefore, runStarted = null) {
      let q = db.from("seller_items")
        .select("id, external_id, title, category, pin_name, characters, edition_size, release_year, catalogue_check, catalogue_candidates")
        .eq("seller_id", sellerId);
      q = recheckBefore
        ? q.or(`catalogue_checked_at.is.null,catalogue_checked_at.lt.${recheckBefore}`)
        : q.eq("catalogue_check", "unchecked");
      // Not one this run already tried (a failed check stays "unchecked" for the next run),
      // nor, with --retry-after-days, one tried within those days (runPrecheck moves runStarted back).
      if (runStarted && !recheckBefore) q = q.or(`catalogue_checked_at.is.null,catalogue_checked_at.lt.${runStarted}`);
      return must(await q.order("created_at", { ascending: true }).limit(limit), "seller_items");
    },
    /** The catalogue's own text search (migrations 076/101); service role sees every pin. PinHunt ids and image presence only. */
    async searchCatalogue(tokens, limit) {
      return must(await catalogueWordSearch(db, tokens, "pinhunt_id, image_url, release_year, limited_edition_size", limit, false), "search_catalogue_pins");
    },
    async knownHashes(sellerId) {
      const out = [];
      for (let from = 0; ; from += 1000) {
        const page = must(await db.from("seller_photos").select("id, sha256, dhash")
          .eq("seller_id", sellerId).in("status", ["stored", "queued"]).range(from, from + 999), "seller_photos");
        out.push(...page);
        if (page.length < 1000) return out;
      }
    },
    async photosToQueue(sellerId, positions, limit, set, skip = {}) {
      const { since = null, source = null } = skip;
      let q = skipPrechecked(db.from("seller_photos")
        .select("id, sha256, storage_path, position, item:seller_items!inner(id, source, external_id, title, category, item_specifics, description_text, extractor_version, characters, pin_name, franchise, edition_size, release_year, release_location, set_name, series, catalogue_check, catalogue_candidates)")
        .eq("seller_id", sellerId).eq("status", "stored").in("position", positions), skip)
        .order("created_at", { ascending: true }).limit(limit);
      // --since / --source: only photos added since then, from that kind of listing (the drop folder's own imports).
      if (since) q = q.gte("created_at", since);
      if (source) q = q.eq("seller_items.source", source);
      if (set) q = q.or(`set_name.ilike.%${set.replace(/[%,()]/g, " ")}%,series.ilike.%${set.replace(/[%,()]/g, " ")}%`, { referencedTable: "seller_items" });
      return must(await q, "seller_photos");
    },
    /**
     * Catalogue pins for the listing-first match (prematchItem): by LE size, or
     * by words through the indexed catalogue search (migration 076's
     * search_catalogue_pins: every word must appear in a catalogue field).
     */
    /** Every character name in the catalogue, as a word set for the listing-first match (loaded once per run). */
    characterLexicon() {
      lexiconPromise ??= (async () => {
        const names = [];
        for (let from = 0; ; from += 1000) {
          const page = must(await db.from("characters").select("name").order("name").range(from, from + 999), "characters");
          names.push(...page.map((r) => r.name));
          if (page.length < 1000) break;
        }
        return characterLexicon(names);
      })();
      return lexiconPromise;
    },
    async queryPins({ editionSize, years, words }) {
      const cols = "pinhunt_id, title, collection, brand, origin, main_character, all_characters, release_year, limited_edition_size, image_url, status";
      const safe = (words ?? []).filter((w) => /^[a-z0-9]+$/.test(w));
      let q;
      let res;
      if (editionSize || years) {
        // Filtered by LE size and/or year IN the query (the pins table, not the
        // search function, which builds every word match before any filter and
        // timed out on broad words). Each word must appear in a name field.
        q = db.from("pins").select(cols).eq("status", "active");
        if (editionSize) q = q.eq("limited_edition_size", editionSize);
        if (years) q = q.gte("release_year", years[0]).lte("release_year", years[1]);
        for (const w of safe) q = q.or(`title.ilike.*${w}*,collection.ilike.*${w}*,main_character.ilike.*${w}*,all_characters.ilike.*${w}*`);
      } else {
        // Words only: the indexed catalogue search (migration 076), and only
        // with words long enough for its trigram index; broad short words would time out.
        // null = search skipped (not "nothing found"): prematchItem won't call the listing a new pin.
        if (!safe.length || safe.length < (words ?? []).length || safe.some((w) => w.length < 4)) return null;
        res = await catalogueWordSearch(db, safe, cols, 300, true);
      }
      const { data, error } = res ?? await q.limit(300);
      // A failed query must not look like "nothing found": prematchItem marks the listing unchecked.
      if (error) throw new Error(`catalogue query failed: ${error.message}`);
      return data ?? [];
    },
    /**
     * Whether a profile is an admin (profiles.is_admin, read with the service
     * client). The only gate on `drafts --submitted-by`: drafts are submitted
     * in that profile's name.
     */
    async isAdminProfile(profileId) {
      const { data, error } = await db.from("profiles").select("is_admin").eq("id", profileId).maybeSingle();
      if (error) throw new Error(`profiles: ${error.message}`);
      return data?.is_admin === true;
    },
    /** Possible-new-pin listings with their photos, minus those already drafted (pin_submissions.seller_item_id, 092). */
    async itemsForDrafts(sellerId, limit) {
      const items = must(await db.from("seller_items")
        .select("id, external_id, title, category, pin_name, characters, franchise, release_year, edition_type, edition_size, manufacturer, release_location, series, set_name, catalogue_check, photos:seller_photos(id, storage_path, position, status)")
        .eq("seller_id", sellerId).eq("catalogue_check", "possible_new_pin")
        .order("created_at", { ascending: true }).limit(Math.min(limit * 2, 2000)), "seller_items");
      if (!items.length) return [];
      const done = new Set();
      for (let i = 0; i < items.length; i += 200) {
        const ids = items.slice(i, i + 200).map((r) => r.id);
        const rows = must(await db.from("pin_submissions").select("seller_item_id").in("seller_item_id", ids), "pin_submissions (needs migration 092)");
        for (const r of rows) done.add(r.seller_item_id);
      }
      return items.filter((r) => !done.has(r.id)).slice(0, limit);
    },
    async uploadSubmissionPhoto(storagePath, buffer) {
      const { error } = await db.storage.from("pin-submissions").upload(storagePath, buffer, { contentType: "image/jpeg", upsert: true });
      if (error) throw new Error(`upload ${storagePath}: ${error.message}`);
    },
    async insertSubmission(row) {
      must(await db.from("pin_submissions").insert(row).select("id").single(), "pin_submissions");
    },
    async downloadPhoto(storagePath) {
      const { data, error } = await db.storage.from(ARCHIVE_BUCKET).download(storagePath);
      if (error || !data) throw new Error(`download ${storagePath}: ${error?.message ?? "no data"}`);
      return Buffer.from(await data.arrayBuffer());
    },
  };
}

/**
 * Leave out listings the catalogue pre-check set aside, in the query itself so
 * they don't use up --limit. Same embedded-filter form as queue's --set filter;
 * runStorePhotos/runQueue check again in code.
 */
function skipPrechecked(q, { includeImaged = false, includeNonPins = false, only = null } = {}) {
  const skip = [...(includeImaged ? [] : ["has_image"]), ...(includeNonPins ? [] : ["not_a_pin"])];
  if (skip.length) q = q.not("seller_items.catalogue_check", "in", `(${skip.join(",")})`);
  // --only: just these precheck results (e.g. missing_image, the strong matches with no catalogue photo).
  return only?.length ? q.in("seller_items.catalogue_check", only) : q;
}

function bulkMatcher(db) {
  return {
    async existingHashes(hashes) {
      if (!hashes.length) return new Set();
      const rows = must(await db.from("bulk_image_items").select("original_sha256").in("original_sha256", hashes), "bulk_image_items");
      return new Set(rows.map((r) => r.original_sha256));
    },
    async createBatch(batch) {
      return must(await db.from("bulk_image_batches").insert(batch).select("id").single(), "bulk_image_batches").id;
    },
    async addItem(batchId, row, bytes) {
      const id = randomUUID();
      const originalPath = `${batchId}/${id}/original.jpg`;
      const up = await db.storage.from(BULK_BUCKET).upload(originalPath, bytes, { contentType: "image/jpeg", upsert: false });
      if (up.error) throw new Error(`bulk upload: ${up.error.message}`);
      must(await db.from("bulk_image_items").insert({ id, batch_id: batchId, original_path: originalPath, ...row }), "bulk_image_items");
      return id;
    },
  };
}

async function loadSeller(db, username = opts.seller) {
  return must(await db.from("authorised_sellers").select("*")
    .eq("platform", opts.platform ?? "ebay").ilike("platform_username", username.replace(/[%_]/g, "\\$&")).maybeSingle(), "authorised_sellers");
}

/** Soldgraph client on the seller-images ledger (0 budget until provider_budgets has a row). */
async function soldClient(db) {
  if (!soldSyncEnabled()) fail("Sold-listing sync is off. Both SOLDGRAPH_ENABLED=true and SELLER_SOLD_SYNC_ENABLED=true are needed (kill switches).");
  const mod = await loadMarketRefresh(path.join(API_ROOT, "src/services/soldgraph/seller-sold-entry.ts"));
  return mod.createSellerSoldClient(db, { ratePerMinute: opts.rate ?? 30 });
}

async function soldCommand(db) {
  let countries;
  try { countries = opts.countries ? parseCountries(opts.countries) : DEFAULT_SOLD_COUNTRIES; } catch (err) { fail(err.message); }
  if (opts.command === "sold-sync" && opts.allEnabled) {
    const sellers = must(await db.from("authorised_sellers").select("*")
      .eq("platform", "ebay").eq("status", "active").eq("sold_sync_enabled", true).order("platform_username"), "authorised_sellers");
    if (!sellers.length) return log("No sellers have sold_sync_enabled = true.");
    const client = await soldClient(db);
    let left = opts.maxCredits;
    for (const s of sellers) {
      if (left <= 0) { log(`Credit cap reached before ${s.platform_username}.`); break; }
      try { assertSoldEligible(s, { apply: opts.apply }); } catch (err) { log(`Skipping ${s.platform_username}: ${err.message}`); continue; }
      const stats = await runSoldSync({ client, db: repo(db), seller: s, countries, mode: opts.mode ?? "incremental", maxCredits: left, maxPagesPerCountry: opts.maxPages, apply: opts.apply, log });
      left -= stats.creditsUsed;
      show(`sold-sync ${s.platform_username}:`, { ...stats, state: undefined });
      if (stats.stoppedBy && stats.stoppedBy !== "credit_cap") break;
    }
    return;
  }
  const seller = await loadSeller(db);
  if (!seller) fail(`Seller "${opts.seller}" is not registered. Run register first.`);
  const client = await soldClient(db);
  if (!opts.apply || opts.command === "sold-probe") log("Note: dry runs still call Soldgraph and are billed (1 credit per page) to the soldgraph_seller_images budget. Nothing is written.");
  if (opts.command === "sold-probe") {
    // Always the first page of each country: ignore any saved backfill position.
    const stats = await runSoldSync({ client, db: repo(db), seller: { ...seller, sold_sync_state: {} }, countries, mode: "backfill", maxCredits: countries.length, maxPagesPerCountry: 1, apply: false, log });
    show("sold-probe (dry run, 1 page per country, nothing stored):", { ...stats, state: undefined });
    return;
  }
  if (opts.command === "sold-sync") {
    const stats = await runSoldSync({ client, db: repo(db), seller, countries, mode: opts.mode ?? "incremental", maxCredits: opts.maxCredits, maxPagesPerCountry: opts.maxPages, apply: opts.apply, log });
    show("sold-sync:", { ...stats, state: undefined });
    log(opts.apply ? "Next: precheck, then store-photos and queue as for active listings." : "(dry run: nothing was written. Add --apply to write.)");
    return;
  }
  // sold-pilot: writes to the staging repository only; no AI, no Pixian, nothing published.
  const report = await runSoldPilot({
    client, db: repo(db), seller, countries, maxCredits: opts.maxCredits, maxPagesPerCountry: opts.maxPages ?? 2, sample: opts.sample ?? 10,
    precheck: () => runPrecheck({ db: repo(db), seller, limit: 5000, recheck: false, apply: true, log }),
    fetchImage, sharp, log,
  });
  // Error text from upstream can end up in the report: redact before it reaches disk.
  if (opts.out) await fs.writeFile(opts.out, redact(JSON.stringify(report, null, 2), SECRETS) + "\n");
  show("sold-pilot report:", { ...report, sync: undefined });
}

async function listFiles(dir) {
  const out = [];
  async function walk(rel) {
    for (const e of await fs.readdir(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else if (IMAGE_FILE.test(e.name)) out.push(r);
    }
  }
  await walk("");
  return out.sort();
}

async function main() {
  const marketplace = opts.marketplace ?? "EBAY_GB";
  const categories = opts.categories ?? [DEFAULT_CATEGORY];
  const dryNote = opts.apply ? "" : "\n(dry run: nothing was written. Add --apply to write.)";

  if (opts.command === "probe") {
    const report = await runProbe({
      ebay: ebay(4), seller: opts.seller, categoryId: categories[0],
      marketplaces: opts.marketplace ? [opts.marketplace, opts.marketplace === "EBAY_US" ? "EBAY_GB" : "EBAY_US"] : ["EBAY_GB", "EBAY_US"],
    });
    if (opts.out) await fs.writeFile(opts.out, JSON.stringify(report, null, 2) + "\n");
    show("probe report (no photos downloaded, nothing stored):", report);
    log(report.username.verified
      ? `Username: ${report.username.exactUsername} (verified). ${report.username.note}`
      : `Username NOT verified: ${report.username.note}`);
    return;
  }

  if (opts.command === "probe-soldgraph") {
    const res = await fetch("https://soldgraph.com/openapi.json", { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) fail(`Could not read Soldgraph's API description (HTTP ${res.status}). Check https://soldgraph.com/docs by hand.`);
    const support = soldgraphSellerSupport(await res.json());
    show(support.sellerFilterSupported
      ? "Soldgraph lists a seller-like parameter. Check it in the docs before any paid call:"
      : "Soldgraph has no seller filter on its eBay routes. Seller-specific sold history isn't retrievable there (no keyword workaround is built):", support);
    return;
  }

  const db = await connect();

  if (opts.command === "register") {
    const existing = await loadSeller(db);
    const row = {
      platform: opts.platform ?? "ebay",
      platform_username: opts.seller,
      marketplace: opts.platform === "direct" ? null : marketplace,
      display_name: opts.displayName,
      permission_evidence: opts.evidence,
      permission_granted_at: opts.granted ?? null,
      allow_public_display: !!opts.publicDisplay,
      allow_modification: !!opts.allowModification,
    };
    show(existing ? "Seller already registered (unchanged):" : "Would register:", existing ?? row);
    if (opts.apply && !existing) show("Registered:", must(await db.from("authorised_sellers").insert(row).select("*").single(), "authorised_sellers"));
    else log(dryNote);
    return;
  }

  if (SOLD_COMMANDS.has(opts.command)) return soldCommand(db);

  const seller = await loadSeller(db);
  if (!seller) fail(`Seller "${opts.seller}" is not registered. Run register first.`);

  switch (opts.command) {
    case "status": {
      const count = async (table, f = (q) => q) => (await f(db.from(table).select("id", { count: "exact", head: true }).eq("seller_id", seller.id))).count ?? 0;
      const byStatus = {};
      for (const s of ["discovered", "stored", "duplicate", "queued", "rejected"]) byStatus[s] = await count("seller_photos", (q) => q.eq("status", s));
      const catalogueCheck = {};
      for (const c of ["unchecked", "missing_image", "possible_new_pin", "ambiguous", "has_image", "not_a_pin"]) catalogueCheck[c] = await count("seller_items", (q) => q.eq("catalogue_check", c));
      show(`${seller.display_name} (${seller.status}; eBay API storage ${seller.ebay_api_storage_cleared ? "cleared" : "NOT cleared"})`, {
        items: await count("seller_items"),
        itemsWithDetails: await count("seller_items", (q) => q.not("details_fetched_at", "is", null)),
        catalogueCheck,
        photos: byStatus,
      });
      return;
    }
    case "discover": {
      const stats = await runDiscover({ ebay: ebay(opts.maxCalls ?? 60), db: repo(db), seller, marketplace, categories, apply: opts.apply, log });
      show("discover:", stats);
      if (!stats.kept) log("Counted only. Nothing from eBay was kept." + (opts.apply ? "" : dryNote));
      return;
    }
    case "details":
      show("details:", await runDetails({
        ebay: ebay(opts.maxCalls ?? 50), db: repo(db), seller, marketplace, apply: opts.apply, limit: opts.limit,
        includeImaged: !!opts.includeImaged, only: opts.only ?? null, includeNonPins: opts.includeNonPins, log,
      }));
      log(dryNote);
      return;
    case "variations":
      show("variations:", await runVariations({ ebay: ebay(opts.maxCalls ?? 50), db: repo(db), seller, marketplace, apply: opts.apply, limit: opts.limit, log }));
      log(dryNote);
      return;
    case "precheck":
      show("precheck (catalogue search only: no AI, eBay or Pixian calls):", await runPrecheck({ db: repo(db), seller, limit: opts.limit, recheck: !!opts.recheck, retryAfterDays: opts.retryAfterDays ?? 0, apply: opts.apply, log }));
      log(dryNote);
      return;
    case "store-photos":
      show("store-photos:", await runStorePhotos({
        db: repo(db), sharp, fetchImage, seller, positions: opts.positions, limit: opts.limit,
        includeNonPins: opts.includeNonPins, includeImaged: !!opts.includeImaged, only: opts.only ?? null, apply: opts.apply, log,
        storage: { upload: async (p, bytes, type) => { const r = await db.storage.from(ARCHIVE_BUCKET).upload(p, bytes, { contentType: type, upsert: true }); if (r.error) throw new Error(r.error.message); } },
      }));
      log(dryNote);
      return;
    case "import-files": {
      const dir = path.resolve(opts.dir);
      const files = await listFiles(dir);
      const manifestRows = opts.manifest ? parseCsv(await fs.readFile(path.resolve(opts.manifest), "utf8")) : [];
      const readFile = async (rel) => {
        const full = path.resolve(dir, rel);
        if (!full.startsWith(dir + path.sep)) throw new Error("refusing path outside --dir");
        const buf = await fs.readFile(full);
        if (buf.length > MAX_IMAGE_BYTES) throw new Error("file too large");
        return buf;
      };
      show("import-files:", await runImportFiles({
        db: repo(db), sharp, seller, files, readFile, manifestRows, apply: opts.apply,
        storage: { upload: async (p, bytes, type) => { const r = await db.storage.from(ARCHIVE_BUCKET).upload(p, bytes, { contentType: type, upsert: true }); if (r.error) throw new Error(r.error.message); } },
      }));
      log(dryNote);
      return;
    }
    case "reextract":
      show("reextract:", await runReextract({ db: repo(db), seller, apply: opts.apply, log }));
      log(dryNote);
      return;
    case "drafts": {
      const stats = await runDrafts({ db: repo(db), sharp, seller, submittedBy: opts.submittedBy, limit: opts.limit ?? 50, apply: opts.apply });
      show("drafts:", stats);
      if (opts.apply && stats.drafted) log(`Review them in Admin → Pin submissions. Nothing is in the catalogue until you approve one.`);
      log(dryNote);
      return;
    }
    case "queue": {
      const stats = await runQueue({
        db: repo(db), bulk: bulkMatcher(db), sharp, seller, positions: opts.positions, limit: opts.limit,
        set: opts.set, includeLots: opts.includeLots, includeNonPins: opts.includeNonPins, includeImaged: !!opts.includeImaged, only: opts.only ?? null,
        since: opts.since ?? null, source: opts.source ?? null, apply: opts.apply,
      });
      if (stats.notPrechecked) log(`${stats.notPrechecked} of these listings haven't been through precheck, so pins that already have a photo may still be matched. Run precheck first to save AI calls.`);
      show("queue:", stats);
      if (stats.batchId) log(`Open Admin → Bulk Image Matcher → "${seller.display_name}" batch to start matching. Nothing is published without review.`);
      log(dryNote);
      return;
    }
  }
}

main().catch((err) => fail(`Failed: ${err.message}`));
