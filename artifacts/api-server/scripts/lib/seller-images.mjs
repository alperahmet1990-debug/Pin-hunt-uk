/**
 * Authorised seller images: acquire an authorised seller's photographs and
 * listing information into the private staging repository (migration 090),
 * then queue chosen batches into the existing Bulk Image Matcher (076).
 *
 * Everything with side effects is injected (eBay client, database, storage,
 * image decoding), so this file is tested offline (seller-images.test.mjs).
 * The CLI is scripts/seller-images.mjs; the runbook is scripts/SELLER-IMAGES.md.
 *
 * Kept apart from valuation: no prices are read into, or kept in, these
 * tables, and nothing here writes to market tables.
 *
 * Two separate permissions gate every write:
 *   - the seller's copyright permission (authorised_sellers: status, permission
 *     fields, allow_public_display, allow_modification);
 *   - eBay's API licence for anything retrieved THROUGH the eBay API
 *     (authorised_sellers.ebay_api_storage_cleared, a human's recorded review).
 *     Until it is set, eBay commands only count; nothing from eBay is kept.
 */
import { createHash } from "node:crypto";

export const EXTRACTOR_VERSION = 4; // 4: bare edition size before "pin" (#813)
/** Extracted attribute columns on seller_items (re-derivable from the stored originals). */
export const ATTRIBUTE_KEYS = ["pin_name", "characters", "franchise", "release_year", "edition_type", "edition_size", "manufacturer", "release_location", "series", "set_name", "extractor_version"];
export const PAGE_SIZE = 200;
/** Browse search returns at most 10,000 items per query (offset 0–9,999). */
export const RESULT_CAP = 10_000;
export const GET_ITEMS_MAX = 20;
/** eBay's root "Collectables" category (EBAY_GB and EBAY_US), where Disneyana lives. */
export const DEFAULT_CATEGORY = "1";
export const HARD_MAX_CALLS = 1000;
export const QUEUE_MAX = 500;
export const NEAR_DUPLICATE_BITS = 6;

// ── Arguments ────────────────────────────────────────────────────────────────

const COMMANDS = ["probe", "probe-soldgraph", "register", "status", "discover", "details", "variations", "precheck", "store-photos", "import-files", "queue", "drafts", "reextract", "sold-probe", "sold-sync", "sold-pilot"];

/**
 * An eBay username as eBay's \`sellers:{…}\` filter needs it: no spaces, and
 * none of the characters that would break the filter. Store names ("My-D Pins")
 * are not usernames; \`probe\` reports the exact username eBay returns.
 */
export function ebayUsernameProblem(name) {
  const n = String(name ?? "");
  if (/\s/.test(n)) return `"${n}" has a space, so it is a store or display name, not an eBay username. Find the username on the seller's listings ("Seller: …") and run probe with it.`;
  if (/[{},|@<>&'"]/.test(n)) return `"${n}" has characters eBay usernames can't contain.`;
  if (n.length > 64) return `"${n}" is too long for an eBay username.`;
  return null;
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!COMMANDS.includes(command)) throw new Error(`Unknown command "${command ?? ""}". Use one of: ${COMMANDS.join(", ")}.`);
  const o = { command, apply: false, positions: [0], includeLots: false, includeNonPins: false };
  const take = (i, name) => {
    const v = rest[i + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value`);
    return v;
  };
  const int = (v, name, max) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${name} must be a whole number from 1 to ${max}`);
    return n;
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    switch (a) {
      case "--apply": o.apply = true; break;
      case "--include-lots": o.includeLots = true; break;
      case "--include-non-pins": o.includeNonPins = true; break;
      case "--include-imaged": o.includeImaged = true; break;
      case "--recheck": o.recheck = true; break;
      case "--retry-after-days": o.retryAfterDays = int(take(i, a), a, 90); i++; break;
      case "--include-has-image": o.includeImaged = true; break; // older name
      case "--seller": o.seller = take(i, a); i++; break;
      case "--marketplace": o.marketplace = take(i, a).toUpperCase(); i++; break;
      case "--category": o.categories = take(i, a).split(",").map((s) => s.trim()).filter(Boolean); i++; break;
      case "--max-calls": o.maxCalls = int(take(i, a), a, HARD_MAX_CALLS); i++; break;
      case "--limit": o.limit = int(take(i, a), a, QUEUE_MAX * 20); i++; break;
      case "--positions":
        o.positions = take(i, a).split(",").map((s) => {
          const n = Number(s.trim());
          if (!Number.isInteger(n) || n < 0 || n > 23) throw new Error("--positions takes photo numbers from 0 (main photo) to 23, comma-separated");
          return n;
        });
        i++;
        break;
      case "--set": o.set = take(i, a); i++; break;
      case "--since": {
        o.since = take(i, a); i++;
        if (Number.isNaN(Date.parse(o.since))) throw new Error("--since takes a date and time, e.g. 2026-12-06T10:00:00Z");
        o.since = new Date(o.since).toISOString();
        break;
      }
      case "--source": o.source = take(i, a); i++; break;
      case "--only":
        o.only = take(i, a).split(",").map((v) => v.trim()).filter(Boolean);
        for (const v of o.only) if (!CATALOGUE_CHECKS.includes(v)) throw new Error(`--only takes precheck results: ${CATALOGUE_CHECKS.join(", ")}`);
        i++;
        break;
      case "--dir": o.dir = take(i, a); i++; break;
      case "--submitted-by": o.submittedBy = take(i, a); i++; break;
      case "--manifest": o.manifest = take(i, a); i++; break;
      case "--out": o.out = take(i, a); i++; break;
      case "--display-name": o.displayName = take(i, a); i++; break;
      case "--evidence": o.evidence = take(i, a); i++; break;
      case "--granted": o.granted = take(i, a); i++; break;
      case "--platform": o.platform = take(i, a); i++; break;
      case "--public-display": o.publicDisplay = true; break;
      case "--allow-modification": o.allowModification = true; break;
      // Sold listings (Soldgraph, migration 093)
      case "--countries": o.countries = take(i, a); i++; break;
      case "--mode": o.mode = take(i, a); i++; break;
      case "--max-credits": o.maxCredits = int(take(i, a), a, 2000); i++; break;
      case "--max-pages": o.maxPages = int(take(i, a), a, 100); i++; break;
      case "--rate": o.rate = int(take(i, a), a, 60); i++; break;
      case "--sample": o.sample = int(take(i, a), a, 50); i++; break;
      case "--all-enabled": o.allEnabled = true; break;
      default: throw new Error(`Unknown option ${a}`);
    }
  }
  const sellerOptional = command === "probe-soldgraph" || (command === "sold-sync" && o.allEnabled);
  if (!sellerOptional && !o.seller) throw new Error("--seller <eBay username> is required");
  if (["sold-sync", "sold-pilot"].includes(command) && !o.maxCredits) throw new Error(`${command} needs --max-credits N (1 Soldgraph credit per page of 200 sold listings)`);
  if (o.mode && !["backfill", "incremental"].includes(o.mode)) throw new Error("--mode is backfill or incremental");
  if (["store-photos", "queue", "precheck", "drafts"].includes(command) && !o.limit) throw new Error(`${command} needs --limit N`);
  if (o.seller && (o.platform ?? "ebay") === "ebay") {
    const problem = ebayUsernameProblem(o.seller);
    if (problem) throw new Error(problem);
  }
  if (command === "queue" && o.limit > QUEUE_MAX) throw new Error(`queue --limit is at most ${QUEUE_MAX} photos per batch`);
  if (command === "import-files" && !o.dir) throw new Error("import-files needs --dir <folder of the seller's photos>");
  if (command === "register" && (!o.displayName || !o.evidence)) {
    throw new Error('register needs --display-name "…" and --evidence "where the written permission is held"');
  }
  return o;
}

// ── eBay Browse client (read-only, call-budgeted) ────────────────────────────

export class CallBudgetError extends Error {
  constructor(max) {
    super(`Stopped: this run's eBay call budget (${max}) is used up. Nothing beyond it was called.`);
    this.name = "CallBudgetError";
  }
}

/**
 * The only eBay calls this feature makes: an app token (client credentials,
 * the same as services/ebay.ts), Browse search, getItems, getItem and
 * getItemsByItemGroup. Every
 * Browse call counts against maxCalls; the run stops before exceeding it.
 */
