/**
 * Pin & Pop catalogue: field mapping, CSV parsing, API client and database
 * writer. Shared by scripts/import-pinandpop.mjs (CSV seed, full refresh) and
 * the admin sync route (src/routes/pinandpop-sync.ts).
 *
 * Licence (Pin & Pop Data & Image License Agreement v1.3):
 *  - Visible attribution: PINANDPOP_ATTRIBUTION, shown wherever P&P data is.
 *  - cover_image may never be shown publicly. It is stored only as an
 *    admin/scan reference pin_images row (public_display_allowed = false,
 *    enforced by the 042 check constraint). pins.image_url is never set from it.
 *  - No redistribution of the dataset: nothing here exports it.
 *
 * Identity: pinhunt_id is derived from the Pin & Pop id
 * (PHUK-1xxxxxxx = 10,000,000 + P&P id). It never changes, re-runs are
 * idempotent, and it can't collide with ids minted by next_pinhunt_id(),
 * which are far below 10,000,000.
 */

import { charactersForPin } from "./pinandpop-characters.mjs";

export const PINANDPOP_SOURCE = "pin_and_pop";
export const PINANDPOP_ATTRIBUTION = "Pin data provided by Pin & Pop (pinandpop.com)";
export const PINANDPOP_API_BASE = "https://pinandpop.com/api/v1";
export const PINHUNT_ID_OFFSET = 10_000_000;
const SET_KEY_PREFIX = "pin_and_pop | ";

// ── identity ────────────────────────────────────────────────────────────────

export function pinhuntIdFor(ppId) {
  const n = Number(ppId);
  if (!Number.isInteger(n) || n <= 0 || n >= PINHUNT_ID_OFFSET) throw new Error(`invalid Pin & Pop id: ${ppId}`);
  return `PHUK-${String(PINHUNT_ID_OFFSET + n).padStart(8, "0")}`;
}

/** PHUK-10012345 → 12345; anything not in the Pin & Pop range → null. */
export function ppIdFromPinhuntId(pinhuntId) {
  const m = /^PHUK-(\d{8})$/.exec(String(pinhuntId ?? ""));
  if (!m) return null;
  const n = Number(m[1]) - PINHUNT_ID_OFFSET;
  return n > 0 ? n : null;
}

// ── field mapping ───────────────────────────────────────────────────────────

const clean = (v) => {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, " ").trim();
  return s.length ? s : null;
};

/** "OE" | "LR" | "LE" | "LE 300" | null → edition_type + limited_edition_size. */
export function parseEdition(code) {
  const c = clean(code);
  if (!c) return { edition_type: null, limited_edition_size: null };
  const up = c.toUpperCase();
  if (up === "OE") return { edition_type: "Open Edition", limited_edition_size: null };
  if (up === "LR") return { edition_type: "Limited Release", limited_edition_size: null };
  const le = /^LE(?:\s+([\d,]+))?$/.exec(up);
  if (le) {
    const size = le[1] ? Number(le[1].replace(/,/g, "")) : null;
    return { edition_type: "Limited Edition", limited_edition_size: Number.isFinite(size) && size > 0 ? size : null };
  }
  return { edition_type: c, limited_edition_size: null };
}

