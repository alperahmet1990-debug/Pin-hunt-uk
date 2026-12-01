/**
 * Authorised seller sold-listing history from Soldgraph (/v1/ebay/sold with
 * seller=<username>), migration 093. Pure logic and the sync/pilot runs; the
 * database, the Soldgraph client and the image fetcher are passed in (see
 * scripts/seller-images.mjs), so everything here is testable offline.
 *
 * Sold listings land in the same repository as active ones (seller_items with
 * source 'ebay_ended', seller_photos), and from there the existing
 * precheck → store-photos → queue → Bulk Image Matcher → admin approval path
 * runs unchanged. Nothing here downloads photos into storage, matches with
 * AI, calls Pixian or publishes.
 *
 * Gates, in order:
 *   - the seller is registered, active, on the eBay platform (BALELE and other
 *     direct suppliers are refused);
 *   - keeping anything (--apply) needs the seller's permission record plus both
 *     marketplace reviews: ebay_api_storage_cleared and soldgraph_cleared;
 *   - every row's seller_username must be the authorised seller (a page with
 *     none stops the run: the filter wasn't applied);
 *   - kill switches (SOLDGRAPH_ENABLED and SELLER_SOLD_SYNC_ENABLED), checked
 *     before every page; a per-run credit cap; the monthly budget of the
 *     "soldgraph_seller_images" ledger (enforced by the client).
 */
import { ebayImageKey, extractAttributes, EXTRACTOR_VERSION, hiResUrl, imagesSignature, looksLikeMultiPinListing } from "./seller-images.mjs";

export const SOLD_ROUTE = "ebay/sold";
/** Sold-row photos are accepted only from eBay's picture server. */
export const EBAY_IMAGE_URL = /^https:\/\/i\.ebayimg\.com\//i;
/** Listing links are kept only as https eBay item pages. */
export const EBAY_LISTING_URL = /^https:\/\/(www\.)?ebay\.(com|co\.uk|de|fr|it|es|ca|com\.au)\/itm\//i;
/** Soldgraph's own limits for one search: 200 rows a page, 100 pages (20,000 rows). */
export const SOLD_PAGE_SIZE = 200;
export const SOLD_MAX_PAGES = 100;
/** Soldgraph keeps about 90 days of sold listings. */
export const SOLD_HISTORY_DAYS = 90;
/** The eight eBay marketplaces Soldgraph covers, by its `country` parameter. Change here if its docs differ. */
export const SOLD_COUNTRIES = ["uk", "us", "de", "fr", "it", "es", "ca", "au"];
export const DEFAULT_SOLD_COUNTRIES = ["uk", "us"];
/** Hard ceiling on credits for one command run, whatever --max-credits says. */
export const SOLD_RUN_CREDIT_CEILING = 2000;

export class SoldSellerMismatchError extends Error {
  // Counts only: other sellers' usernames are upstream data and never reach logs.
  constructor(seller, otherSellers, noSeller = 0) {
    super(`Soldgraph returned no listings from "${seller}" (${otherSellers} other seller(s), ${noSeller} row(s) without a seller): the seller filter wasn't applied. Nothing from this page was kept.`);
    this.name = "SoldSellerMismatchError";
  }
}

/**
 * The environment kill switches. They gate starting a run (a running process can't
 * see a changed environment); the in-flight stop is the database budget, which every
 * page reserves before its call (provider_budgets, soldgraph_seller_images).
 */
export function soldSyncEnabled(env = process.env) {
  return env.SOLDGRAPH_ENABLED === "true" && env.SELLER_SOLD_SYNC_ENABLED === "true";
}

/** Who may be synced, and whether anything may be kept. Throws with the reason. */
export function assertSoldEligible(seller, { apply }) {
  if (!seller) throw new Error("Seller not registered. Run `register` first (it records the written permission).");
  if (seller.platform !== "ebay") throw new Error(`"${seller.platform_username}" is a ${seller.platform} supplier, not an eBay seller: sold-listing sync is for eBay sellers only.`);
  if (seller.status !== "active" || seller.revoked_at) throw new Error(`Seller "${seller.platform_username}" is ${seller.revoked_at ? "revoked" : seller.status}; nothing can be synced.`);
  if (apply && !(seller.ebay_api_storage_cleared && seller.soldgraph_cleared)) {
    throw new Error(
      "Not cleared for keeping sold listings: set authorised_sellers.soldgraph_cleared (with soldgraph_clearance_notes) " +
      "and ebay_api_storage_cleared once the reviews are recorded. Counting (no --apply) is unaffected.",
    );
  }
}