export function createEbayClient({ clientId, clientSecret, fetchImpl = fetch, maxCalls, sandbox = false, log = () => {} }) {
  if (!clientId || !clientSecret) throw new Error("EBAY_CLIENT_ID and EBAY_CLIENT_SECRET must be set.");
  if (!Number.isInteger(maxCalls) || maxCalls < 1) throw new Error("maxCalls is required");
  const base = sandbox ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
  let token = null;
  let calls = 0;

  async function getToken() {
    if (token) return token;
    const res = await fetchImpl(`${base}/identity/v1/oauth2/token`, {
      method: "POST",
      signal: AbortSignal.timeout(15_000),
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      },
      body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }).toString(),
    });
    if (!res.ok) throw new Error(`eBay authentication failed (HTTP ${res.status}). See .agents/memory/ebay-integration.md.`);
    token = (await res.json()).access_token;
    return token;
  }

  async function get(path, params, marketplace) {
    if (calls >= maxCalls) throw new CallBudgetError(maxCalls);
    calls++;
    const url = `${base}${path}?${new URLSearchParams(params).toString()}`;
    const res = await fetchImpl(url, {
      signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${await getToken()}`, "X-EBAY-C-MARKETPLACE-ID": marketplace, Accept: "application/json" },
    });
    const body = await res.json().catch(() => ({}));
    log(`eBay ${path} → ${res.status} (call ${calls}/${maxCalls})`);
    if (!res.ok) {
      const first = Array.isArray(body?.errors) ? body.errors[0] : null;
      const why = first ? ` ${first.errorId ?? ""} ${String(first.message ?? "").slice(0, 200)}` : "";
      throw Object.assign(new Error(`eBay ${path} failed (HTTP ${res.status}).${why}`), { status: res.status, ebayErrors: body?.errors });
    }
    return body;
  }

  return {
    get calls() { return calls; },
    /**
     * One page of a seller's active listings in a category (or with a keyword).
     * `startedFrom` (ISO time) + sort "newlyListed" are the incremental sync's
     * seam: only listings started since a checkpoint (see INCREMENTAL-SYNC.md).
     */
    searchSeller({ seller, marketplace, categoryId, q, limit = PAGE_SIZE, offset = 0, refinements = false, startedFrom, sort }) {
      const params = {
        filter: [`sellers:{${seller}}`, ...(startedFrom ? [`itemStartDate:[${new Date(startedFrom).toISOString()}..]`] : [])].join(","),
        ...(sort ? { sort } : {}),
        limit: String(limit),
        offset: String(offset),
        ...(categoryId ? { category_ids: categoryId } : {}),
        ...(q ? { q } : {}),
        ...(refinements ? { fieldgroups: "MATCHING_ITEMS,CATEGORY_REFINEMENTS" } : {}),
      };
      return get("/buy/browse/v1/item_summary/search", params, marketplace);
    },
    /** Up to 20 items in one call (full gallery and item specifics). */
    getItems(itemIds, marketplace) {
      if (itemIds.length === 0 || itemIds.length > GET_ITEMS_MAX) throw new Error(`getItems takes 1–${GET_ITEMS_MAX} ids`);
      return get("/buy/browse/v1/item/", { item_ids: itemIds.join(",") }, marketplace);
    },
    getItem(itemId, marketplace) {
      return get(`/buy/browse/v1/item/${encodeURIComponent(itemId)}`, {}, marketplace);
    },
    /** Every variation of a multi-variation listing (one call), each with its own photos and item specifics. */
    getItemsByItemGroup(groupId, marketplace) {
      return get("/buy/browse/v1/item/get_items_by_item_group", { item_group_id: String(groupId) }, marketplace);
    },
  };
}

// ── eBay shapes → repository rows ────────────────────────────────────────────

/** The picture key in https://i.ebayimg.com/images/g/<key>/s-l500.jpg, else a hash of the size-less URL. */
export function ebayImageKey(url) {
  const m = /\/images\/g\/([^/]+)\//.exec(String(url ?? ""));
  if (m) return `ebay:${m[1]}`;
  return `url:${createHash("sha1").update(String(url ?? "").replace(/\/s-l\d+(\.\w+)$/, "")).digest("hex").slice(0, 20)}`;
}

/** The largest standard size eBay serves (1600 px), as services/ebay-image-dryrun.ts does. */
export function hiResUrl(url) {
  return String(url).replace(/\/s-l\d+(\.\w+)(\?.*)?$/, "/s-l1600$1");
}

/** Main + additional image URLs of a Browse item or summary, main first, no duplicates. */
export function itemImageUrls(item) {
  const urls = [item?.image?.imageUrl, ...(item?.additionalImages ?? []).map((i) => i?.imageUrl)].filter((u) => typeof u === "string" && u);
  const seen = new Set();
  return urls.filter((u) => {
    const k = ebayImageKey(u);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Browse localizedAspects [{name, value}] → {name: [values]}. */
export function aspectsToSpecifics(aspects) {
  const out = {};
  for (const a of Array.isArray(aspects) ? aspects : []) {
    const name = String(a?.name ?? "").trim();
    const value = String(a?.value ?? "").trim();
    if (!name || !value) continue;
    (out[name] ??= []).includes(value) || out[name].push(value);
  }
  return out;
}

/** Listing HTML → plain text, at most 20,000 characters (no scripts, styles or tags). */
export function htmlToText(html) {
  return String(html ?? "")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim()
    .slice(0, 20_000);
}

/** sha1 of the ordered picture keys: lets a later run notice a changed gallery without downloading. */
export function imagesSignature(urls) {
  return createHash("sha1").update(urls.map(ebayImageKey).join("\n")).digest("hex");
}

const isoOrNull = (v) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

/** A search summary → the seller_items row it starts (no prices kept). */
export function summaryToItem(summary, sellerId) {
  return {
    seller_id: sellerId,
    source: "ebay_active",
    external_id: String(summary.itemId),
    listing_url: summary.itemWebUrl ?? null,
    title: summary.title ?? null,
    category: summary.categories?.[0]?.categoryName ?? null,
    listed_at: isoOrNull(summary.itemCreationDate ?? summary.itemOriginDate),
    listing_state: "active",
    images_signature: imagesSignature(itemImageUrls(summary)),
    // Title-only attributes, so a batch can be matched before `details` has run.
    // (The repository keeps the richer details values once they exist.)
    ...extractAttributes({ title: summary.title }),
  };
}

// ── Attribute extraction (best effort, re-runnable) ──────────────────────────

const ASPECTS = {
  characters: ["character", "characters", "disney character", "character family"],
  franchise: ["franchise", "theme", "film", "movie", "tv show", "character family"],
  release_year: ["year", "year manufactured", "year of manufacture", "release year", "year of release", "date of release"],
  edition_type: ["edition", "edition type", "pin type", "type", "release type"],
  edition_size: ["edition size", "limited edition size", "le size"],
  manufacturer: ["brand", "manufacturer"],
  release_location: ["theme park", "park", "location", "venue", "release location", "event/location"],
  series: ["series", "collection", "product line"],
  set_name: ["set", "set name"],
  pin_name: ["pin name", "model", "name"],
};

const LOCATIONS = [
  [/\b(disneyland\s+paris|disneyland\s+resort\s+paris|dlrp|dlp)\b/i, "Disneyland Paris"],
  [/\b(walt\s+disney\s+world|wdw)\b/i, "Walt Disney World"],
  [/\b(disneyland\s+resort|dlr)\b/i, "Disneyland Resort"],
  [/\b(tokyo\s+disney(\s*(land|sea|resort))?|tdr|tdl|tds)\b/i, "Tokyo Disney Resort"],
  [/\b(hong\s+kong\s+disneyland|hkdl)\b/i, "Hong Kong Disneyland"],
  [/\b(shanghai\s+disney(land)?|shdl)\b/i, "Shanghai Disneyland"],
  [/\b(disney\s+soda\s+fountain|dsf)\b/i, "Disney Soda Fountain"],
  [/\b(disney\s+studio\s+store(\s+hollywood)?|dssh|el\s+capitan)\b/i, "Disney Studio Store Hollywood"],
  [/\bDEC\b|\b[Dd]isney\s+[Ee]mployee\s+[Cc]enter\b/, "Disney Employee Center"],
  [/\b(disney\s+shopping|disneystore\.com|dsdc)\b/i, "Disney Store"],
  [/\bdisney\s*store\b/i, "Disney Store"],
  [/\bdisney\s+cruise(\s+line)?\b|\bdcl\b/i, "Disney Cruise Line"],
];

const EDITIONS = [
  [/\blimited\s+edition\b|\bLE\b/, "Limited Edition"],
  [/\blimited\s+release\b|\bLR\b/, "Limited Release"],
  [/\bopen\s+edition\b|\bOE\b/, "Open Edition"],
  [/\bartist\s+proof\b|\bAP\b/, "Artist Proof"],
  [/\bpre[-\s]?production\b|\bPP\b/, "Pre-Production"],
  [/\bhidden\s+mickey\b/i, "Hidden Mickey"],
  [/\bcast\s+(member\s+)?exclusive\b/i, "Cast Exclusive"],
  [/\bmystery\b/i, "Mystery"],
];

const MULTI_PIN = /\b(pin\s+set|boxed\s+set|lot|bundle|job\s*lot|bulk|set\s+of\s+\d+|\d+\s*(x\s*)?pins|choose|pick\s+(your|one|from)|you\s+choose|multiple|various|selection)\b/i;

const PIN_CATEGORY = /\bpins?\b|\bbadges?\b/i;
const NOT_PIN_CATEGORY = /ornament|christmas|decoration|figur|statue|plush|soft\s*toy|doll|\btoys?\b|mug|cup|glass|kitchen|poster|print|\bart\b|book|dvd|vhs|video|\bcards?\b|lanyard|key\s*(ring|chain)|magnet|snow\s*globe|cloth|t-?shirt|\bhats?\b|ears|\bbags?\b|watch|vinyl|funko|tsum|bobble/i;
const PIN_TITLE = /\bpins?\b|\bbadges?\b|\bbrooch\b|\blapel\b/i;
const NOT_PIN_TITLE = /\bpatch(es)?\b|ornament|bauble|tree\s+decoration|hanging\s+decoration|figurine|\bfigure\b|statue|plush|soft\s*toy|snow\s*globe|\bmug\b|key\s*(ring|chain)|\bmagnet\b|tsum\s*tsum|funko/i;

/**
 * Is this listing a pin? The eBay category decides when it's clearly a pins
 * or badges category; otherwise the title must say pin/badge/brooch/lapel and
 * not name another product (ornament, figurine, plush…). Returns a reason
 * either way, so set-aside listings can be checked and brought back.
 */
/** Pin accessories: boards, folios, bags, display cases. Never a catalogue pin, even when the title says "pin". */
const PIN_ACCESSORY = /\bpin\s*folios?\b|\bpinfolios?\b|\bpin\s*(?:trading\s*)?(?:boards?|display|bags?|books?|binders?|cases?|banners?|towers?|stands?)\b|\bcork\s*boards?\b|\bmini\s*boards?\b|\bdisplay\s*(?:frames?|cases?|boards?)\b|\bshadow\s*box\b/i;

export function pinVerdict({ title, category }) {
  const t = String(title ?? "");
  const c = String(category ?? "");
  if (PIN_ACCESSORY.test(t)) return { pin: false, reason: `a pin accessory (${PIN_ACCESSORY.exec(t)[0]})` };
  // A pins category ("Other Disney Pins & Patches") decides, unless the title names
  // another product (a patch, an ornament) and never says pin.
  if (c && PIN_CATEGORY.test(c) && !NOT_PIN_CATEGORY.test(c) && !(NOT_PIN_TITLE.test(t) && !PIN_TITLE.test(t))) {
    return { pin: true, reason: `category: ${c}` };
  }
  if (NOT_PIN_TITLE.test(t)) return { pin: false, reason: `title names another product (${NOT_PIN_TITLE.exec(t)[0]})` };
  if (c && NOT_PIN_CATEGORY.test(c) && !PIN_TITLE.test(t)) return { pin: false, reason: `category: ${c}` };
  if (PIN_TITLE.test(t)) return { pin: true, reason: "title says pin" };
  return { pin: false, reason: c ? `category ${c}, and the title doesn't say pin` : "the title doesn't say pin" };
}

/** A listing title that names several pins (lots, "choose your pin"): not queued by default. */
export function looksLikeMultiPinListing(title) {
  return MULTI_PIN.test(String(title ?? ""));
}

function aspect(specifics, field) {
  const want = ASPECTS[field];
  const out = [];
  for (const [name, values] of Object.entries(specifics ?? {})) {
    if (want.includes(name.toLowerCase().trim())) out.push(...values);
  }
  return out.map((v) => String(v).trim()).filter((v) => v && !/^(n\/?a|none|unknown|does not apply|-)$/i.test(v));
}

const first = (list) => list[0] ?? null;
const splitList = (vals) => [...new Set(vals.flatMap((v) => v.split(/\s*[,/&;]\s*|\s+and\s+/i)).map((s) => s.trim()).filter(Boolean))];

export function yearFrom(text) {
  const m = /\b(19[5-9]\d|20[0-9]\d)\b/.exec(String(text ?? ""));
  return m ? Number(m[1]) : null;
}

export function editionSizeFrom(text) {
  const s = String(text ?? "");
  const m = /\b(?:LE|LR|limited\s+edition(?:\s+of)?|limited\s+release(?:\s+of)?|edition\s+size)\s*[-:#]?\s*(\d{1,3}(?:,\d{3})|\d{2,5})\b/i.exec(s)
    ?? /\b(\d{2,5})\s*(?:LE|limited\s+edition)\b/i.exec(s)
    // A bare edition size before "pin" ("… Snow White 1000 pin"), unless it's a year.
    ?? (() => {
      const bare = /\b(\d{3,5})\s+pin\b/i.exec(s);
      return bare && !/^(19[5-9]\d|20\d\d)$/.test(bare[1]) ? bare : null;
    })();
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return n > 0 && n < 1_000_000 ? n : null;
}

/**
 * Attributes from the seller's own item specifics first, then the title and
 * description. Every value can be re-derived later from the stored originals
 * (bump EXTRACTOR_VERSION when the rules change).
 */
export function extractAttributes({ title, specifics = {}, description = "" }) {
  const t = String(title ?? "");
  const text = `${t}\n${String(description ?? "").slice(0, 4000)}`;
  const edSpec = first(aspect(specifics, "edition_type"));
  const edTitle = EDITIONS.find(([re]) => re.test(t))?.[1] ?? null;
  const locSpec = first(aspect(specifics, "release_location"));
  const locText = LOCATIONS.find(([re]) => re.test(text))?.[1] ?? null;
  const sizeSpec = first(aspect(specifics, "edition_size"));
  const yearSpec = first(aspect(specifics, "release_year"));
  return {
    pin_name: first(aspect(specifics, "pin_name")) ?? (pinNameFromTitle(t) || null),
    characters: splitList(aspect(specifics, "characters")).slice(0, 6),
    franchise: first(aspect(specifics, "franchise")),
    release_year: yearFrom(yearSpec) ?? yearFrom(t),
    edition_type: edSpec ?? edTitle,
    edition_size: editionSizeFrom(sizeSpec ? `LE ${sizeSpec}` : "") ?? (sizeSpec && /^\d+$/.test(sizeSpec) ? Number(sizeSpec) : null) ?? editionSizeFrom(t),
    manufacturer: first(aspect(specifics, "manufacturer")),
    release_location: locSpec ?? locText,
    series: first(aspect(specifics, "series")),
    set_name: first(aspect(specifics, "set_name")),
    extractor_version: EXTRACTOR_VERSION,
  };
}

/** The title without the generic words around the pin's own name. */
export function pinNameFromTitle(title) {
  let s = String(title ?? "");
  for (const [re] of LOCATIONS) s = s.replace(new RegExp(re.source, "gi"), " ");
  return s
    .replace(/\b(?:LE|LR|limited\s+(?:edition|release))\s*(?:of\s*)?[-:#]?\s*\d[\d,]*\b/gi, " ")
    .replace(/\bdisney\s+auctions?\b|\bauctions?\b|\b(DSSH|DSF|DLR|WDW|DLP|PTD|WDI|DEC|D23)\b/gi, " ")
    .replace(/\b(disney|official|authentic|genuine|trading|pins?|badge|brooch|new|rare|htf|bnwt|nwt|on\s+card|with\s+card|free\s+p&p|uk\s+seller|limited|edition|release|LE|LR|OE)\b/gi, " ")
    .replace(/\b(19[5-9]\d|20\d\d)\b/g, " ")
    .replace(/[|•·~*!]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,\-–:]+|[\s,\-–:]+$/g, "")
    .slice(0, 120);
}

/** The matcher hint for one repository item (services/bulkImages/match.ts MatchHint). */
export function buildHint(item, prematch = null) {
  const keywords = [
    item.pin_name,
    item.edition_size ? `LE ${item.edition_size}` : null,
    item.release_location,
    item.franchise,
  ].filter(Boolean).map(String);
  const sets = [...(prematch?.sets ?? []), item.set_name, item.series].filter(Boolean).map(String);
  return {
    ...(item.title ? { title: String(item.title).slice(0, 160) } : {}),
    characters: (item.characters ?? []).slice(0, 4),
    keywords: [...new Set(keywords)].slice(0, 6),
    sets: [...new Set(sets)].slice(0, 3),
    terms: item.pin_name ? [String(item.pin_name).slice(0, 120)] : [],
    ...(item.edition_size ? { editionSize: item.edition_size } : {}),
    ...(item.release_year ? { year: item.release_year } : {}),
    // Listing-first catalogue candidates (prematchItem), best first.
    ...(prematch?.candidates?.length ? { candidates: prematch.candidates.filter((c) => c.score >= 0.3).map((c) => c.pinhuntId).slice(0, 8) } : {}),
    ...(prematch?.strong ? { textStrong: true } : {}),
    skipIfPinHasImage: true,
  };
}

/** What the reviewer sees under the photo (bulk_image_items.original_filename, ≤ 255). */
export function photoLabel(item, photo) {
  const src = item.source === "seller_upload" ? "Seller file" : "eBay";
  const pos = photo.position > 0 ? ` (photo ${photo.position + 1})` : "";
  return `${src} ${item.external_id}${pos} · ${item.title ?? ""}`.trim().slice(0, 255);
}

// ── Image hashing ────────────────────────────────────────────────────────────

/** 64-bit difference hash (16 hex characters): equal or close for the same photo re-compressed or resized. */
export async function dhash(buffer, sharp) {
  const { data } = await sharp(buffer).rotate().greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer({ resolveWithObject: true });
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits = (bits << 1n) | (data[y * 9 + x] > data[y * 9 + x + 1] ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, "0");
}

export function hamming(a, b) {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** The earlier photo this one nearly duplicates, or null. */
export function nearDuplicate(hash, known, maxBits = NEAR_DUPLICATE_BITS) {
  for (const k of known) if (k.dhash && hamming(hash, k.dhash) <= maxBits) return k;
  return null;
}

// ── Permission gates ─────────────────────────────────────────────────────────

/**
 * Throws with the exact reason when the seller can't be used for `op`:
 *   ebay_store   keep anything retrieved through the eBay API (needs the API-terms review)
 *   upload       keep the seller's own files (copyright permission only)
 *   queue        send photos to the matcher (public display + modification, for Pixian/publish)
 */
export function assertEligible(seller, op) {
  if (!seller) throw new Error("Seller not registered. Run `register` first (it records the written permission).");
  if (seller.status !== "active" || seller.revoked_at) throw new Error(`Seller "${seller.platform_username}" is ${seller.revoked_at ? "revoked" : seller.status}; nothing can be imported or queued.`);
  if (op === "ebay_store" && !seller.ebay_api_storage_cleared) {
    throw new Error(
      "Blocked by marketplace terms: listing photos and text retrieved through the eBay API are \"eBay Content\" " +
      "under the eBay API License Agreement, which permits only temporary copies and requires deletion when a listing ends. " +
      "The seller's permission covers their copyright, not eBay's licence. Record a human review in " +
      "authorised_sellers.ebay_api_storage_cleared (with ebay_api_clearance_notes) before keeping eBay data, " +
      "or import the seller's own files with `import-files`. Counting (no --apply) is unaffected.",
    );
  }
  if (op === "queue" && !(seller.allow_public_display && seller.allow_modification)) {
    throw new Error("The seller's permission must allow public display and modification (cleaning, cropping, watermark) before photos are queued for the matcher.");
  }
}

// ── CSV manifest (seller's own files) ────────────────────────────────────────

/** RFC 4180-ish CSV → array of objects keyed by the header row (lower-cased, trimmed). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const s = String(text ?? "").replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  if (rows.length === 0) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  return rows.slice(1).map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i] ?? "").trim()])));
}

const MANIFEST_COLUMNS = {
  file: ["file", "filename", "file name", "photo", "image"],
  external_id: ["item_id", "item id", "item number", "listing id", "listing_id", "sku", "custom label", "reference"],
  title: ["title", "listing title", "name"],
  description: ["description"],
  listing_url: ["url", "listing url", "listing_url", "link"],
  position: ["position", "photo number"],
};

function col(row, key) {
  for (const k of MANIFEST_COLUMNS[key]) if (row[k]) return row[k];
  return "";
}

/**
 * Seller files (+ optional manifest rows) → items with their photos. A file
 * without a manifest row becomes its own item (external_id = file name stem).
 * Manifest columns other than the known ones are kept as item specifics.
 */
export function planFileImport(files, manifestRows = []) {
  for (const r of manifestRows) {
    const url = col(r, "listing_url");
    if (!url) continue;
    let ok = false;
    try { ok = new URL(url).protocol === "https:"; } catch { /* not a URL */ }
    if (!ok) throw new Error(`import-files: manifest listing url must be an https link (row for "${col(r, "file") || "?"}")`);
  }
  const known = new Set(Object.values(MANIFEST_COLUMNS).flat());
  const byFile = new Map();
  for (const r of manifestRows) {
    const f = col(r, "file");
    if (f) byFile.set(f.toLowerCase(), r);
  }
  const items = new Map();
  const unknownFiles = [];
  for (const file of files) {
    const row = byFile.get(file.toLowerCase()) ?? byFile.get(file.split("/").pop().toLowerCase());
    if (manifestRows.length && !row) unknownFiles.push(file);
    const stem = file.split("/").pop().replace(/\.[^.]+$/, "");
    const externalId = (row && col(row, "external_id")) || stem;
    const it = items.get(externalId) ?? {
      external_id: externalId,
      title: (row && col(row, "title")) || null,
      description_text: row ? htmlToText(col(row, "description")) || null : null,
      listing_url: (row && col(row, "listing_url")) || null,
      item_specifics: {},
      photos: [],
    };
    if (row) {
      for (const [k, v] of Object.entries(row)) if (!known.has(k) && v) it.item_specifics[k] ??= [v];
      it.title ??= col(row, "title") || null;
    }
    const pos = row && /^\d+$/.test(col(row, "position")) ? Number(col(row, "position")) - 1 : it.photos.length;
    it.photos.push({ file, position: Math.max(0, pos), image_key: `file:${file.toLowerCase()}` });
    items.set(externalId, it);
  }
  return { items: [...items.values()], unknownFiles };
}

// ── Username check (probe) ───────────────────────────────────────────────────

/**
 * Whether the username given to probe is the seller's exact eBay username.
 * eBay's seller filter matches usernames regardless of case, so the listings'
 * own \`seller.username\` is the exact spelling to register.
 */
export function usernameCheck(requested, seenUsernames, total, hadErrors = false) {
  const exact = seenUsernames.find((u) => u === requested) ?? null;
  const caseOnly = seenUsernames.find((u) => u.toLowerCase() === String(requested).toLowerCase()) ?? null;
  if (total > 0 && (exact || caseOnly)) {
    return {
      verified: true,
      exactUsername: exact ?? caseOnly,
      note: exact ? "Username confirmed by eBay." : `eBay spells it "${caseOnly}". Register that exact spelling.`,
    };
  }
  if (total > 0) {
    return { verified: false, exactUsername: null, seen: seenUsernames, note: "Listings came back, but none named this seller. Check the username by hand before registering." };
  }
  return {
    verified: false,
    exactUsername: null,
    note: hadErrors
      ? "Not checked: the search failed (see problems)."
      : "No active listings under this username in the searched category. Either the username is wrong (store names are not usernames), the seller has nothing listed, or their pins sit outside this category (try --category).",
  };
}

// ── Catalogue pre-check (free: no AI, no eBay, no Pixian) ───────────────────

/** More catalogue pins than this for one listing's words: too vague to decide. */
export const PRECHECK_MAX_CANDIDATES = 8;
const PRECHECK_TOKENS = 4;
const PRECHECK_NOISE = new Set([
  "the", "and", "with", "for", "from", "of", "pin", "pins", "disney", "disneyland", "paris", "world", "walt",
  "official", "trading", "badge", "new", "rare", "limited", "edition", "release", "series", "collection",
  "park", "parks", "exclusive", "authentic", "genuine", "uk", "seller", "card", "backer", "free", "post",
]);

/**
 * A catalogue photo that counts as "already has a photo". Hotlinked eBay
 * images (the old dry-run fallback) don't: they are temporary and carry no
 * permission. Kept the same as isApprovedCatalogueImage in
 * src/services/bulkImages/pipeline.ts.
 */
export function isApprovedCatalogueImage(url) {
  if (!url) return false;
  try {
    return !/(^|\.)ebayimg\.com$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The catalogue search words for one listing: its pin name's distinctive words, at most 4. */
export function precheckTokens(item) {
  const name = item.pin_name || pinNameFromTitle(item.title ?? "");
  const words = String(name).toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9' ]+/g, " ").split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, "").replace(/'s$/, ""))
    .filter((w) => w.length >= 3 && !PRECHECK_NOISE.has(w) && !/^\d+$/.test(w));
  return unique(words).slice(0, PRECHECK_TOKENS);
}

/**
 * Decide, from catalogue search results alone, whether a listing is worth
 * sending through AI matching and Pixian. Conservative: only "has_image"
 * (every plausible pin already has a real catalogue photo) and "not_a_pin"
 * are skipped later; everything uncertain is still processed.
 */
export function classifyCatalogueMatch(item, pins) {
  if (!pinVerdict(item).pin) return { check: "not_a_pin", candidates: [] };
  // A size or year that both sides state and that differs rules the pin out.
  const fits = pins.filter((p) =>
    !(item.edition_size && p.limited_edition_size && Number(p.limited_edition_size) !== Number(item.edition_size)) &&
    !(item.release_year && p.release_year && Number(p.release_year) !== Number(item.release_year)));
  const candidates = fits.slice(0, PRECHECK_MAX_CANDIDATES).map((p) => ({ pinhuntId: p.pinhunt_id, hasImage: isApprovedCatalogueImage(p.image_url) }));
  if (fits.length === 0) return { check: "possible_new_pin", candidates };
  if (fits.length > PRECHECK_MAX_CANDIDATES) return { check: "ambiguous", candidates };
  if (candidates.every((c) => c.hasImage)) return { check: "has_image", candidates };
  if (candidates.every((c) => !c.hasImage)) return { check: "missing_image", candidates };
  return { check: "ambiguous", candidates };
}

/** Every precheck result, for --only. */
export const CATALOGUE_CHECKS = ["missing_image", "possible_new_pin", "ambiguous", "unchecked", "has_image", "not_a_pin"];

/** Catalogue checks that mean "don't spend on this listing" (override with --include-imaged / --include-non-pins). */
export function skippedByPrecheck(check, { includeImaged = false, includeNonPins = false } = {}) {
  return (check === "has_image" && !includeImaged) || (check === "not_a_pin" && !includeNonPins);
}

/**
 * One listing's catalogue check. Not a pin → "not_a_pin". Otherwise, with
 * db.queryPins (the CLI), the listing-first match (prematchItem): LE size and
 * year tell series siblings apart, candidates carry scores, and "has_image" /
 * "missing_image" mean a strong match only. Without it, the word search and
 * classifyCatalogueMatch.
 */
export async function precheckItem(db, item) {
  if (!pinVerdict(item).pin) return { check: "not_a_pin", candidates: [] };
  if (db.queryPins) {
    const { check, candidates } = await prematchItem(item, db.queryPins, { lexicon: db.characterLexicon ? await db.characterLexicon() : null });
    return { check, candidates };
  }
  const tokens = precheckTokens(item);
  if (!tokens.length) return { check: "ambiguous", candidates: [] };
  let pins = await db.searchCatalogue(tokens, PRECHECK_MAX_CANDIDATES + 1);
  // Too specific (the title adds words the catalogue doesn't use): try the first two words.
  if (pins.length === 0 && tokens.length > 2) pins = await db.searchCatalogue(tokens.slice(0, 2), PRECHECK_MAX_CANDIDATES + 1);
  return classifyCatalogueMatch(item, pins);
}

/**
 * precheck: search the catalogue by each listing's words (search_catalogue_pins,
 * the database's own text search) and record the result on seller_items.
 * No AI, no eBay, no Pixian, no downloads. Run it after discover/details and
 * before store-photos/queue, which then leave out listings whose pin already
 * has a catalogue photo.
 */
export async function runPrecheck({ db, seller, limit, recheck = false, retryAfterDays = 0, apply, log = () => {} }) {
  assertEligible(seller, "upload");
  const started = new Date().toISOString();
  // An "unchecked" listing (its search failed) is tried again only once it was
  // last tried before this: the start of the run, or retryAfterDays earlier, so
  // the nightly run doesn't search the same failing listings every night.
  const triedBefore = retryAfterDays > 0 ? new Date(Date.parse(started) - retryAfterDays * 86_400_000).toISOString() : started;
  const stats = { checked: 0, missing_image: 0, has_image: 0, ambiguous: 0, possible_new_pin: 0, not_a_pin: 0, unchecked: 0, unchanged: 0, examples: [] };
  while (stats.checked < limit) {
    const rows = await db.itemsToPrecheck(seller.id, Math.min(200, limit - stats.checked), recheck ? started : null, triedBefore);
    if (!rows.length) break;
    for (const item of rows) {
      const { check, candidates } = await precheckItem(db, item);
      stats.checked++;
      stats[check]++;
      if (stats.examples.length < 10) stats.examples.push(`${check}: ${item.title ?? item.external_id}${candidates.length ? ` → ${candidates.map((c) => c.pinhuntId).join(", ")}` : ""}`);
      if (!apply) continue;
      // Same result as last time: only the timestamp changes (it keeps paging
      // moving), so the candidates jsonb isn't rewritten.
      const unchanged = item.catalogue_check === check && sameCandidates(item.catalogue_candidates, candidates);
      if (unchanged) stats.unchanged++;
      await db.updateItem(item.id, unchanged
        ? { catalogue_checked_at: new Date().toISOString() }
        : { catalogue_check: check, catalogue_candidates: candidates, catalogue_checked_at: new Date().toISOString() });
    }
    if (!apply) break; // a dry run writes nothing, so the next page would be the same rows
    log(`precheck: ${stats.checked} checked`);
  }
  stats.skippedLater = stats.has_image + stats.not_a_pin;
  return stats;
}

const sameCandidates = (a, b) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);

// ── Runs ─────────────────────────────────────────────────────────────────────

const unique = (list) => [...new Set(list)];

/**
 * The read-only capability probe: 4 Browse calls (+ the token request) and
 * no downloads, no database. Reports totals per marketplace, categories,
 * gallery sizes, item specifics, descriptions and image keys.
 */
export async function runProbe({ ebay, seller, categoryId = DEFAULT_CATEGORY, marketplaces = ["EBAY_GB", "EBAY_US"] }) {
  const report = { seller, categoryId, marketplaces: {}, sample: {}, limits: {}, problems: [] };
  let summaries = [];
  const seen = new Set();
  for (const [i, mp] of marketplaces.entries()) {
    try {
      const page = await ebay.searchSeller({ seller, marketplace: mp, categoryId, limit: i === 0 ? PAGE_SIZE : 1, refinements: true });
      report.marketplaces[mp] = {
        total: page.total ?? 0,
        retrievableByPaging: Math.min(page.total ?? 0, RESULT_CAP),
        needsPartition: (page.total ?? 0) > RESULT_CAP,
        categories: (page.refinement?.categoryDistributions ?? []).map((c) => ({ id: c.categoryId, name: c.categoryName, count: c.matchCount })),
      };
      if (i === 0) summaries = page.itemSummaries ?? [];
      for (const x of page.itemSummaries ?? []) if (x.seller?.username) seen.add(x.seller.username);
    } catch (err) {
      report.problems.push(`${mp} search: ${err.message}`);
    }
  }
  const s = summaries;
  report.sample.summaries = s.length;
  report.sample.summaryFields = unique(s.flatMap((x) => Object.keys(x))).sort();
  report.sample.summariesWithAdditionalImages = s.filter((x) => (x.additionalImages ?? []).length > 0).length;
  report.sample.multiPinTitles = s.filter((x) => looksLikeMultiPinListing(x.title)).length;
  report.sample.variationListings = s.filter((x) => /^v1\|\d+\|[1-9]\d*$/.test(String(x.itemId))).length;
  const keys = s.flatMap((x) => itemImageUrls(x).map(ebayImageKey));
  report.sample.imageKeysRepeated = keys.length - new Set(keys).size;
  report.sample.imageSizeTokens = unique(s.map((x) => /\/s-l(\d+)\./.exec(x.image?.imageUrl ?? "")?.[1]).filter(Boolean));

  const ids = s.slice(0, GET_ITEMS_MAX).map((x) => x.itemId);
  const mp = marketplaces[0];
  if (ids.length) {
    try {
      const got = (await ebay.getItems(ids, mp)).items ?? [];
      const gallery = got.map((it) => itemImageUrls(it).length);
      report.sample.getItems = {
        returned: got.length,
        photosPerListing: { min: Math.min(...gallery), max: Math.max(...gallery), mean: +(gallery.reduce((a, b) => a + b, 0) / Math.max(1, gallery.length)).toFixed(1) },
        withDescription: got.filter((it) => typeof it.description === "string" && it.description.length > 0).length,
        withShortDescription: got.filter((it) => it.shortDescription).length,
        withItemSpecifics: got.filter((it) => (it.localizedAspects ?? []).length > 0).length,
        itemSpecificNames: unique(got.flatMap((it) => (it.localizedAspects ?? []).map((a) => a.name))).sort(),
        sampleAttributes: got.slice(0, 5).map((it) => ({
          title: it.title,
          ...extractAttributes({ title: it.title, specifics: aspectsToSpecifics(it.localizedAspects), description: htmlToText(it.description) }),
        })),
      };
    } catch (err) {
      report.problems.push(`getItems: ${err.message}`);
      if (err.status === 403) report.getItemsRestricted = true;
    }
    try {
      const one = await ebay.getItem(ids[0], mp);
      report.sample.getItem = {
        descriptionChars: htmlToText(one.description).length,
        photos: itemImageUrls(one).length,
        itemSpecifics: (one.localizedAspects ?? []).length,
        fields: Object.keys(one).sort(),
      };
    } catch (err) {
      report.problems.push(`getItem: ${err.message}`);
    }
  }
  report.callsUsed = ebay.calls;
  const total = Math.max(0, ...Object.values(report.marketplaces).map((m) => m.total ?? 0));
  report.username = usernameCheck(seller, [...seen], total, report.problems.length > 0);
  const others = [...seen].filter((u) => u.toLowerCase() !== String(seller).toLowerCase());
  if (others.length) {
    report.sellerFilterIgnored = true;
    report.username.note = `eBay ignored the seller filter and returned ${others.length} other sellers' listings, so "${seller}" isn't an eBay username it recognises. The totals and call estimates above are for the whole category, not this seller. Check the username on one of their listings ("Seller: …").`;
  }
  report.limits = {
    soldListings: "Not available: Browse returns active listings only; Soldgraph has no seller filter (see probe-soldgraph); seller-authorised Trading GetSellerList needs the seller's eBay sign-in and only reaches recently ended listings. Ask the seller for their archive.",
    discoverCallsNeeded: Math.ceil(Math.min(total, RESULT_CAP) / PAGE_SIZE),
    detailCallsNeeded: report.getItemsRestricted ? total : Math.ceil(total / GET_ITEMS_MAX),
    ...(report.getItemsRestricted ? { detailNote: "getItems is restricted for this app (403), so details use getItem: one call per listing. Spread it over days with --max-calls, or ask eBay for getItems access." } : {}),
    browseDailyQuota: "5,000 calls/day per app, shared with valuation (services/ebay.ts)",
  };
  return report;
}

/**
 * Soldgraph's public OpenAPI document (free, no key, no credits): which
 * eBay routes exist and whether any takes a seller parameter.
 */
export function soldgraphSellerSupport(spec) {
  const routes = [];
  for (const [path, ops] of Object.entries(spec?.paths ?? {})) {
    if (!/ebay/i.test(path)) continue;
    for (const [method, op] of Object.entries(ops ?? {})) {
      if (typeof op !== "object" || !op) continue;
      const params = [...(ops.parameters ?? []), ...(op.parameters ?? [])].map((p) => (p?.$ref ? String(p.$ref).split("/").pop() : p?.name)).filter(Boolean);
      routes.push({ route: `${method.toUpperCase()} ${path}`, params, sellerParams: params.filter((p) => /seller|store|shop|user/i.test(p)) });
    }
  }
  return { routes, sellerFilterSupported: routes.some((r) => r.sellerParams.length > 0) };
}

/** Walk a seller's active listings (category by category, split past 10,000). */
/**
 * eBay ignores an unknown username in the \`sellers:{…}\` filter and returns
 * everyone's listings instead of none. Every page is checked, so another
 * seller's listings are never counted or kept under an authorised seller.
 */
export class SellerFilterError extends Error {
  constructor(seller, others) {
    super(`eBay returned other sellers' listings (${others.slice(0, 5).join(", ")}${others.length > 5 ? ", …" : ""}) for "${seller}", so it ignored the seller filter: "${seller}" is not an eBay username eBay recognises. Nothing from this page was used. Check the username on one of the seller's listings ("Seller: …") and run probe again.`);
    this.name = "SellerFilterError";
  }
}

/** Throws SellerFilterError when a page holds listings from anyone but `seller` (listings without a seller field are not judged). */
export function assertSellerPage(page, seller) {
  const want = String(seller).toLowerCase();
  const others = unique((page.itemSummaries ?? []).map((x) => x.seller?.username).filter((u) => u && u.toLowerCase() !== want));
  if (others.length) throw new SellerFilterError(seller, others);
}

export async function* walkListings({ ebay, seller, marketplace, categories, log = () => {} }) {
  const queue = [...categories];
  const seenCategories = new Set();
  while (queue.length) {
    const categoryId = queue.shift();
    if (seenCategories.has(categoryId)) continue;
    seenCategories.add(categoryId);
    const firstPage = await ebay.searchSeller({ seller, marketplace, categoryId, refinements: true });
    assertSellerPage(firstPage, seller); // before splitting, so an ignored filter costs one call
    const total = firstPage.total ?? 0;
    if (total > RESULT_CAP) {
      const children = (firstPage.refinement?.categoryDistributions ?? []).map((c) => c.categoryId).filter((id) => id && id !== categoryId);
      if (children.length) {
        log(`category ${categoryId}: ${total} listings is over eBay's 10,000 cap; splitting into ${children.length} categories`);
        queue.push(...children);
        continue;
      }
      log(`category ${categoryId}: ${total} listings and no sub-categories to split by; only the first 10,000 are reachable`);
    }
    yield { categoryId, total, page: firstPage };
    for (let offset = PAGE_SIZE; offset < Math.min(total, RESULT_CAP); offset += PAGE_SIZE) {
      const page = await ebay.searchSeller({ seller, marketplace, categoryId, offset });
      assertSellerPage(page, seller);
      yield { categoryId, total, page };
    }
  }
}

/**
 * discover: list the seller's active listings. Without --apply, or until the
 * API-terms review is recorded, it only counts. With both, it keeps listing
 * metadata and the photo URLs to fetch (seller_items + seller_photos 'discovered').
 */
export async function runDiscover({ ebay, db, seller, marketplace, categories, apply, log = () => {} }) {
  const keep = apply && seller.ebay_api_storage_cleared;
  if (apply) assertEligible(seller, "ebay_store");
  const stats = { listings: 0, newListings: 0, photosFound: 0, totals: {}, multiPinTitles: 0, kept: keep, stoppedEarly: null };
  const seen = new Set();
  try {
    for await (const { categoryId, total, page } of walkListings({ ebay, seller: seller.platform_username, marketplace, categories, log })) {
      stats.totals[categoryId] = total;
      const fresh = [];
      for (const s of page.itemSummaries ?? []) {
        if (seen.has(s.itemId)) continue;
        seen.add(s.itemId);
        stats.listings++;
        if (looksLikeMultiPinListing(s.title)) stats.multiPinTitles++;
        const urls = itemImageUrls(s);
        stats.photosFound += urls.length;
        fresh.push({ s, urls });
      }
      if (keep && fresh.length) {
        // One page (≤ 200 listings) is saved in a few requests, not one per listing.
        const ids = await db.upsertItems(fresh.map(({ s }) => summaryToItem(s, seller.id)));
        stats.newListings += [...ids.values()].filter((v) => v.created).length;
        await db.addPhotos(fresh.flatMap(({ s, urls }) => {
          const itemId = ids.get(String(s.itemId))?.itemId;
          return itemId ? urls.map((u, position) => ({ item_id: itemId, seller_id: seller.id, position, image_key: ebayImageKey(u), source_url: hiResUrl(u) })) : [];
        }));
        log(`discover: ${stats.listings} listings saved`);
      }
    }
  } catch (err) {
    if (!(err instanceof CallBudgetError)) throw err;
    stats.stoppedEarly = err.message;
  }
  stats.callsUsed = ebay.calls;
  return stats;
}

/**
 * The order `details` spends eBay calls in. Search results already carry every
 * photo, so details only add the description and item specifics: the text the
 * matcher's hint is built from. They help most where matching failed, then
 * where the title gave no year or edition.
 *   unmatched           a queued photo of the listing came back "unmatched"
 *   no_year_or_edition  the title gave no release year or no edition type
 *   rest                everything else, oldest first
 */
export const DETAILS_PRIORITY = ["unmatched", "no_year_or_edition", "rest"];

/**
 * The hint to match a photo again with, after its listing's details arrived:
 * the listing's fresh values, keeping the catalogue candidates and sets the
 * queue found for it.
 */
export function refreshedHint(oldHint, item) {
  const fresh = buildHint(item);
  const old = oldHint && typeof oldHint === "object" ? oldHint : {};
  return {
    ...fresh,
    sets: [...new Set([...(Array.isArray(old.sets) ? old.sets : []), ...fresh.sets])].slice(0, 3),
    ...(Array.isArray(old.candidates) && old.candidates.length ? { candidates: old.candidates } : {}),
    ...(old.textStrong ? { textStrong: true } : {}),
  };
}

/** details: full gallery, description and item specifics (getItems, 20 per call), then attributes. */
export async function runDetails({ ebay, db, seller, marketplace, apply, limit, includeImaged = false, includeNonPins = false, only = null, log = () => {} }) {
  assertEligible(seller, "ebay_store");
  // Precheck first: listings whose pins already have photos (or aren't pins) are left out, saving getItem calls.
  // In DETAILS_PRIORITY order: listings with an unmatched photo first.
  const pending = await db.itemsNeedingDetails(seller.id, limit ?? HARD_MAX_CALLS * GET_ITEMS_MAX, { includeImaged, includeNonPins, only });
  const stats = { pending: pending.length, notPrechecked: pending.filter((p) => !p.catalogue_check || p.catalogue_check === "unchecked").length, updated: 0, photosAdded: 0, rematched: 0, stoppedEarly: null };
  const byPriority = {};
  for (const p of pending) if (p.priority) byPriority[p.priority] = (byPriority[p.priority] ?? 0) + 1;
  if (Object.keys(byPriority).length) stats.byPriority = byPriority;
  if (!apply) {
    stats.callsNeeded = `${Math.ceil(pending.length / GET_ITEMS_MAX)} (getItems) or ${pending.length} (getItem, if getItems is restricted)`;
    return stats;
  }
  // getItems (20 per call) is a restricted method; when eBay refuses it (403),
  // the rest of the run uses getItem, one call per listing.
  let single = false;
  let budgetHit = null;
  const fetchBatch = async (batch) => {
    if (!single) {
      try {
        return (await ebay.getItems(batch.map((b) => b.external_id), marketplace)).items ?? [];
      } catch (err) {
        if (err.status !== 403) throw err;
        single = true;
        stats.usedGetItem = true;
        log("details: getItems is restricted for this app; using getItem (one call per listing)");
      }
    }
    const out = [];
    for (const b of batch) {
      try {
        out.push(await ebay.getItem(b.external_id, marketplace));
      } catch (err) {
        // Budget used up mid-group: keep the listings already fetched, then stop.
        if (err instanceof CallBudgetError) {
          budgetHit = err;
          break;
        }
        if (err.status !== 404) throw err;
        stats.ended = (stats.ended ?? 0) + 1;
        await db.updateItem(b.id, { listing_state: "ended", ended_at: new Date().toISOString() });
      }
    }
    return out;
  };
  try {
    for (let i = 0; i < pending.length; i += GET_ITEMS_MAX) {
      const batch = pending.slice(i, i + GET_ITEMS_MAX);
      const got = await fetchBatch(batch);
      const byId = new Map(got.map((g) => [String(g.itemId), g]));
      for (const row of batch) {
        const it = byId.get(row.external_id);
        if (!it) continue;
        const specifics = aspectsToSpecifics(it.localizedAspects);
        const description = htmlToText(it.description ?? it.shortDescription ?? "");
        await db.updateItem(row.id, {
          title: it.title ?? row.title,
          description_text: description || null,
          item_specifics: specifics,
          category: it.categoryPath ?? row.category ?? null,
          details_fetched_at: new Date().toISOString(),
          images_signature: imagesSignature(itemImageUrls(it)),
          ...(isoOrNull(it.itemCreationDate) ? { listed_at: isoOrNull(it.itemCreationDate) } : {}),
          ...extractAttributes({ title: it.title ?? row.title, specifics, description }),
        });
        const urls = itemImageUrls(it);
        stats.photosAdded += await db.addPhotos(urls.map((u, position) => ({ item_id: row.id, seller_id: seller.id, position, image_key: ebayImageKey(u), source_url: hiResUrl(u) })));
        stats.updated++;
        // Its unmatched photos go back to "uploaded" with the richer hint, so the next matcher run tries again.
        if (row.priority === "unmatched" && db.rematchUnmatched) stats.rematched += await db.rematchUnmatched(row.id, refreshedHint);
      }
      log(`details: ${Math.min(i + GET_ITEMS_MAX, pending.length)}/${pending.length}`);
      if (budgetHit) throw budgetHit;
    }
  } catch (err) {
    if (!(err instanceof CallBudgetError)) throw err;
    stats.stoppedEarly = err.message;
  }
  stats.callsUsed = ebay.calls;
  return stats;
}

// ── variations: one listing, several pins ───────────────────────────────────

/**
 * A multi-variation listing ("choose your pin") shows up in search as one
 * entry, with the group's photos only (often all the pins together). Each
 * variation is a pin of its own, with its own photos and item specifics, and
 * its own Browse id v1|<listing>|<variation>. `variations` fetches them with
 * getItemsByItemGroup (one call per listing) and keeps each as a listing of
 * its own, so the usual precheck → store-photos → queue steps see one pin.
 */
export function variationGroupId(externalId) {
  const m = /^v1\|(\d+)\|([1-9]\d*)$/.exec(String(externalId ?? ""));
  return m ? m[1] : null;
}

/** Listings from the stored variation entries that haven't been expanded yet (only their search entry is stored). */
export function groupsToExpand(rows) {
  const byGroup = new Map();
  for (const r of rows) {
    const g = variationGroupId(r.external_id);
    if (!g) continue;
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(r);
  }
  return [...byGroup].filter(([, members]) => members.length === 1).map(([groupId, [parent]]) => ({ groupId, parent }));
}

/** Item specifics whose values differ between the variations: what tells the pins apart (e.g. Character). */
export function varyingAspects(items) {
  const values = new Map();
  for (const it of items) {
    for (const [name, vals] of Object.entries(aspectsToSpecifics(it.localizedAspects))) {
      if (!values.has(name)) values.set(name, new Set());
      values.get(name).add(vals.join(", "));
    }
  }
  return [...values].filter(([, v]) => v.size > 1).map(([name]) => name);
}

/** Photo keys used by more than one variation: the listing's shared photos, not one pin's. */
export function sharedPhotoKeys(items) {
  const count = new Map();
  for (const it of items) for (const k of new Set(itemImageUrls(it).map(ebayImageKey))) count.set(k, (count.get(k) ?? 0) + 1);
  return new Set([...count].filter(([, n]) => n > 1).map(([k]) => k));
}

/**
 * One variation → a seller_items row. The title gets the variation's own
 * values (e.g. "… – Character: Tiana"), so the title-based precheck and the
 * matcher's hint name the pin, not the whole set.
 */
export function variationToItem(it, { sellerId, varying, commonDescription = "" }) {
  const specifics = aspectsToSpecifics(it.localizedAspects);
  const label = varying.map((name) => specifics[name]?.length ? `${name}: ${specifics[name].join(", ")}` : null).filter(Boolean).join("; ");
  const title = label ? `${it.title ?? ""} – ${label}`.slice(0, 300) : (it.title ?? null);
  const description = htmlToText(it.description ?? it.shortDescription ?? commonDescription ?? "");
  return {
    seller_id: sellerId,
    source: "ebay_active",
    external_id: String(it.itemId),
    listing_url: it.itemWebUrl ?? null,
    title,
    description_text: description || null,
    item_specifics: specifics,
    category: it.categoryPath ?? null,
    listed_at: isoOrNull(it.itemCreationDate),
    listing_state: "active",
    details_fetched_at: new Date().toISOString(),
    ...extractAttributes({ title, specifics, description }),
  };
}

/**
 * variations: expand stored multi-variation listings into one listing per
 * pin. Dry run: counts the listings and calls needed. With --apply (and the
 * eBay API-terms review recorded, as for discover): one call per listing.
 * The search entry's own photos that belong to no single variation (the
 * group shots) are set aside ("rejected", with the reason), unless already
 * queued, so a group shot is never matched as one pin.
 */
export async function runVariations({ ebay, db, seller, marketplace, apply, limit, log = () => {} }) {
  if (apply) assertEligible(seller, "ebay_store");
  const groups = groupsToExpand(await db.variationEntries(seller.id));
  const todo = groups.slice(0, limit ?? groups.length);
  const stats = { listings: groups.length, toFetch: todo.length, expanded: 0, variations: 0, newListings: 0, photosAdded: 0, groupPhotosSetAside: 0, ended: 0, stoppedEarly: null };
  if (!apply) {
    stats.callsNeeded = todo.length;
    return stats;
  }
  try {
    for (const { groupId, parent } of todo) {
      let body;
      try {
        body = await ebay.getItemsByItemGroup(groupId, marketplace);
      } catch (err) {
        if (err.status !== 404) throw err;
        stats.ended++;
        await db.updateItem(parent.id, { listing_state: "ended", ended_at: new Date().toISOString() });
        continue;
      }
      const items = (body.items ?? []).filter((it) => variationGroupId(it.itemId) === groupId);
      if (!items.length) continue;
      const varying = varyingAspects(items);
      const shared = sharedPhotoKeys(items);
      const common = new Map();
      for (const c of body.commonDescriptions ?? []) for (const id of c.itemIds ?? []) common.set(String(id), c.description ?? "");
      const ids = await db.upsertItems(items.map((it) => variationToItem(it, { sellerId: seller.id, varying, commonDescription: common.get(String(it.itemId)) })));
      // The search entry is itself one of the variations: it keeps that pin's own photos only.
      const parentKeys = [];
      for (const it of items) {
        const saved = ids.get(String(it.itemId));
        if (!saved) continue;
        if (saved.created) stats.newListings++;
        const urls = itemImageUrls(it).filter((u) => !shared.has(ebayImageKey(u)));
        if (String(it.itemId) === parent.external_id) parentKeys.push(...urls.map(ebayImageKey));
        stats.photosAdded += await db.addPhotos(urls.map((u, position) => ({ item_id: saved.itemId, seller_id: seller.id, position, image_key: ebayImageKey(u), source_url: hiResUrl(u) })));
      }
      stats.groupPhotosSetAside += await db.setAsideGroupPhotos(parent.id, parentKeys);
      stats.variations += items.length;
      stats.expanded++;
      log(`variations: ${stats.expanded}/${todo.length} listings, ${stats.variations} pins`);
    }
  } catch (err) {
    if (!(err instanceof CallBudgetError)) throw err;
    stats.stoppedEarly = err.message;
  }
  stats.callsUsed = ebay.calls;
  return stats;
}

/** Keep one photo (bytes in hand): exact and near-duplicate checks, then storage. */
async function keepPhoto({ db, storage, sharp, seller, photo, bytes, known }) {
  const meta = await sharp(bytes).metadata();
  const hash = sha256(bytes);
  const dh = await dhash(bytes, sharp);
  const exact = known.find((k) => k.sha256 === hash);
  const near = exact ?? nearDuplicate(dh, known);
  if (near) {
    await db.updatePhoto(photo.id, { status: "duplicate", duplicate_of: near.id, sha256: exact ? null : hash, dhash: dh, width: meta.width ?? null, height: meta.height ?? null });
    return "duplicate";
  }
  const ext = meta.format === "png" ? "png" : meta.format === "webp" ? "webp" : "jpg";
  const path = `${seller.id}/${photo.id}.${ext}`;
  await storage.upload(path, bytes, `image/${ext === "jpg" ? "jpeg" : ext}`);
  await db.updatePhoto(photo.id, { status: "stored", storage_path: path, sha256: hash, dhash: dh, width: meta.width ?? null, height: meta.height ?? null, error: null });
  known.push({ id: photo.id, sha256: hash, dhash: dh });
  return "stored";
}

/** store-photos: download discovered eBay photos (1600 px) into seller-archive. Needs the API-terms review. */
export async function runStorePhotos({ db, storage, sharp, fetchImage, seller, positions, limit, includeNonPins = false, includeImaged = false, only = null, apply, log = () => {} }) {
  assertEligible(seller, "ebay_store");
  // Look further than `limit`, so set-aside non-pins don't leave the run short.
  const candidates = await db.photosToStore(seller.id, positions, Math.min(limit * 3, limit + 3000), { includeImaged, includeNonPins, only });
  const todo = [];
  const notPins = [];
  let alreadyImaged = 0;
  for (const p of candidates) {
    if (todo.length >= limit) break;
    // The catalogue pre-check found this listing's pin already has a photo: no download.
    if (skippedByPrecheck(p.item?.catalogue_check, { includeImaged, includeNonPins: true })) { alreadyImaged++; continue; }
    const v = includeNonPins ? { pin: true } : pinVerdict(p.item ?? {});
    if (v.pin) todo.push(p);
    else notPins.push({ ...p, reason: v.reason });
  }
  const stats = { selected: todo.length, setAsideNotPins: notPins.length, skippedPinHasImage: alreadyImaged, stored: 0, duplicate: 0, failed: 0 };
  if (!apply) {
    stats.notPinExamples = notPins.slice(0, 10).map((p) => `${p.item?.title ?? "?"} (${p.reason})`);
    return stats;
  }
  for (const p of notPins) await db.updatePhoto(p.id, { status: "rejected", error: `not a pin: ${p.reason}`.slice(0, 300) });
  const known = await db.knownHashes(seller.id);
  for (const photo of todo) {
    try {
      const bytes = await fetchImage(photo.source_url);
      stats[await keepPhoto({ db, storage, sharp, seller, photo, bytes, known })]++;
    } catch (err) {
      stats.failed++;
      await db.updatePhoto(photo.id, { error: String(err.message ?? err).slice(0, 300) });
    }
    if ((stats.stored + stats.duplicate + stats.failed) % 25 === 0) log(`store-photos: ${stats.stored + stats.duplicate + stats.failed}/${todo.length}`);
  }
  return stats;
}

/** import-files: the seller's own photos (+ optional CSV manifest) into the repository. */
export async function runImportFiles({ db, storage, sharp, seller, files, readFile, manifestRows, apply }) {
  assertEligible(seller, "upload");
  const { items, unknownFiles } = planFileImport(files, manifestRows);
  const stats = { files: files.length, items: items.length, notInManifest: unknownFiles.length, stored: 0, duplicate: 0, alreadyImported: 0, failed: 0 };
  if (!apply) return stats;
  const known = await db.knownHashes(seller.id);
  for (const it of items) {
    const { itemId } = await db.upsertItem({
      seller_id: seller.id,
      source: "seller_upload",
      external_id: it.external_id,
      title: it.title,
      description_text: it.description_text,
      listing_url: it.listing_url,
      item_specifics: it.item_specifics,
      details_fetched_at: new Date().toISOString(),
      ...extractAttributes({ title: it.title, specifics: it.item_specifics, description: it.description_text }),
    });
    for (const p of it.photos) {
      try {
        const [photo] = await db.addPhotosReturning([{ item_id: itemId, seller_id: seller.id, position: p.position, image_key: p.image_key }]);
        if (!photo || photo.status !== "discovered") { stats.alreadyImported++; continue; }
        stats[await keepPhoto({ db, storage, sharp, seller, photo, bytes: await readFile(p.file), known })]++;
      } catch (err) {
        stats.failed++;
        if (stats.failed <= 5) console.warn(`import-files: ${p.file}: ${err.message}`);
      }
    }
  }
  return stats;
}

/**
 * queue: send a chosen number of stored photos to the Bulk Image Matcher as a
 * new batch. Each becomes an ordinary bulk item (status 'uploaded') carrying
 * the listing's hint; matching starts when an App Creator opens the batch.
 * Nothing is matched, cleaned or published here.
 */
export async function runQueue({ db, bulk, sharp, seller, positions, limit, set, includeLots, includeNonPins = false, includeImaged = false, only = null, since = null, source = null, apply }) {
  assertEligible(seller, "queue");
  const candidates = await db.photosToQueue(seller.id, positions, Math.min(limit * 3, QUEUE_MAX * 3), set, { includeImaged, includeNonPins, only, ...(since ? { since } : {}), ...(source ? { source } : {}) });
  const stats = { considered: candidates.length, queued: 0, skippedLots: 0, skippedNotPins: 0, skippedPinHasImage: 0, notPrechecked: 0, alreadyInMatcher: 0, batchId: null };
  const chosen = [];
  const notPins = [];
  for (const c of candidates) {
    if (chosen.length >= limit) break;
    // Free catalogue pre-check: the pin already has a photo, so no AI match or Pixian is spent on it.
    if (skippedByPrecheck(c.item.catalogue_check, { includeImaged, includeNonPins: true })) { stats.skippedPinHasImage++; continue; }
    if (!includeNonPins) {
      const v = pinVerdict(c.item);
      if (!v.pin) { stats.skippedNotPins++; notPins.push({ id: c.id, reason: v.reason }); continue; }
    }
    if (!includeLots && looksLikeMultiPinListing(c.item.title)) { stats.skippedLots++; continue; }
    // Older extraction rules: re-derive from the stored originals now, so `reextract` isn't a prerequisite.
    if ((c.item.extractor_version ?? 0) < EXTRACTOR_VERSION) {
      const fresh = extractAttributes({ title: c.item.title, specifics: c.item.item_specifics ?? {}, description: c.item.description_text ?? "" });
      const kept = Object.fromEntries(Object.entries(fresh).filter(([, v]) => v !== null && v !== "" && !(Array.isArray(v) && v.length === 0)));
      c.item = { ...c.item, ...kept }; // a value found earlier is never replaced by "nothing found"
    }
    if (!c.item.catalogue_check || c.item.catalogue_check === "unchecked") stats.notPrechecked++;
    chosen.push(c);
  }
  if (apply) for (const n of notPins) await db.updatePhoto(n.id, { status: "rejected", error: `not a pin: ${n.reason}`.slice(0, 300) });
  const inMatcher = await bulk.existingHashes(chosen.map((c) => c.sha256));
  let fresh = chosen.filter((c) => {
    if (inMatcher.has(c.sha256)) { stats.alreadyInMatcher++; return false; }
    return true;
  });
  // Listing-first catalogue candidates for the matcher (database only, no AI).
  // A listing precheck already scored reuses its stored candidates; one it
  // hasn't seen is scored here, and a strong match to a pin that already has a
  // photo is then skipped before any AI is spent.
  Object.assign(stats, { textStrong: 0, textAmbiguous: 0, possibleNewPins: 0 });
  const kept = [];
  for (const c of fresh) {
    const check = c.item.catalogue_check;
    const stored = Array.isArray(c.item.catalogue_candidates) ? c.item.catalogue_candidates : [];
    const current = stored.length > 0 && stored.every((x) => typeof x?.score === "number" && x.v === PREMATCH_VERSION);
    if (check && check !== "unchecked" && (current || !db.queryPins)) {
      // Older precheck rows carry no scores: no candidates for the hint then.
      const scored = stored.filter((x) => typeof x?.score === "number");
      c.prematch = { candidates: scored, check, strong: check === "has_image" || check === "missing_image", sets: seriesOf(scored) };
    } else if (db.queryPins) {
      // Never checked, or checked by an older version of the scoring: score it now.
      c.prematch = await prematchItem(c.item, db.queryPins, { lexicon: db.characterLexicon ? await db.characterLexicon() : null });
      if (apply && c.item.id) {
        await db.updateItem(c.item.id, { catalogue_check: c.prematch.check, catalogue_candidates: c.prematch.candidates, catalogue_checked_at: new Date().toISOString() });
      }
      if (c.prematch.check === "has_image" && !includeImaged) { stats.skippedPinHasImage++; continue; }
    }
    if (c.prematch?.check === "possible_new_pin") stats.possibleNewPins++;
    else if (c.prematch?.strong) stats.textStrong++;
    else if (c.prematch) stats.textAmbiguous++;
    kept.push(c);
  }
  fresh = kept;
  stats.toQueue = fresh.length;
  if (!apply || fresh.length === 0) return stats;

  const batchId = await bulk.createBatch({
    title: `${seller.display_name} · ${new Date().toISOString().slice(0, 10)}${set ? ` · ${set}` : ""} (${fresh.length})`.slice(0, 120),
    supplier_name: seller.display_name.slice(0, 200),
    permission_basis: seller.permission_basis === "licence" ? "licence" : seller.permission_basis === "other" ? "other" : "written_permission",
    permission_public_display: !!seller.allow_public_display,
    permission_notes: `Authorised seller ${seller.platform}:${seller.platform_username} (authorised_sellers ${seller.id}). Evidence: ${seller.permission_evidence}`.slice(0, 2000),
  });
  stats.batchId = batchId;
  for (const c of fresh) {
    const original = await db.downloadPhoto(c.storage_path);
    const normalised = await sharp(original).rotate()
      .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 90 }).toBuffer({ resolveWithObject: true });
    const bulkItemId = await bulk.addItem(batchId, {
      original_filename: photoLabel(c.item, c),
      original_sha256: c.sha256,
      width: normalised.info.width,
      height: normalised.info.height,
      description: { hint: buildHint(c.item, c.prematch) },
    }, normalised.data);
    await db.updatePhoto(c.id, { status: "queued", bulk_batch_id: batchId, bulk_item_id: bulkItemId });
    stats.queued++;
  }
  return stats;
}

/**
 * reextract: re-derive attributes from the stored originals (title, item
 * specifics, description) for items made by an older EXTRACTOR_VERSION. No
 * eBay calls. Photos queued after this get the new hints.
 */
export async function runReextract({ db, seller, apply, log = () => {} }) {
  assertEligible(seller, "upload");
  const stats = { checked: 0, updated: 0 };
  for (let page = 0; ; page++) {
    const rows = await db.itemsBelowExtractor(seller.id, EXTRACTOR_VERSION, 500);
    if (!rows.length) break;
    for (const r of rows) {
      stats.checked++;
      if (apply) {
        await db.updateItem(r.id, extractAttributes({ title: r.title, specifics: r.item_specifics ?? {}, description: r.description_text ?? "" }));
        stats.updated++;
        if (stats.updated % 250 === 0) log(`reextract: ${stats.updated} updated`);
      }
    }
    if (!apply || rows.length < 500) break;
  }
  return stats;
}

// ── Listing-first catalogue match (no AI) ────────────────────────────────────
//
// A seller listing title ("Disney WDI D23 2019 Sidekicks Series Snow White and
// Dopey LE 300 pin") is close to a catalogue key: origin, year, series,
// characters and LE size. So the catalogue candidates come from the title and
// the structured fields first; the photo then only has to confirm which one.

/** Codes in listing titles and the words the catalogue may use for them instead. */
const CODE_SYNONYMS = {
  wdi: ["imagineering"], dec: ["employee center", "employee centre"], dssh: ["studio store hollywood", "el capitan"],
  dsf: ["soda fountain"], dlp: ["disneyland paris", "paris"], dlrp: ["disneyland paris"], wdw: ["walt disney world"],
  dlr: ["disneyland resort", "disneyland"], dca: ["california adventure"], tdr: ["tokyo disney"], hkdl: ["hong kong"],
  shdl: ["shanghai"], sdr: ["shanghai"], d23: ["d23"], ptd: ["pin trading"], cm: ["cast member"], ap: ["artist proof"],
  pp: ["pre-production", "pre production"], mog: ["mickeys of glendale", "glendale"], palm: ["pink a la mode"],
  shopping: ["disney shopping", "disney store"], dsj: ["disney store japan"], dsuk: ["disney store uk"],
  le: [], lr: [],
  // Release sources: scored (they help tell pins apart) but never searched on
  // their own, since the catalogue rarely has the word in a searchable field.
  auctions: ["disney auctions"], auction: ["disney auctions"], expo: ["d23 expo", "expo"],
  cast: ["cast member"], member: ["cast member"], employee: ["employee center", "employee centre"],
};
const LISTING_STOPWORDS = new Set([
  "disney", "pin", "pins", "badge", "limited", "edition", "release", "series", "and", "the", "with", "of", "a", "an",
  "in", "on", "w", "new", "rare", "htf", "official", "authentic", "genuine", "set", "collection", "exclusive",
  "for", "from", "by", "le", "lr", "oe", "card", "on-card", "nwt", "bnwt", "trading", "free", "uk", "seller", "jumbo",
  "box", "boxed", "sealed", "mint", "as", "at", "to", "is", "its",
]);
/**
 * Film and franchise words: real identifying words for people, but the
 * catalogue rarely stores them in a searchable field ("Zootopia", "Princess &
 * the Frog"), so they are searched last and never outrank a character.
 */
const FRANCHISE_WORDS = new Set([
  "zootopia", "princess", "frog", "mermaid", "little", "wonderland", "toy", "story", "winnie", "pooh", "lilo",
  "beauty", "beast", "sleeping", "frozen", "tangled", "monsters", "inc", "fantasia", "hercules", "aladdin", "dalmatians",
  "muppet", "muppets", "show", "nightmare", "before", "christmas", "nbc", "incredibles", "pixar", "marvel", "star", "wars",
  "anniversary", "classic", "movie", "film", "villains", "heroes", "hero", "vs",
]);
/** Bump when prematch scoring changes: candidates stored by an older version are recomputed. */
export const PREMATCH_VERSION = 2;

/** Lower-case words, "&" as "and", possessive 's dropped ("Disneyland's" → "disneyland"), punctuation removed. */
export function normaliseWords(text) {
  return String(text ?? "").toLowerCase().replace(/&/g, " and ").replace(/['’]s\b/g, "").replace(/['’]/g, "")
    .split(/[^a-z0-9]+/).filter(Boolean);
}

/** Crude singular: "jars" → "jar", "dalmatians" → "dalmatian" (not "glass", "boss"). */
function stem(w) {
  return w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
}

/** Optimal string alignment distance ≤ 1 (one insertion, deletion, substitution or swap). */
function withinOneEdit(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < s.length && s[i] === l[i]) i++;
  return s.slice(i) === l.slice(i + 1);
}

/**
 * Character names the catalogue knows, as single words and phrases
 * ("rabbit", "dr facilier", "judy hopps"), for listingKey. Built by the CLI
 * from the characters table; without it, no word is treated as a character.
 */
export function characterLexicon(names) {
  const words = new Set();
  for (const n of names ?? []) {
    for (const w of normaliseWords(n)) if (w.length >= 3 && !LISTING_STOPWORDS.has(w) && !FRANCHISE_WORDS.has(w)) words.add(w);
  }
  return words;
}

/**
 * The parts of a listing that identify the pin: distinctive words (each with
 * synonyms for codes; characters marked), plus year and LE size.
 */
export function listingKey(item, lexicon = null) {
  const nums = new Set([item.release_year, item.edition_size].filter(Boolean).map(String));
  const seen = new Set();
  const tokens = [];
  for (const w of normaliseWords(item.title)) {
    if (seen.has(w) || nums.has(w) || /^\d+$/.test(w) || (LISTING_STOPWORDS.has(w) && !CODE_SYNONYMS[w]?.length)) continue;
    if (/^le\d+$/.test(w) || /^(19|20)\d\d[a-z]+$/.test(w)) continue; // "le300", "2024hero" glued by the seller
    if (w.length < 3 && !CODE_SYNONYMS[w]) continue;
    seen.add(w);
    tokens.push({
      word: w,
      alternatives: [w, ...(CODE_SYNONYMS[w] ?? [])],
      code: !!CODE_SYNONYMS[w],
      franchise: FRANCHISE_WORDS.has(w),
      character: !!lexicon?.has(w) && !CODE_SYNONYMS[w],
    });
  }
  // Words glued to a year ("2024Hero") are still words.
  for (const m of String(item.title ?? "").matchAll(/\b(?:19|20)\d\d([A-Za-z]{3,})\b/g)) {
    const w = m[1].toLowerCase();
    if (!seen.has(w) && !LISTING_STOPWORDS.has(w)) { seen.add(w); tokens.push({ word: w, alternatives: [w], code: false, franchise: FRANCHISE_WORDS.has(w), character: !!lexicon?.has(w) }); }
  }
  return { tokens, year: item.release_year ?? null, editionSize: item.edition_size ?? null };
}

/** The words a catalogue pin is described by, with the forms a listing word may match. */
function pinText(pin) {
  const words = normaliseWords([pin.title, pin.collection, pin.brand, pin.origin, pin.main_character, pin.all_characters].filter(Boolean).join(" "));
  return { joined: ` ${words.join(" ")} `, stems: new Set(words.map(stem)), compact: words.join(""), words };
}

function tokenHits(t, text) {
  if (t.alternatives.some((a) => text.joined.includes(` ${normaliseWords(a).join(" ")} `))) return true;
  if (text.stems.has(stem(t.word))) return true;                                  // jar ↔ jars
  if (t.word.length >= 6 && text.compact.includes(t.word)) return true;            // filmstrip ↔ film strip
  if (t.word.length >= 5 && !t.code) {                                             // adrobs ↔ adorbs
    for (const w of text.words) if (w[0] === t.word[0] && w.length >= 5 && withinOneEdit(stem(w), stem(t.word))) return true;
  }
  return false;
}

/** The pin's own characters, as word lists ("Dr. Facilier" → ["dr", "facilier"]). */
function pinCharacters(pin) {
  return [pin.main_character, ...String(pin.all_characters ?? "").split(/[;,]/)]
    .map((c) => normaliseWords(c).filter((w) => w.length >= 3 && !LISTING_STOPWORDS.has(w)))
    .filter((ws) => ws.length);
}

/** How well one catalogue pin fits the listing (≈ 0–2.2, higher is better). */
export function scoreCandidate(key, pin) {
  return scoreDetail(key, pin).score;
}

function scoreDetail(key, pin) {
  const text = pinText(pin);
  // Franchise words count half: "Winnie the Pooh" in a Rabbit listing names the film, not the pin.
  const weight = (t) => (t.franchise ? 0.5 : t.character ? 1.5 : 1);
  const total = key.tokens.reduce((n, t) => n + weight(t), 0);
  const hits = key.tokens.filter((t) => tokenHits(t, text));
  const coverage = total ? hits.reduce((n, t) => n + weight(t), 0) / total : 0;
  let score = coverage;
  // The pin's own character is named in the listing ("Rabbit", "Roo", "Facilier").
  const listed = new Set(key.tokens.map((t) => stem(t.word)));
  // And the other way round: how much of the pin's own title the listing names.
  // "Chip & Dale" (collection "…Sleeping Beauty's Castle") names nothing the
  // listing says; "Sleeping Beauty Castle" names it all.
  const titleWords = [...new Set(normaliseWords(pin.title).filter((w) => w.length >= 3 && !LISTING_STOPWORDS.has(w) && !/^\d+$/.test(w)))];
  if (titleWords.length) {
    const named = titleWords.filter((w) => listed.has(stem(w)) || key.tokens.some((t) => tokenHits(t, { joined: ` ${w} `, stems: new Set([stem(w)]), compact: w, words: [w] })));
    score += 0.3 * (named.length / titleWords.length);
  }
  const named = pinCharacters(pin).some((ws) => ws.some((w) => !FRANCHISE_WORDS.has(w) && listed.has(stem(w))));
  if (named) score += 0.25;
  if (key.editionSize && pin.limited_edition_size) score += pin.limited_edition_size === key.editionSize ? 0.35 : -0.5;
  if (key.year && pin.release_year) {
    const d = Math.abs(pin.release_year - key.year);
    score += d === 0 ? 0.15 : d === 1 ? 0 : -0.25;
  }
  return { score: Math.round(score * 1000) / 1000, coverage: Math.round(coverage * 1000) / 1000 };
}

/** A catalogue photo that counts as approved (hotlinked eBay fallbacks don't), as in bulkImages/pipeline.ts. */
function approvedImage(url) {
  try { return !!url && !/(^|\.)ebayimg\.com$/i.test(new URL(url).hostname); } catch { return false; }
}

export const TEXT_STRONG = 0.9;
export const TEXT_LEAD = 0.2;
export const TEXT_WEAK = 0.45;

/** Search words, best first: characters, then other distinctive words (longest first), film names last. */
export function searchWords(key) {
  const rank = (t) => (t.character ? 0 : t.franchise ? 2 : 1);
  return [...key.tokens].filter((t) => !t.code && t.word.length >= 3)
    .sort((a, b) => rank(a) - rank(b) || b.word.length - a.word.length)
    .map((t) => t.word);
}

/**
 * Catalogue candidates for one listing. `queryPins` runs the database queries
 * (see the CLI: an LE size, a year range and/or words that must all appear in
 * a catalogue field; at most 300 rows each). Several narrow queries rather
 * than one broad one, so a common LE size or year can't crowd the pin out:
 *   - the LE size with each of the top three words (no year: catalogue years drift),
 *   - the top two words, each within the year ±1,
 *   - the top two words together,
 *   - the LE size and year ±1 alone (the series' siblings).
 */
export async function prematchItem(item, queryPins, { keep = 8, lexicon = null } = {}) {
  const key = listingKey(item, lexicon);
  const words = searchWords(key);
  const years = key.year ? [key.year - 1, key.year + 1] : null;
  const queries = [];
  if (key.editionSize) for (const w of words.slice(0, 3)) queries.push(queryPins({ editionSize: key.editionSize, words: [w] }));
  if (years) for (const w of words.slice(0, 2)) queries.push(queryPins({ words: [w], years }));
  if (words.length >= 2) queries.push(queryPins({ words: words.slice(0, 2) }));
  if (key.editionSize) queries.push(queryPins({ editionSize: key.editionSize, years }));
  if (!key.editionSize && !years && words.length === 1) queries.push(queryPins({ words }));
  const pins = new Map();
  // A query that failed (e.g. a database timeout) is not "nothing found".
  let failed = 0;
  const lists = await Promise.all(queries.map((q) => Promise.resolve(q).catch((err) => {
    failed++;
    console.warn(String(err?.message ?? err).slice(0, 200));
    return [];
  })));
  // A query the database layer chose not to run (null, e.g. words too short for
  // the index) means the catalogue wasn't fully searched either.
  const skipped = lists.filter((l) => l === null).length;
  for (const list of lists) for (const p of list ?? []) pins.set(p.pinhunt_id, p);
  const ranked = [...pins.values()]
    .map((p) => ({ pinhuntId: p.pinhunt_id, ...scoreDetail(key, p), hasImage: approvedImage(p.image_url), collection: p.collection || null, v: PREMATCH_VERSION }))
    .sort((a, b) => b.score - a.score || b.coverage - a.coverage)
    .slice(0, keep);
  const top = ranked[0];
  const second = ranked[1];
  const lead = top ? top.score - (second?.score ?? 0) : 0;
  // Clear: well ahead, or the only candidate with every distinctive word of the title.
  // With a failed query the picture is incomplete: keep what was found as
  // matcher candidates, but claim nothing ("unchecked": never skipped,
  // never drafted as a new pin, checked again by the next precheck).
  const strong = !failed && !!top && top.score >= TEXT_STRONG
    && (lead >= TEXT_LEAD - 1e-9 || (top.coverage === 1 && (second?.coverage ?? 0) < 1 && lead > 0));
  for (const r of ranked) delete r.coverage;
  const check = failed
    ? "unchecked"
    : !top || top.score < TEXT_WEAK
      // Nothing found, but a search was skipped: not checked, so never a "new pin".
      ? (skipped ? "unchecked" : "possible_new_pin")
      : strong ? (top.hasImage ? "has_image" : "missing_image") : "ambiguous";
  return { candidates: ranked, check, strong, sets: seriesOf(ranked), ...(failed ? { failedQueries: failed } : {}), ...(skipped ? { skippedQueries: skipped } : {}) };
}

/**
 * The catalogue series the best candidates belong to (at most two), so the
 * matcher shortlists the whole series and the photo picks the sibling
 * ("Paint Jars — Rabbit" vs "— Pooh"; "The Electric Mayhem" for Dr. Teeth).
 */
export function seriesOf(candidates) {
  const out = [];
  for (const c of candidates.slice(0, 3)) {
    if (c.collection && c.score >= 0.6 && !out.includes(c.collection) && !/^(unknown series|multiple)$/i.test(c.collection)) out.push(c.collection);
    if (out.length === 2) break;
  }
  return out;
}

// ── New-pin drafts for admin review (#813) ──────────────────────────────────
//
// A listing that matches no catalogue pin (precheck: possible_new_pin) and
// carries enough detail becomes a pin submission: the same queue an admin
// already reviews (Admin → submissions → Approve & add to catalogue). Nothing
// is public until an admin approves it; on approval the seller's credit is
// recorded with the new pin's photo (migration 092).

const DRAFT_EDITION = {
  "Limited Edition": "limited_edition", "Limited Release": "limited_release", "Open Edition": "open_edition",
  "Mystery": "mystery", "Hidden Mickey": "hidden_disney",
};

/** The public credit for a seller, or null when they don't allow public display. */
export function sellerCredit(seller) {
  if (!seller?.allow_public_display) return null;
  const credit = String(seller.attribution_text ?? "").trim() || String(seller.display_name ?? "").trim();
  return credit ? credit.slice(0, 120) : null;
}

/**
 * Whether a listing has enough to become a draft, and the pin_submissions
 * fields if so. Enough = a pin name, a set/series or character, and an LE
 * size or a release year. Lots and non-pins never become drafts.
 */
export function draftFromItem(item, seller) {
  if (item.catalogue_check !== "possible_new_pin") return { ok: false, reason: "not_possible_new_pin" };
  if (!pinVerdict(item).pin) return { ok: false, reason: "not_a_pin" };
  if (looksLikeMultiPinListing(item.title ?? "")) return { ok: false, reason: "lot" };
  const name = String(item.pin_name || pinNameFromTitle(item.title ?? "") || "").trim();
  const characters = Array.isArray(item.characters) ? item.characters.filter(Boolean) : [];
  const group = item.set_name || item.series || (characters.length ? characters.join(", ") : null);
  const year = Number.isInteger(item.release_year) && item.release_year >= 1900 && item.release_year <= 2030 ? item.release_year : null;
  const size = Number.isInteger(item.edition_size) && item.edition_size > 0 ? item.edition_size : null;
  if (!name) return { ok: false, reason: "no_name" };
  if (!group) return { ok: false, reason: "no_set_or_character" };
  if (!size && !year) return { ok: false, reason: "no_edition_or_year" };
  return {
    ok: true,
    row: {
      proposed_name: name.slice(0, 200),
      brand: String(item.manufacturer || "Disney").slice(0, 200),
      series_name: item.set_name || item.series || null,
      release_location: item.release_location || null,
      release_year: year,
      edition_type: DRAFT_EDITION[item.edition_type] ?? (size ? "limited_edition" : "unknown"),
      edition_size: size,
      character_names: characters.length ? characters.slice(0, 6) : null,
      notes: `From authorised seller ${seller.display_name} (${seller.platform}:${seller.platform_username}), listing ${item.external_id}: ${item.title ?? ""}`.slice(0, 2000),
      status: "submitted",
      source: "authorised_seller",
      seller_item_id: item.id,
      credit_text: sellerCredit(seller),
    },
  };
}

/**
 * drafts: turn possible-new-pin listings into pin submissions for admin
 * review. Uses the listing's main stored photo (position 0, else the first
 * stored one). Dry run unless apply; never drafts the same listing twice.
 */
export async function runDrafts({ db, sharp, seller, submittedBy, limit, apply }) {
  assertEligible(seller, "queue");
  if (!submittedBy || !/^[0-9a-f-]{36}$/i.test(submittedBy)) {
    throw new Error("--submitted-by <your profile id> is required: drafts are submitted in your name and reviewed in Admin.");
  }
  // Drafts are submitted in this profile's name: it must be an admin (same rule as
  // bulk-images-publish.mjs --published-by). Checked on dry runs too, so a wrong id shows early.
  if (!(await db.isAdminProfile(submittedBy))) {
    throw new Error(`--submitted-by ${submittedBy} isn't an admin profile here: drafts are only submitted in an admin's name.`);
  }
  const items = await db.itemsForDrafts(seller.id, limit);
  const stats = { considered: items.length, drafted: 0, skipped: {}, examples: [] };
  const skip = (reason) => { stats.skipped[reason] = (stats.skipped[reason] ?? 0) + 1; };
  for (const item of items) {
    const d = draftFromItem(item, seller);
    if (!d.ok) { skip(d.reason); continue; }
    const photos = (item.photos ?? []).filter((p) => ["stored", "queued"].includes(p.status) && p.storage_path)
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const photo = photos[0];
    if (!photo) { skip("no_stored_photo"); continue; }
    if (stats.examples.length < 10) stats.examples.push(`${d.row.proposed_name} · ${d.row.series_name ?? d.row.character_names?.join(", ")} · ${d.row.edition_size ? `LE ${d.row.edition_size}` : d.row.release_year}`);
    if (apply) {
      const original = await db.downloadPhoto(photo.storage_path);
      const jpeg = await sharp(original).rotate().jpeg({ quality: 90 }).toBuffer();
      const frontPath = `${submittedBy}/seller-${item.id}.jpg`;
      await db.uploadSubmissionPhoto(frontPath, jpeg);
      await db.insertSubmission({
        ...d.row,
        submitted_by: submittedBy,
        front_image_path: frontPath,
        seller_photo_id: photo.id,
        rights_confirmed_at: new Date().toISOString(),
      });
    }
    stats.drafted++;
  }
  return stats;
}