/** https://pinandpop.com/series/<slug> → <slug>; otherwise null. */
export function seriesSlug(seriesUrl) {
  const m = /\/series\/([^/?#]+)\/?$/.exec(String(seriesUrl ?? "").trim());
  return m ? decodeURIComponent(m[1]).toLowerCase() : null;
}

export const setKeyFor = (slug) => (slug ? SET_KEY_PREFIX + slug : null);

function parseYear(v) {
  const s = clean(v);
  if (!s || !/^\d{4}$/.test(s)) return null;
  const y = Number(s);
  return y >= 1950 && y <= 2100 ? y : null;
}

/** "2024-06-14T10:22:01.000000Z" or "2018-09-23 20:49:13" (UTC) → ISO string | null. */
function parseAddedAt(v) {
  const s = clean(v);
  if (!s) return null;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s) ? s.replace(" ", "T") + "Z" : s;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * One CSV row or API item → normalised record, or { problem } when it can't
 * be imported. The same function handles both sources so they stay identical.
 */
export function normalisePinAndPop(raw) {
  const id = Number(String(raw?.id ?? "").trim());
  if (!Number.isInteger(id) || id <= 0) return { problem: "invalid id" };
  const name = clean(raw.name);
  if (!name) return { problem: "missing name", id };
  const slug = seriesSlug(raw.series_url);
  return {
    id,
    name,
    series: clean(raw.series),
    seriesSlug: slug,
    seriesUrl: clean(raw.series_url),
    origin: clean(raw.origin),
    edition: clean(raw.edition),
    releaseYear: parseYear(raw.release_year),
    coverImage: clean(raw.cover_image),
    url: clean(raw.url),
    addedAt: parseAddedAt(raw.added_at),
  };
}

/** Normalised record → pins row (upsert on pinhunt_id). */
export function toPinRow(p, now = new Date().toISOString()) {
  const { edition_type, limited_edition_size } = parseEdition(p.edition);
  return {
    pinhunt_id: pinhuntIdFor(p.id),
    title: p.name,
    brand: "Disney",
    // NOT NULL column; "" makes the app fall back to "Uncategorised".
    collection: p.series ?? "",
    normalised_series: setKeyFor(p.seriesSlug),
    origin: p.origin,
    retailer: p.origin,
    edition_type,
    limited_edition_size,
    release_year: p.releaseYear,
    image_url: null, // licence: cover images are never public
    source_url: p.url,
    external_identifiers: { [PINANDPOP_SOURCE]: String(p.id) },
    verification_status: "verified",
    status: "active",
    catalogue_status: "active",
    is_searchable: true,
    archived_at: null,
    catalogue_source: PINANDPOP_SOURCE,
    catalogue_updated_at: now,
    is_seed_record: false,
    is_user_submitted: false,
    needs_front_image: true,
    raw_import_data: {
      source: PINANDPOP_SOURCE,
      id: p.id,
      name: p.name,
      series: p.series,
      series_url: p.seriesUrl,
      origin: p.origin,
      edition: p.edition,
      release_year: p.releaseYear,
      url: p.url,
      added_at: p.addedAt,
    },
  };
}

/** Normalised records of one series → pin_sets row (upsert on normalised_series). */
export function toSetRow(members) {
  const first = members[0];
  const years = members.map((m) => m.releaseYear).filter((y) => y != null);
  return {
    normalised_series: setKeyFor(first.seriesSlug),
    set_name: first.series ?? first.seriesSlug,
    original_source_name: first.series,
    release_year: years.length ? Math.min(...years) : null,
    released_pin_count: members.length,
    source_url: first.seriesUrl,
    source_record_id: first.seriesSlug,
    catalogue_source: PINANDPOP_SOURCE,
    is_legacy_v1: false,
  };
}

/** Reference-only image row: admin review and scan matching, never public. */
export function toReferenceImageRow(pinUuid, p) {
  if (!p.coverImage) return null;
  return {
    pin_id: pinUuid,
    image_url: p.coverImage,
    image_type: "reference",
    source: PINANDPOP_SOURCE,
    source_record_id: String(p.id),
    status: "approved",
    public_display_allowed: false,
    attribution_required: true,
    is_primary: false,
    uploaded_by: null,
    description: "Pin & Pop reference image (internal use only, licence v1.3)",
  };
}

// ── CSV (RFC 4180: quoted fields, "" escapes, newlines inside quotes) ─────────

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows;
  if (!header) return [];
  const cols = header.map((h) => h.replace(/^﻿/, "").trim());
  return body.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i] ?? ""])));
}

export const PINANDPOP_CSV_COLUMNS = ["id", "name", "series", "origin", "edition", "release_year", "cover_image", "url", "series_url", "added_at"];

// ── API client: bearer auth, ≤60 req/min, retries with backoff ──────────────

export class PinAndPopApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/**
 * @param {{ token: string, fetchImpl?: typeof fetch, minIntervalMs?: number,
 *           maxRetries?: number, sleep?: (ms:number)=>Promise<void>, now?: ()=>number,
 *           baseUrl?: string, timeoutMs?: number }} opts
 */