/** Countries to sync: a validated, de-duplicated list (default uk, us). */
export function parseCountries(value) {
  if (!value) return [...DEFAULT_SOLD_COUNTRIES];
  const list = [...new Set(String(value).toLowerCase().split(",").map((s) => s.trim()).filter(Boolean))];
  const bad = list.filter((c) => !SOLD_COUNTRIES.includes(c));
  if (bad.length) throw new Error(`Unknown Soldgraph country: ${bad.join(", ")}. Use any of ${SOLD_COUNTRIES.join(", ")}.`);
  return list;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };

/** Sold date as ISO: `sold_date` ("2026-10-01"), else `sold_date_text` ("Sold 1 Oct 2026"), else null. */
export function soldDateOf(row) {
  const iso = typeof row.sold_date === "string" && /^\d{4}-\d{2}-\d{2}/.test(row.sold_date) ? row.sold_date.slice(0, 10) : null;
  if (iso) return `${iso}T00:00:00.000Z`;
  const m = /(\d{1,2})\s+([A-Za-zé]{3,5})\.?\s+(\d{4})/.exec(String(row.sold_date_text ?? ""));
  if (m) {
    const month = MONTHS[m[2].toLowerCase().slice(0, 4)] ?? MONTHS[m[2].toLowerCase().slice(0, 3)];
    if (month !== undefined) return new Date(Date.UTC(Number(m[3]), month, Number(m[1]))).toISOString();
  }
  return null;
}