export function createPinAndPopClient(opts) {
  const {
    token,
    fetchImpl = globalThis.fetch,
    minIntervalMs = 1000, // documented limit is 60/min
    maxRetries = 5,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    now = () => Date.now(),
    baseUrl = PINANDPOP_API_BASE,
    timeoutMs = 30_000,
  } = opts;
  if (!token) throw new PinAndPopApiError("PINANDPOP_API_TOKEN is not set", 0);
  let nextSlot = 0;
  let requests = 0;

  async function throttle() {
    const t = now();
    if (t < nextSlot) await sleep(nextSlot - t);
    nextSlot = Math.max(t, nextSlot) + minIntervalMs;
  }

  async function getJson(pathAndQuery) {
    for (let attempt = 0; ; attempt++) {
      await throttle();
      requests++;
      let res;
      try {
        res = await fetchImpl(baseUrl + pathAndQuery, {
          headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "User-Agent": "PinHunt-catalogue-sync/1.0" },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        if (attempt >= maxRetries) throw new PinAndPopApiError(`network error: ${err?.message ?? err}`, 0);
        await sleep(Math.min(2 ** attempt * 1000, 30_000));
        continue;
      }
      if (res.ok) return res.json();
      if (res.status === 429 || res.status >= 500) {
        if (attempt >= maxRetries) throw new PinAndPopApiError(`Pin & Pop API ${res.status} after ${attempt + 1} attempts`, res.status);
        const retryAfter = Number(res.headers.get("retry-after"));
        const wait = res.status === 429
          ? (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60_000)
          : Math.min(2 ** attempt * 1000, 30_000);
        await sleep(wait);
        continue;
      }
      // 401 bad token, 403 missing pins:read, 404, 422 bad params: not retryable.
      const body = await res.text().catch(() => "");
      throw new PinAndPopApiError(`Pin & Pop API ${res.status}: ${body.slice(0, 200)}`, res.status);
    }
  }

  /** Yields pages of raw items, sorted by id ascending, following next_cursor. */
  async function* pages({ idAfter = null, perPage = 200, maxPages = Infinity } = {}) {
    const q = new URLSearchParams({ per_page: String(perPage) });
    if (idAfter != null) q.set("id_after", String(idAfter));
    let path = `/pins?${q}`;
    for (let n = 0; n < maxPages; n++) {
      const body = await getJson(path);
      const data = Array.isArray(body?.data) ? body.data : [];
      const cursor = body?.meta?.next_cursor ?? null;
      yield { items: data, hasMore: Boolean(cursor) };
      if (!cursor) return;
      const next = new URLSearchParams({ per_page: String(perPage), cursor });
      if (idAfter != null) next.set("id_after", String(idAfter));
      path = `/pins?${next}`;
    }
  }

  return { getJson, pages, getPin: (id) => getJson(`/pins/${Number(id)}`), get requestCount() { return requests; } };
}

// ── database writer (service-role supabase client) ──────────────────────────

const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

async function must(promise, what) {
  const { data, error } = await promise;
  if (error) throw new Error(`${what}: ${error.message}`);
  return data;
}

/** Highest Pin & Pop id already stored (pinhunt_id is zero-padded, so text order = numeric order). */
export async function highestStoredPinAndPopId(supabase) {
  const rows = await must(
    supabase.from("pins").select("pinhunt_id").eq("catalogue_source", PINANDPOP_SOURCE)
      .order("pinhunt_id", { ascending: false }).limit(1),
    "read highest id",
  );
  return rows?.length ? ppIdFromPinhuntId(rows[0].pinhunt_id) : null;
}

/** Makes sure the catalogue_sources row carries the licence terms (images stay private). */
export async function ensurePinAndPopSource(supabase) {
  await must(supabase.from("catalogue_sources").upsert({
    id: PINANDPOP_SOURCE,
    display_name: "Pin & Pop",
    attribution_text: PINANDPOP_ATTRIBUTION,
    rights_basis: "Pin & Pop Data & Image License Agreement v1.3 (API + Images + Data tier)",
    exact_license_variant: "v1.3",
    public_display_allowed: false,
    storage_allowed: false,
    app_use_allowed: true,
    attribution_required: true,
    notes: "Pin data may be shown with visible attribution. cover_image URLs are internal only (admin review, scan matching); never shown publicly, never copied to storage. No redistribution of the dataset.",
  }, { onConflict: "id" }), "update catalogue_sources");
}

/** JSON with object keys sorted, so a stored jsonb value compares equal to the record it came from. */
function stableJson(value) {
  return JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : v));
}

/**
 * Key in raw_import_data that the full refresh adds when it archives a pin
 * because Pin & Pop stopped listing it, holding what to restore
 * ({ at, catalogue_status, is_searchable }). A pin archived with this key
 * comes back when Pin & Pop lists it again; a pin archived any other way (by
 * an admin) stays archived. To keep a refresh-archived pin archived for good,
 * remove the key from its raw_import_data.
 */
export const REFRESH_ARCHIVED_KEY = "refresh_archived";

// Columns a re-read never changes on a pin that's already stored: its photo
// (a linked Collectible PinTrader photo or an approved contributed one) and
// the decisions people or an earlier refresh made about it (hidden, archived,
// verification). Only brand-new pins get the defaults from toPinRow.
const KEPT_ON_STORED_PINS = ["image_url", "needs_front_image", "verification_status", "status", "catalogue_status", "is_searchable", "archived_at"];
const withoutKept = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => !KEPT_ON_STORED_PINS.includes(k)));

/**
 * Only the set fields that differ from what's stored, or null. The year only
 * moves earlier: a batch can hold part of a set, so its earliest year isn't
 * the set's. released_pin_count is left to recountSets / syncSetCounts.
 */
function setChanges(stored, row) {
  const patch = {};
  for (const k of ["set_name", "original_source_name", "source_url", "source_record_id"]) {
    if ((stored[k] ?? null) !== (row[k] ?? null)) patch[k] = row[k];
  }
  if (row.release_year != null && (stored.release_year == null || row.release_year < stored.release_year)) patch.release_year = row.release_year;
  return Object.keys(patch).length ? patch : null;
}

/**
 * Writes normalised records: pins, sets, set memberships, external ids and
 * reference images. Idempotent, and it only writes what changed:
 *
 * - a pin already stored is rewritten only when what Pin & Pop says about it
 *   (raw_import_data) changed, and even then its photo, status, visibility and
 *   archive state stay as they are;
 * - a set is updated only when its name, link or earliest year changed;
 * - a reference image is updated in place (same id) when its URL changed, so
 *   the picture index (085, which cascades from pin_images) keeps every
 *   description whose picture didn't change;
 * - memberships move only when a pin's series changed, and only away from its
 *   old Pin & Pop set; missing memberships and external ids are re-added;
 * - a changed cover goes back to the status a new reference image gets.
 *
 * `fresh` (empty catalogue, first import) skips every read and inserts. Returns counts.
 */