/** The plain eBay item number of a row: its id when numeric, else from its link (/itm/<n>). */
export function ebayItemNumber(row) {
  if (/^\d{6,20}$/.test(String(row.id ?? ""))) return String(row.id);
  const m = /\/itm\/(?:[^/?#]*\/)?(\d{6,20})/.exec(String(row.link ?? row.url ?? ""));
  return m ? m[1] : null;
}

/** One Soldgraph sold row → the fields we keep (no price, no buyer, no location). Null when unusable. */
export function parseSoldRow(row) {
  if (!row || typeof row !== "object") return null;
  const itemNumber = ebayItemNumber(row);
  const title = typeof row.title === "string" ? row.title.trim().slice(0, 500) : "";
  if (!itemNumber || !title) return null;
  // eBay's picture server only: any other host counts as "no image", so the
  // pipeline never fetches from an address an upstream response chose.
  const image = typeof row.image === "string" && EBAY_IMAGE_URL.test(row.image) ? row.image : null;
  return {
    itemNumber,
    title,
    image,
    // Only an https eBay listing address is kept; anything else is rebuilt from the item number.
    link: typeof row.link === "string" && EBAY_LISTING_URL.test(row.link) ? row.link : `https://www.ebay.co.uk/itm/${itemNumber}`,
    soldAt: soldDateOf(row),
    sellerUsername: typeof row.seller_username === "string" ? row.seller_username.trim() : null,
  };
}

/**
 * Keep only the authorised seller's rows. Rows naming another seller are
 * dropped and counted; a page with rows but none from the seller means the
 * filter wasn't applied, which stops the run.
 */
export function filterSellerRows(rows, sellerUsername) {
  const want = String(sellerUsername).toLowerCase();
  const kept = [];
  const others = new Set();
  let noSeller = 0;
  for (const r of rows) {
    if (!r.sellerUsername) { noSeller++; continue; }
    if (r.sellerUsername.toLowerCase() === want) kept.push(r);
    else others.add(r.sellerUsername);
  }
  if (rows.length && !kept.length) throw new SoldSellerMismatchError(sellerUsername, others.size, noSeller);
  return { kept, mismatched: rows.length - kept.length - noSeller, noSeller };
}

/** A new seller_items row for a sold listing, with title-only attributes (as discover does). */
export function soldRowToItem(r, sellerId, { country, requestId, now }) {
  return {
    seller_id: sellerId,
    source: "ebay_ended",
    external_id: r.itemNumber,
    listing_url: r.link,
    title: r.title,
    listing_state: "ended",
    ended_at: r.soldAt,
    sold_at: r.soldAt,
    images_signature: r.image ? imagesSignature([r.image]) : null,
    provenance: soldProvenance(null, { country, requestId, now }),
    ...extractAttributes({ title: r.title }),
    extractor_version: EXTRACTOR_VERSION,
  };
}

/** Provenance for a listing seen in Soldgraph's sold data, merged with what the row already had. */
export function soldProvenance(existing, { country, requestId, now }) {
  const prev = existing && typeof existing === "object" ? existing : {};
  const sold = prev.soldgraph && typeof prev.soldgraph === "object" ? prev.soldgraph : {};
  const countries = [...new Set([...(sold.countries ?? []), country])].sort();
  const requests = [...new Set([...(sold.request_ids ?? []), ...(requestId ? [requestId] : [])])].slice(-5);
  return {
    ...prev,
    soldgraph: {
      provider: "soldgraph",
      route: `/v1/${SOLD_ROUTE}`,
      countries,
      first_seen_at: sold.first_seen_at ?? now,
      last_seen_at: now,
      request_ids: requests,
    },
  };
}

function emptyCountryStats() {
  return {
    pages: 0, rows: 0, unusable: 0, mismatchedSeller: 0, noSellerField: 0, kept: 0,
    withImage: 0, lots: 0, newListings: 0, alreadyActive: 0, alreadySold: 0, repeatedInRun: 0, duplicateImages: 0, newPhotos: 0,
    oldestSoldAt: null, newestSoldAt: null, reachedCheckpoint: false, finished: false, hitPageCap: false, next: null,
  };
}

/**
 * sold-sync: page through one seller's Soldgraph sold listings, one billable
 * request at a time, saving position after each page.
 *   mode 'backfill': resumes from sold_sync_state[country].next_page until the
 *     end (or Soldgraph's 100-page cap); a finished backfill isn't repeated.
 *   mode 'incremental': from the newest sale, stopping at the first page that
 *     reaches the saved checkpoint (newest_sold_at), so overlap is re-read but
 *     never duplicated.
 * Dry run (apply false): reads Soldgraph (it costs credits) and the database,
 * reports what would be kept, writes nothing.
 */
export async function runSoldSync({ client, db, seller, countries, mode = "incremental", maxCredits, maxPagesPerCountry = SOLD_MAX_PAGES, apply, env = process.env, now = () => new Date().toISOString(), log = () => {} }) {
  assertSoldEligible(seller, { apply });
  if (!["backfill", "incremental"].includes(mode)) throw new Error(`Unknown mode "${mode}" (backfill or incremental).`);
  const cap = Math.min(SOLD_RUN_CREDIT_CEILING, Math.max(1, Math.floor(maxCredits ?? 0)));
  if (!(maxCredits > 0)) throw new Error("--max-credits N is required (each page of 200 sold listings costs 1 Soldgraph credit).");
  const perCountry = Math.min(SOLD_MAX_PAGES, Math.max(1, Math.floor(maxPagesPerCountry)));
  const state = structuredClone(seller.sold_sync_state ?? {});
  const stats = { seller: seller.platform_username, mode, apply: !!apply, creditsUsed: 0, creditCap: cap, stoppedBy: null, countries: {}, responseKeys: null };
  // Listings already handled in this run (any country): a dry run writes nothing, so the database can't tell us.
  const seenThisRun = new Map();

  outer:
  for (const country of countries) {
    const cs = (stats.countries[country] = emptyCountryStats());
    const st = { ...(state[country] ?? {}) };
    if (mode === "backfill" && st.backfill_done) { cs.finished = true; continue; }
    let pageToken = mode === "backfill" ? (st.next_page ?? null) : null;
    const checkpoint = mode === "incremental" ? (st.newest_sold_at ?? null) : null;
    let pagesThisRun = 0;
    for (;;) {
      if (!soldSyncEnabled(env)) { stats.stoppedBy = "kill_switch"; break outer; }
      if (stats.creditsUsed >= cap) { stats.stoppedBy = "credit_cap"; break outer; }
      if (pagesThisRun >= perCountry) { cs.hitPageCap = true; break; }
      if ((st.pages_total ?? 0) >= SOLD_MAX_PAGES && mode === "backfill") { cs.hitPageCap = true; st.backfill_done = true; break; }

      const params = { seller: seller.platform_username, sort: "recently_sold", count: SOLD_PAGE_SIZE, country };
      if (pageToken) params.page = pageToken;
      let res;
      try {
        res = await client.search(SOLD_ROUTE, params, { maxPages: 1 });
      } catch (err) {
        // Error name and a fixed code only: upstream message text never reaches output or reports.
        stats.stoppedBy = [err.name ?? "Error", Number.isInteger(err.status) ? `http_${err.status}` : null, err.code ? String(err.code).replace(/[^a-z0-9_]/gi, "").slice(0, 40) : null].filter(Boolean).join(": ");
        break outer;
      }
      stats.creditsUsed += Math.max(1, res.pages ?? 1);
      stats.responseKeys ??= res.responseKeys ?? null;
      // Field names of the first row (never values), to confirm Soldgraph's row shape.
      if (!stats.rowKeys && res.rows?.[0] && typeof res.rows[0] === "object") stats.rowKeys = Object.keys(res.rows[0]).sort();
      pagesThisRun++;
      cs.pages++;
      if (mode === "backfill") st.pages_total = (st.pages_total ?? 0) + 1; // Soldgraph allows 100 pages per search

      const parsed = [];
      for (const raw of res.rows ?? []) {
        const p = parseSoldRow(raw);
        if (p) parsed.push(p); else cs.unusable++;
      }
      cs.rows += (res.rows ?? []).length;
      // Rows came back but none had the expected shape: stop rather than keep paying for pages we can't use.
      if ((res.rows ?? []).length && !parsed.length) { stats.stoppedBy = "unusable_rows"; break outer; }
      const { kept, mismatched, noSeller } = filterSellerRows(parsed, seller.platform_username);
      cs.mismatchedSeller += mismatched;
      cs.noSellerField += noSeller;
      cs.kept += kept.length;

      for (const r of kept) {
        if (r.image) cs.withImage++;
        if (looksLikeMultiPinListing(r.title)) cs.lots++;
        if (r.soldAt && (!cs.newestSoldAt || r.soldAt > cs.newestSoldAt)) cs.newestSoldAt = r.soldAt;
        if (r.soldAt && (!cs.oldestSoldAt || r.soldAt < cs.oldestSoldAt)) cs.oldestSoldAt = r.soldAt;
      }

      // De-duplicate against everything the repository already holds for this
      // seller: the same eBay item (active listing, or sold in another
      // marketplace) and the same photo (eBay image key).
      const existing = await db.itemsByEbayNumber(seller.id, kept.map((r) => r.itemNumber));
      const knownImages = await db.knownImageKeys(seller.id, kept.filter((r) => r.image).map((r) => ebayImageKey(r.image)));
      const ts = now();
      const fresh = [];
      const updates = [];
      const photoKeys = new Set();
      const photos = [];
      for (const r of kept) {
        if (seenThisRun.has(r.itemNumber)) {
          cs.repeatedInRun++;
          if (r.image) cs.duplicateImages++;
          continue;
        }
        seenThisRun.set(r.itemNumber, country);
        const e = existing.get(r.itemNumber);
        if (e) {
          if (e.source === "ebay_active") cs.alreadyActive++; else cs.alreadySold++;
          updates.push({ id: e.id, patch: {
            listing_state: "ended", ended_at: e.ended_at ?? r.soldAt, sold_at: e.sold_at ?? r.soldAt,
            provenance: soldProvenance(e.provenance, { country, requestId: res.requestIds?.[0] ?? null, now: ts }),
          } });
        } else {
          cs.newListings++;
          fresh.push(soldRowToItem(r, seller.id, { country, requestId: res.requestIds?.[0] ?? null, now: ts }));
        }
        if (r.image) {
          const key = ebayImageKey(r.image);
          if (knownImages.has(key) || photoKeys.has(key)) cs.duplicateImages++;
          else { photoKeys.add(key); cs.newPhotos++; photos.push({ itemNumber: r.itemNumber, image_key: key, source_url: hiResUrl(r.image) }); }
        }
      }
      if (apply) {
        const ids = await db.insertSoldItems(fresh);
        for (const u of updates) await db.updateItem(u.id, u.patch);
        const itemIdOf = (n) => ids.get(n) ?? existing.get(n)?.id;
        await db.addPhotos(photos.flatMap((p) => {
          const itemId = itemIdOf(p.itemNumber);
          return itemId ? [{ item_id: itemId, seller_id: seller.id, position: 0, image_key: p.image_key, source_url: p.source_url }] : [];
        }));
      }

      const reached = !!checkpoint && kept.length > 0 && kept.every((r) => r.soldAt && r.soldAt <= checkpoint);
      const nextToken = res.next?.page ?? res.next?.cursor ?? null;
      if (mode === "backfill") {
        st.next_page = nextToken;
        if (cs.newestSoldAt && (!st.backfill_newest || cs.newestSoldAt > st.backfill_newest)) st.backfill_newest = cs.newestSoldAt;
        if (!nextToken) st.backfill_done = true;
      }
      st.last_run_at = ts;
      // Save the position after every page, so a stopped run resumes here.
      state[country] = { ...st };
      if (apply) await db.saveSoldState(seller.id, state);
      cs.next = nextToken;
      log(`sold-sync ${seller.platform_username} ${country}: page ${cs.pages}, ${cs.kept} listings, ${stats.creditsUsed}/${cap} credits`);
      if (reached) { cs.reachedCheckpoint = true; break; }
      if (!nextToken) { cs.finished = true; break; }
      pageToken = nextToken;
    }
    // The incremental checkpoint moves only once a run has read down to it
    // (or to the end), so a stopped run never skips listings next time. A
    // finished backfill hands its newest sale over as the first checkpoint.
    const candidate = mode === "incremental"
      ? ((cs.reachedCheckpoint || cs.finished) ? cs.newestSoldAt : null)
      : (st.backfill_done ? st.backfill_newest ?? null : null);
    if (candidate && (!st.newest_sold_at || candidate > st.newest_sold_at)) st.newest_sold_at = candidate;
    state[country] = st;
    if (apply) await db.saveSoldState(seller.id, state);
  }
  stats.state = state;
  return stats;
}

/** Projected full backfill from a pilot: listings, credits, photos and coverage. */
export function projectBackfill(syncStats, precheck) {
  const out = { perCountry: {}, totals: {} };
  let listings = 0;
  let credits = 0;
  for (const [country, cs] of Object.entries(syncStats.countries)) {
    // A full page with a next page means there is more; Soldgraph doesn't report a total.
    const pagesSeen = cs.pages || 0;
    const more = !!cs.next && !cs.finished;
    const rowsPerPage = pagesSeen ? cs.rows / pagesSeen : 0;
    let estPages = pagesSeen;
    if (more && cs.oldestSoldAt && cs.newestSoldAt) {
      const spanDays = Math.max(1, (Date.parse(cs.newestSoldAt) - Date.parse(cs.oldestSoldAt)) / 86_400_000);
      estPages = Math.min(SOLD_MAX_PAGES, Math.ceil(pagesSeen * (SOLD_HISTORY_DAYS / spanDays)));
    } else if (more) {
      estPages = SOLD_MAX_PAGES; // unknown span: assume the cap (worst case)
    }
    const estRows = Math.round(estPages * rowsPerPage);
    const keptShare = cs.rows ? cs.kept / cs.rows : 0;
    const newShare = cs.kept ? cs.newListings / cs.kept : 0;
    out.perCountry[country] = { pagesSeen, estimatedPages: estPages, estimatedRows: estRows, estimatedNewListings: Math.round(estRows * keptShare * newShare), creditsForBackfill: estPages };
    listings += Math.round(estRows * keptShare * newShare);
    credits += estPages;
  }
  out.totals = { estimatedNewListings: listings, creditsForBackfill: credits };
  if (precheck && precheck.checked) {
    const share = (k) => (precheck[k] ?? 0) / precheck.checked;
    out.totals.coverage = {
      basis: `${precheck.checked} pilot listings`,
      pinsThatCouldGainAPhoto: Math.round(listings * share("missing_image")),
      possibleNewPins: Math.round(listings * share("possible_new_pin")),
      alreadyPhotographed: Math.round(listings * share("has_image")),
      needsReview: Math.round(listings * share("ambiguous")),
      notPins: Math.round(listings * share("not_a_pin")),
    };
  }
  return out;
}

/** Width/height of a sample of hi-res photos (downloaded into memory, never stored). */
export async function sampleResolution({ urls, fetchImage, sharp, limit = 10 }) {
  const out = { sampled: 0, failed: 0, minShortSide: null, medianShortSide: null, sizes: [] };
  const shortSides = [];
  for (const url of urls.slice(0, limit)) {
    if (!EBAY_IMAGE_URL.test(String(url))) { out.failed++; continue; }
    try {
      const meta = await sharp(await fetchImage(url)).metadata();
      out.sizes.push(`${meta.width}x${meta.height}`);
      shortSides.push(Math.min(meta.width ?? 0, meta.height ?? 0));
      out.sampled++;
    } catch {
      out.failed++;
    }
  }
  shortSides.sort((a, b) => a - b);
  if (shortSides.length) {
    out.minShortSide = shortSides[0];
    out.medianShortSide = shortSides[Math.floor(shortSides.length / 2)];
  }
  return out;
}

/**
 * sold-pilot: a small, stored backfill for one seller, then the existing
 * precheck on what it brought in, a photo resolution sample, and a report of
 * listing counts, image availability, duplicates, credits and the projected
 * full backfill. Nothing is matched with AI, cleaned (Pixian) or published:
 * matching accuracy comes from the Bulk Image Matcher's Accuracy check after
 * a pilot batch is queued and reviewed (the report says how).
 */
export async function runSoldPilot({ client, db, seller, countries, maxCredits, maxPagesPerCountry = 2, sample = 10, precheck, fetchImage, sharp, env = process.env, now, log = () => {} }) {
  assertSoldEligible(seller, { apply: true });
  const startedAt = (now ?? (() => new Date().toISOString()))();
  const sync = await runSoldSync({ client, db, seller, countries, mode: "backfill", maxCredits, maxPagesPerCountry, apply: true, env, now, log });
  // Only the sold listings this pilot wrote or updated, not the seller's whole repository.
  const check = await precheck({ soldSince: startedAt });
  const checks = await db.soldItemChecks(seller.id, startedAt);
  const urls = await db.soldPhotoUrls(seller.id, startedAt, sample);
  const resolution = await sampleResolution({ urls, fetchImage, sharp, limit: sample });
  const totals = Object.values(sync.countries).reduce((t, c) => {
    for (const [k, v] of Object.entries(c)) if (typeof v === "number") t[k] = (t[k] ?? 0) + v;
    return t;
  }, {});
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
  return {
    seller: seller.platform_username,
    countries,
    startedAt,
    listings: {
      rowsReturned: totals.rows ?? 0,
      authorisedSellerRows: totals.kept ?? 0,
      otherSellerRowsDropped: totals.mismatchedSeller ?? 0,
      rowsWithoutSellerField: totals.noSellerField ?? 0,
      unusableRows: totals.unusable ?? 0,
      lotsOrMultiPin: totals.lots ?? 0,
      newListings: totals.newListings ?? 0,
    },
    images: {
      withImagePct: pct(totals.withImage ?? 0, totals.kept ?? 0),
      newPhotos: totals.newPhotos ?? 0,
      resolution,
    },
    duplicates: {
      alreadyActiveListingPct: pct(totals.alreadyActive ?? 0, totals.kept ?? 0),
      alreadySoldElsewherePct: pct(totals.alreadySold ?? 0, totals.kept ?? 0),
      repeatedInRun: totals.repeatedInRun ?? 0,
      duplicatePhotoPct: pct(totals.duplicateImages ?? 0, totals.withImage ?? 0),
    },
    catalogue: {
      precheckRun: check,
      pilotListings: checks,
      strongMatchPct: pct((checks.missing_image ?? 0) + (checks.has_image ?? 0), checks.checked ?? 0),
    },
    api: { creditsUsed: sync.creditsUsed, stoppedBy: sync.stoppedBy, rowKeys: sync.rowKeys ?? null, responseKeys: sync.responseKeys },
    projection: projectBackfill(sync, checks),
    matchingAccuracy: "Not measured by this command (it uses no AI). Queue the pilot: `queue --seller " + seller.platform_username +
      " --limit 50 --apply`, review the batch in Admin → Bulk Image Matcher, then run its Accuracy check (first pin / top 5).",
    sync,
  };
}