export async function writePinAndPopBatch(supabase, records, { now = new Date().toISOString(), batchSize = 500, fresh = false } = {}) {
  // Filters like .in("pin_id", [...]) go in the URL: keep each one well under ~8 KB.
  const IN_CHUNK = 150;
  const stats = { pins: 0, unchanged: 0, sets: 0, setsUpdated: 0, memberships: 0, externalIds: 0, images: 0, imagesUpdated: 0, restored: 0, archivedStillListed: 0 };
  if (!records.length) return stats;

  // Sets first, so memberships can reference them.
  const bySet = new Map();
  for (const r of records) if (r.seriesSlug) (bySet.get(r.seriesSlug) ?? bySet.set(r.seriesSlug, []).get(r.seriesSlug)).push(r);
  const setIds = new Map();
  for (const group of chunk([...bySet.values()], 80)) {
    const keys = group.map((g) => setKeyFor(g[0].seriesSlug));
    const existing = await must(
      supabase.from("pin_sets").select("id, normalised_series, set_name, original_source_name, source_url, source_record_id, release_year")
        .in("normalised_series", keys),
      "read sets",
    );
    const known = new Map((existing ?? []).map((s) => [s.normalised_series, s]));
    const rows = group.map(toSetRow);
    const newSets = rows.filter((r) => !known.has(r.normalised_series));
    for (const r of rows) {
      const stored = known.get(r.normalised_series);
      if (!stored) continue;
      setIds.set(r.normalised_series, stored.id);
      const patch = setChanges(stored, r);
      if (patch) {
        await must(supabase.from("pin_sets").update(patch).eq("id", stored.id), "update set");
        stats.setsUpdated++;
      }
    }
    if (newSets.length) {
      await must(supabase.from("pin_sets").upsert(newSets, { onConflict: "normalised_series" }), "upsert sets");
      const ids = await must(supabase.from("pin_sets").select("id, normalised_series").in("normalised_series", newSets.map((r) => r.normalised_series)), "read set ids");
      for (const s of ids ?? []) setIds.set(s.normalised_series, s.id);
    }
    stats.sets += group.length;
  }

  for (const part of chunk(records, batchSize)) {
    const pinRows = part.map((r) => toPinRow(r, now));
    const stored = new Map(); // pinhunt_id → { id, raw_import_data, archived_at }
    if (!fresh) {
      for (const ids of chunk(pinRows.map((r) => r.pinhunt_id), IN_CHUNK)) {
        const rows = await must(supabase.from("pins").select("id, pinhunt_id, raw_import_data, archived_at").in("pinhunt_id", ids), "read stored pins");
        for (const row of rows ?? []) stored.set(row.pinhunt_id, row);
      }
    }
    const newRows = pinRows.filter((r) => !stored.has(r.pinhunt_id));
    // A refresh-archived pin differs from its record by the marker alone, so
    // it lands here: restored if still archived, marker cleared if an admin
    // has already brought it back.
    // Edited and restored pins are written in separate requests: a bulk
    // upsert's rows must all have the same columns (PostgREST rejects the
    // batch otherwise), and only restored pins carry status and visibility.
    const editedRows = [];
    const restoredRows = [];
    for (const r of pinRows) {
      const s = stored.get(r.pinhunt_id);
      if (!s || stableJson(s.raw_import_data) === stableJson(r.raw_import_data)) continue;
      const marker = s.archived_at ? s.raw_import_data?.[REFRESH_ARCHIVED_KEY] : null;
      if (!marker) { editedRows.push(withoutKept(r)); continue; }
      restoredRows.push({
        ...withoutKept(r),
        catalogue_status: marker.catalogue_status && marker.catalogue_status !== "archived" ? marker.catalogue_status : "active",
        is_searchable: marker.is_searchable ?? true,
        archived_at: null,
      });
    }
    stats.restored += restoredRows.length;
    const changedRows = [...editedRows, ...restoredRows];
    stats.unchanged += pinRows.length - newRows.length - changedRows.length;
    for (const s of stored.values()) if (s.archived_at && !s.raw_import_data?.[REFRESH_ARCHIVED_KEY]) stats.archivedStillListed++;

    const uuidByPh = new Map([...stored.values()].map((s) => [s.pinhunt_id, s.id]));
    for (const rows of [newRows, editedRows, restoredRows]) {
      if (!rows.length) continue;
      const saved = await must(supabase.from("pins").upsert(rows, { onConflict: "pinhunt_id" }).select("id, pinhunt_id"), "upsert pins");
      for (const s of saved ?? []) uuidByPh.set(s.pinhunt_id, s.id);
      stats.pins += saved?.length ?? 0;
    }

    // New and changed pins (a changed pin's series may have moved).
    const written = new Set([...newRows, ...changedRows].map((r) => r.pinhunt_id));
    const writtenRecs = part.filter((r) => written.has(pinhuntIdFor(r.id)));

    // A changed pin whose series moved leaves its old Pin & Pop set (and only that set).
    const moved = writtenRecs
      .map((r) => ({ r, oldKey: setKeyFor(seriesSlug(stored.get(pinhuntIdFor(r.id))?.raw_import_data?.series_url)) }))
      .filter(({ r, oldKey }) => oldKey && oldKey !== setKeyFor(r.seriesSlug));
    if (moved.length) {
      const oldSets = new Map();
      for (const keys of chunk([...new Set(moved.map((m) => m.oldKey))], IN_CHUNK)) {
        const rows = await must(supabase.from("pin_sets").select("id, normalised_series").in("normalised_series", keys), "read old sets");
        for (const s of rows ?? []) oldSets.set(s.normalised_series, s.id);
      }
      for (const { r, oldKey } of moved) {
        const setId = oldSets.get(oldKey);
        const pinId = uuidByPh.get(pinhuntIdFor(r.id));
        if (!setId || !pinId) continue;
        await must(supabase.from("pin_set_memberships").delete().eq("pin_id", pinId).eq("set_id", setId), "leave old set");
      }
    }
    // Memberships and external ids: every pin in the batch should have its
    // Pin & Pop set membership and its external id. Stored pins are checked
    // (reads only) so rows an interrupted run left missing come back; only the
    // missing ones are written.
    const storedUuids = [...stored.values()].map((s) => s.id);
    const haveMembership = new Set();
    const haveExt = new Set();
    if (storedUuids.length) {
      for (const ids of chunk(storedUuids, IN_CHUNK)) {
        const rows = await must(supabase.from("pin_set_memberships").select("pin_id, set_id").in("pin_id", ids), "read memberships");
        for (const m of rows ?? []) haveMembership.add(`${m.pin_id}|${m.set_id}`);
      }
      const storedExtIds = part.filter((r) => stored.has(pinhuntIdFor(r.id))).map((r) => String(r.id));
      for (const ids of chunk(storedExtIds, IN_CHUNK)) {
        const rows = await must(supabase.from("pin_external_ids").select("external_id").eq("source", PINANDPOP_SOURCE).in("external_id", ids), "read external ids");
        for (const e of rows ?? []) haveExt.add(e.external_id);
      }
    }
    const memberships = part
      .filter((r) => r.seriesSlug && setIds.has(setKeyFor(r.seriesSlug)))
      .map((r) => ({ pin_id: uuidByPh.get(pinhuntIdFor(r.id)), set_id: setIds.get(setKeyFor(r.seriesSlug)) }))
      .filter((m) => m.pin_id && !haveMembership.has(`${m.pin_id}|${m.set_id}`));
    if (memberships.length) {
      await must(supabase.from("pin_set_memberships").upsert(memberships, { onConflict: "pin_id,set_id", ignoreDuplicates: true }), "insert memberships");
    }
    stats.memberships += memberships.length;

    const ext = part.map((r) => ({ pin_id: uuidByPh.get(pinhuntIdFor(r.id)), source: PINANDPOP_SOURCE, external_id: String(r.id) }))
      .filter((e) => e.pin_id && !haveExt.has(e.external_id));
    if (ext.length) await must(supabase.from("pin_external_ids").upsert(ext, { onConflict: "source,external_id", ignoreDuplicates: true }), "upsert external ids");
    stats.externalIds += ext.length;

    // Reference images. Checked for every stored pin, changed or not, because
    // raw_import_data doesn't hold the cover URL, and so a pin left without its
    // image (an interrupted run) gets it back. Rows keep their id.
    const existingImgs = new Map(); // pin uuid → [{ id, image_url }]
    if (stored.size) {
      for (const ids of chunk([...stored.values()].map((s) => s.id), IN_CHUNK)) {
        const rows = await must(supabase.from("pin_images").select("id, pin_id, image_url").in("pin_id", ids).eq("source", PINANDPOP_SOURCE), "read reference images");
        for (const row of rows ?? []) (existingImgs.get(row.pin_id) ?? existingImgs.set(row.pin_id, []).get(row.pin_id)).push(row);
      }
    }
    const inserts = [];
    const removals = [];
    for (const r of part) {
      const pinId = uuidByPh.get(pinhuntIdFor(r.id));
      if (!pinId) continue;
      const have = existingImgs.get(pinId) ?? [];
      if (!r.coverImage) { removals.push(...have.map((h) => h.id)); continue; }
      if (!have.length) { inserts.push(toReferenceImageRow(pinId, r)); continue; }
      removals.push(...have.slice(1).map((h) => h.id)); // older runs could leave a duplicate
      if (have[0].image_url !== r.coverImage) {
        // A new picture needs a fresh review: back to the status a new reference image gets.
        const { status } = toReferenceImageRow(pinId, r);
        await must(supabase.from("pin_images").update({ image_url: r.coverImage, status }).eq("id", have[0].id), "update reference image");
        stats.imagesUpdated++;
      }
    }
    for (const ids of chunk(removals, IN_CHUNK)) {
      await must(supabase.from("pin_images").delete().in("id", ids), "remove reference images");
    }
    if (inserts.length) await must(supabase.from("pin_images").insert(inserts), "insert reference images");
    stats.images += inserts.length;
  }
  return stats;
}

/** Recomputes released_pin_count for the given Pin & Pop set keys from memberships. */
export async function recountSets(supabase, setKeys) {
  for (const key of setKeys) {
    const sets = await must(supabase.from("pin_sets").select("id").eq("normalised_series", key).limit(1), "read set");
    if (!sets?.length) continue;
    const { count, error } = await supabase.from("pin_set_memberships").select("pin_id", { count: "exact", head: true }).eq("set_id", sets[0].id);
    if (error) throw new Error(`count members: ${error.message}`);
    await must(supabase.from("pin_sets").update({ released_pin_count: count ?? 0 }).eq("id", sets[0].id), "update set count");
  }
}

/**
 * Sets released_pin_count from known member counts (key → count), touching
 * only sets whose stored count differs. Used after a whole-catalogue pass.
 */
export async function syncSetCounts(supabase, countsByKey) {
  let updated = 0;
  for (let from = 0; ; from += 1000) {
    const page = await must(
      supabase.from("pin_sets").select("id, normalised_series, released_pin_count").eq("catalogue_source", PINANDPOP_SOURCE)
        .order("normalised_series").range(from, from + 999),
      "read set counts",
    );
    for (const s of page) {
      const want = countsByKey.get(s.normalised_series) ?? 0;
      if (s.released_pin_count !== want) {
        await must(supabase.from("pin_sets").update({ released_pin_count: want }).eq("id", s.id), "update set count");
        updated++;
      }
    }
    if (page.length < 1000) break;
  }
  return updated;
}

/**
 * Fills character columns from pin names (pinandpop-characters.mjs) for
 * Pin & Pop pins. Only pins whose characters are blank or were set by this
 * matcher (character_review_status 'auto_matched') are touched, so a person's
 * edits are never overwritten; re-running after the character list improves
 * updates the automatic ones. `pinhuntIds` limits it to those pins (sync);
 * without it every Pin & Pop pin is checked. Returns counts.
 */
export async function fillCharacters(supabase, { pinhuntIds = null, apply = true, log = () => {} } = {}) {
  const stats = { checked: 0, matched: 0, changed: 0, skippedManual: 0 };
  const rows = [];
  const columns = "pinhunt_id, title, brand, collection, main_character, all_characters, character_review_status";
  if (pinhuntIds) {
    for (const ids of chunk(pinhuntIds, 150)) {
      rows.push(...(await must(supabase.from("pins").select(columns).in("pinhunt_id", ids), "read pins for characters")));
    }
  } else {
    for (let from = 0; ; from += 1000) {
      const page = await must(
        supabase.from("pins").select(columns).eq("catalogue_source", PINANDPOP_SOURCE).order("pinhunt_id").range(from, from + 999),
        "read pins for characters",
      );
      rows.push(...page);
      if (page.length < 1000) break;
    }
  }
  const updates = [];
  for (const r of rows) {
    stats.checked++;
    const status = r.character_review_status;
    const manual = status && status !== "auto_matched" || (!status && (r.main_character || r.all_characters));
    if (manual) { stats.skippedManual++; continue; }
    const c = charactersForPin(r.title, r.collection);
    if (c) stats.matched++;
    const next = c ?? { main_character: null, all_characters: null, character_confidence: null, character_review_status: null };
    if (next.main_character === r.main_character && next.all_characters === r.all_characters && next.character_review_status === status) continue;
    // NOT NULL columns ride along so the upsert's insert half is valid; it only ever updates.
    updates.push({ pinhunt_id: r.pinhunt_id, title: r.title, brand: r.brand, collection: r.collection, ...next });
  }
  stats.changed = updates.length;
  if (apply) {
    // 250 a request: each row also updates the character trigram indexes (075),
    // and 1,000 at once once hit the statement timeout on staging.
    for (const part of chunk(updates, 250)) {
      await must(supabase.from("pins").upsert(part, { onConflict: "pinhunt_id" }), "write characters");
      log(`characters: ${part.length} pins updated`);
    }
  }
  return stats;
}

/**
 * Incremental sync: pins with id > highest stored id. Stops after maxPages
 * (200 pins each) so a request-bound caller stays inside its time budget; the
 * next run carries on from the new highest id.
 */
export async function syncNewPins({ supabase, client, maxPages = Infinity, log = () => {} }) {
  await ensurePinAndPopSource(supabase);
  const start = await highestStoredPinAndPopId(supabase);
  const stats = { startedAfterId: start, fetched: 0, written: 0, skipped: [], highestId: start, complete: false, requests: 0 };
  const touchedSets = new Set();
  for await (const page of client.pages({ idAfter: start, maxPages })) {
    const recs = [];
    for (const item of page.items) {
      const r = normalisePinAndPop(item);
      if (r.problem) stats.skipped.push({ id: item?.id ?? null, problem: r.problem });
      else recs.push(r);
    }
    stats.fetched += page.items.length;
    const res = await writePinAndPopBatch(supabase, recs);
    stats.written += res.pins;
    for (const r of recs) {
      if (r.seriesSlug) touchedSets.add(setKeyFor(r.seriesSlug));
      if (stats.highestId == null || r.id > stats.highestId) stats.highestId = r.id;
    }
    log(`page: ${page.items.length} fetched, highest id ${stats.highestId}`);
    if (!page.hasMore) stats.complete = true;
  }
  await recountSets(supabase, touchedSets);
  stats.requests = client.requestCount;
  if (stats.written > 0) {
    // Characters for the pins this run added (all Pin & Pop pins if the catalogue was empty).
    let newIds = null;
    if (start != null) {
      newIds = [];
      for (let id = start + 1; id <= (stats.highestId ?? start); id++) newIds.push(pinhuntIdFor(id));
    }
    stats.characters = await fillCharacters(supabase, { pinhuntIds: newIds, log });
  }
  return stats;
}

/**
 * Full refresh: re-reads every Pin & Pop pin so edits land, then archives
 * Pin & Pop pins the API no longer returns (never deletes: collectors may own
 * them). Refuses to archive anything if the API returned under 90% of the
 * stored pins (a partial outage looks like mass removal). Without apply it
 * only reads and reports. Shared by the staging and production entry points.
 *
 * It writes only what changed (writePinAndPopBatch): an unchanged catalogue
 * costs reads, not ~117k rewritten pins, images and memberships. Pins it
 * archives carry REFRESH_ARCHIVED_KEY, so if Pin & Pop lists them again they
 * are restored (restored); pins an admin archived stay archived
 * (archivedStillListed counts them).
 */
export async function fullRefresh({ supabase, client, apply = false, log = () => {}, batchSize = 500 }) {
  const seen = new Set();
  const t0 = Date.now();
  let buffer = [];
  const counts = new Map();
  const totals = { fetched: 0, written: 0, unchanged: 0, skipped: 0, setsUpdated: 0, imagesAdded: 0, imagesUpdated: 0, restored: 0, archivedStillListed: 0 };
  if (apply) await ensurePinAndPopSource(supabase);
  for await (const page of client.pages({})) {
    for (const item of page.items) {
      const r = normalisePinAndPop(item);
      if (r.problem) { totals.skipped++; continue; }
      seen.add(pinhuntIdFor(r.id));
      buffer.push(r);
      if (r.seriesSlug) counts.set(setKeyFor(r.seriesSlug), (counts.get(setKeyFor(r.seriesSlug)) ?? 0) + 1);
    }
    totals.fetched += page.items.length;
    if (buffer.length >= 2000 || !page.hasMore) {
      if (apply && buffer.length) {
        const s = await writePinAndPopBatch(supabase, buffer, { batchSize });
        totals.written += s.pins;
        totals.unchanged += s.unchanged;
        totals.setsUpdated += s.setsUpdated;
        totals.imagesAdded += s.images;
        totals.imagesUpdated += s.imagesUpdated;
        totals.restored += s.restored;
        totals.archivedStillListed += s.archivedStillListed;
      }
      buffer = [];
      log(`${totals.fetched} fetched (${Math.round((Date.now() - t0) / 1000)}s, ${client.requestCount} requests)`);
    }
  }
  const stored = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("pins").select("pinhunt_id, catalogue_status").eq("catalogue_source", PINANDPOP_SOURCE)
      .is("archived_at", null).order("pinhunt_id").range(from, from + 999);
    if (error) throw new Error(error.message);
    // Already archived (an admin can archive without setting archived_at):
    // not ours to archive, so it never gets the marker and is never restored.
    stored.push(...data.filter((d) => d.catalogue_status !== "archived").map((d) => d.pinhunt_id));
    if (data.length < 1000) break;
  }
  const gone = stored.filter((id) => !seen.has(id));
  log(`stored ${stored.length}, returned by API ${seen.size}, no longer returned ${gone.length}`);
  if (totals.fetched < 0.9 * stored.length) {
    throw new Error("API returned under 90% of stored pins; refusing to archive anything (partial outage?).");
  }
  if (apply && gone.length) {
    // Archive with the marker (and what to restore), so these come back if
    // Pin & Pop lists them again. NOT NULL columns ride along so the upsert's
    // insert half is valid; it only ever updates.
    const at = new Date().toISOString();
    for (const ids of chunk(gone, 150)) {
      const rows = await must(
        supabase.from("pins").select("pinhunt_id, title, brand, collection, catalogue_status, is_searchable, raw_import_data").in("pinhunt_id", ids),
        "read pins to archive",
      );
      const updates = (rows ?? []).map((p) => ({
        pinhunt_id: p.pinhunt_id, title: p.title, brand: p.brand, collection: p.collection,
        catalogue_status: "archived", is_searchable: false, archived_at: at,
        raw_import_data: { ...(p.raw_import_data ?? {}), [REFRESH_ARCHIVED_KEY]: { at, catalogue_status: p.catalogue_status, is_searchable: p.is_searchable } },
      }));
      if (updates.length) await must(supabase.from("pins").upsert(updates, { onConflict: "pinhunt_id" }), "archive pins");
    }
  }
  const setCountsCorrected = apply ? await syncSetCounts(supabase, counts) : 0;
  return { ...totals, stored: stored.length, noLongerReturned: gone.length, archived: apply ? gone.length : 0, setCountsCorrected, dryRun: !apply };
}
