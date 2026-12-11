/**
 * Valuation provenance report (read-only; pending licence clarification,
 * docs/market-data/RIGHTS.md §3a).
 *
 * For every market_valuations row and every market_valuation_history row it
 * lists which evidence sources the value used, and whether any of them is our
 * own eBay Browse key (`ebay_browse:*`). It reads; it never writes, updates
 * or deletes anything, and it makes no marketplace or provider calls.
 *
 * Where the sources come from:
 *   recorded       the row's own `sources` / `source_summaries` (049, 055).
 *                  Every v2 value records each source it used.
 *   reconstructed  the row records no source but has counts: the accepted
 *                  market_listings rows of that pin and market, from sources
 *                  of that market, observed on or before calculated_at
 *                  (sold_date or first_seen_at). An upper bound, not proof.
 *   none           no source recorded and nothing to reconstruct (e.g. an
 *                  "insufficient" row with zero counts).
 *
 * Output (private; never inside the repository): --out <dir> gets
 *   provenance-<target>-<timestamp>.csv   one line per row
 *   provenance-<target>-<timestamp>.json  counts
 * The directory is created with mode 700 and the files with mode 600.
 * Neither holds listing titles, links, prices of listings or seller data:
 * only pin ids, markets, derived figures, source ids and counts.
 *
 * Usage (from artifacts/api-server):
 *   node --env-file=.env.staging scripts/market/provenance-report.mjs --out ~/PinHunt-Private/provenance
 *   node --env-file=.env.production scripts/market/provenance-report.mjs --production <ref> --out ~/PinHunt-Private/provenance
 *
 * The staging guard runs by default; --production <ref> runs the production
 * guard (lib/production-guard.mjs: env marker, typed ref, URL, not the
 * staging marker). Only select-only access is exposed to the report code.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRestClient } from "../lib/rest-client.mjs";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../../../", import.meta.url)));
const BROWSE_PREFIX = "ebay_browse:";
const PAGE = 1000;
const MAX_ROWS = 500_000;

const SECRETS = [process.env.SUPABASE_SERVICE_ROLE_KEY].filter(Boolean);
const redact = (t) => SECRETS.reduce((s, k) => s.split(k).join("[redacted]"), String(t));
const print = (l) => console.log(redact(l));
const fail = (m) => {
  console.error(redact(m));
  process.exit(1);
};

export function parseArgs(argv) {
  const out = { production: null, outDir: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--production") out.production = argv[++i] ?? "";
    else if (a === "--out") out.outDir = argv[++i] ?? "";
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!out.outDir) throw new Error("Give --out <directory> (outside the repository).");
  return out;
}

/** Expands ~ and refuses any path inside the repository. */
export function resolveOutDir(raw, repoRoot = REPO_ROOT) {
  const expanded = raw.startsWith("~/") ? path.join(os.homedir(), raw.slice(2)) : raw;
  const dir = path.resolve(expanded);
  const rel = path.relative(repoRoot, dir);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
    throw new Error("--out must be outside the repository (the report is private).");
  }
  return dir;
}

/** Only select is reachable: no insert, upsert, update, delete or rpc. */
export function selectOnly(client) {
  return { from: (table) => ({ select: (cols, opts) => client.from(table).select(cols, opts) }) };
}

async function readAll(make, label) {
  const out = [];
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const r = await make().range(from, from + PAGE - 1);
    if (r.error) throw new Error(`${label}: read failed (${String(r.error.message ?? "").slice(0, 120)})`);
    out.push(...(r.data ?? []));
    if ((r.data ?? []).length < PAGE) return out;
  }
  throw new Error(`${label}: more than ${MAX_ROWS} rows; narrow the report`);
}

async function countOf(db, table, filter) {
  let q = db.from(table).select("*", { count: "exact", head: true });
  if (filter) q = filter(q);
  const r = await q;
  if (r.error) return null;
  return r.count ?? 0;
}

/** Source ids a stored valuation row records. */
export function recordedSources(row) {
  const ids = new Set();
  for (const list of [row.sources, row.source_summaries]) {
    if (!Array.isArray(list)) continue;
    for (const e of list) if (e && typeof e.source_id === "string" && e.source_id) ids.add(e.source_id);
  }
  return [...ids].sort();
}

/**
 * Sources that could have fed a row with no recorded sources: accepted
 * listings of the same pin, from a source of the same market, observed on or
 * before the row's calculated_at.
 */
export function reconstructSources(row, listingsByPin, sourceMarket) {
  const at = Date.parse(row.calculated_at);
  const ids = new Set();
  for (const l of listingsByPin.get(row.pin_id) ?? []) {
    if (sourceMarket.get(l.source_id) !== row.market) continue;
    const seen = Date.parse(l.sold_date ?? l.first_seen_at ?? l.last_seen_at ?? "");
    if (Number.isFinite(at) && Number.isFinite(seen) && seen > at) continue;
    ids.add(l.source_id);
  }
  return [...ids].sort();
}

export function classify(row, listingsByPin, sourceMarket) {
  const recorded = recordedSources(row);
  if (recorded.length) return { basis: "recorded", sources: recorded };
  const hasCounts = Number(row.sold_count) > 0 || Number(row.active_count) > 0 || row.fair != null;
  if (!hasCounts) return { basis: "none", sources: [] };
  return { basis: "reconstructed", sources: reconstructSources(row, listingsByPin, sourceMarket) };
}

const csvCell = (v) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function bump(obj, key, n = 1) {
  obj[key] = (obj[key] ?? 0) + n;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
    opts.outDir = resolveOutDir(opts.outDir);
  } catch (err) {
    fail(err.message);
  }

  // A guard always runs before the report's own client exists.
  const target = opts.production !== null
    ? await (await import("../lib/production-guard.mjs")).requireProduction(process.env, opts.production)
    : await (await import("../lib/staging-guard.mjs")).requireStaging();
  const label = opts.production !== null ? "production" : "staging";
  const db = selectOnly(createRestClient(target.url, process.env.SUPABASE_SERVICE_ROLE_KEY));

  const VAL_COLS = "pin_id,market,currency,low,fair,high,sold_count,active_count,confidence_band,sources,source_summaries,method_version,calculated_at";
  const current = await readAll(() => db.from("market_valuations").select(VAL_COLS).order("pin_id,market"), "market_valuations");
  const history = await readAll(() => db.from("market_valuation_history").select(`id,${VAL_COLS}`).order("id"), "market_valuation_history");
  const sourcesRows = await readAll(() => db.from("market_sources").select("id,provider,market,evidence_type,enabled,retention_days").order("id"), "market_sources");
  const sourceMarket = new Map(sourcesRows.map((s) => [s.id, s.market]));

  // Listings only for pins whose rows record no source but have counts.
  const all = [...current.map((r) => ({ table: "market_valuations", r })), ...history.map((r) => ({ table: "market_valuation_history", r }))];
  const needPins = [...new Set(all.filter(({ r }) => recordedSources(r).length === 0 && (Number(r.sold_count) > 0 || Number(r.active_count) > 0 || r.fair != null)).map(({ r }) => r.pin_id))];
  const listingsByPin = new Map();
  for (let i = 0; i < needPins.length; i += 100) {
    const chunk = needPins.slice(i, i + 100);
    const rows = await readAll(
      () => db.from("market_listings").select("pin_id,source_id,sold_date,first_seen_at,last_seen_at").in("pin_id", chunk).eq("accepted", true).order("pin_id"),
      "market_listings",
    );
    for (const l of rows) {
      if (!listingsByPin.has(l.pin_id)) listingsByPin.set(l.pin_id, []);
      listingsByPin.get(l.pin_id).push(l);
    }
  }

  // Public ids for the report.
  const pinIds = [...new Set(all.map(({ r }) => r.pin_id))];
  const publicId = new Map();
  for (let i = 0; i < pinIds.length; i += 100) {
    const chunk = pinIds.slice(i, i + 100);
    const rows = await readAll(() => db.from("pins").select("id,pinhunt_id").in("id", chunk).order("id"), "pins");
    for (const p of rows) publicId.set(p.id, p.pinhunt_id);
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    target: label,
    note: "Read-only. Counts only; no listing titles, links or seller data.",
    tables: {},
    rawCounts: {},
  };
  const lines = [[
    "table", "history_id", "pinhunt_id", "market", "currency", "method_version", "calculated_at", "fair", "low", "high",
    "sold_count", "active_count", "confidence_band", "provenance_basis", "sources", "ebay_browse_derived", "ebay_browse_sources",
  ].join(",")];

  for (const table of ["market_valuations", "market_valuation_history"]) {
    summary.tables[table] = {
      rows: 0,
      byBasis: {},
      ebayBrowseDerived: { rows: 0, withFair: 0, pins: 0, byMarket: {}, byMethodVersion: {}, bySource: {}, calculatedFrom: null, calculatedTo: null },
    };
  }
  const browsePins = { market_valuations: new Set(), market_valuation_history: new Set() };

  for (const { table, r } of all) {
    const t = summary.tables[table];
    const { basis, sources } = classify(r, listingsByPin, sourceMarket);
    const browse = sources.filter((s) => s.startsWith(BROWSE_PREFIX));
    t.rows += 1;
    bump(t.byBasis, basis);
    if (browse.length) {
      const b = t.ebayBrowseDerived;
      b.rows += 1;
      if (r.fair != null) b.withFair += 1;
      browsePins[table].add(r.pin_id);
      bump(b.byMarket, r.market);
      bump(b.byMethodVersion, r.method_version);
      for (const s of browse) bump(b.bySource, s);
      const at = String(r.calculated_at).slice(0, 10);
      if (!b.calculatedFrom || at < b.calculatedFrom) b.calculatedFrom = at;
      if (!b.calculatedTo || at > b.calculatedTo) b.calculatedTo = at;
    }
    lines.push([
      table, r.id ?? "", publicId.get(r.pin_id) ?? r.pin_id, r.market, r.currency, r.method_version, r.calculated_at,
      r.fair, r.low, r.high, r.sold_count, r.active_count, r.confidence_band, basis, sources.join(" "),
      browse.length ? "yes" : "no", browse.join(" "),
    ].map(csvCell).join(","));
  }
  for (const table of Object.keys(browsePins)) summary.tables[table].ebayBrowseDerived.pins = browsePins[table].size;

  // Raw stored eBay Browse content, counts only (nothing is deleted here).
  for (const s of sourcesRows.filter((x) => String(x.id).startsWith(BROWSE_PREFIX))) {
    summary.rawCounts[`market_listings ${s.id}`] = await countOf(db, "market_listings", (q) => q.eq("source_id", s.id));
    summary.rawCounts[`market_listings ${s.id} accepted`] = await countOf(db, "market_listings", (q) => q.eq("source_id", s.id).eq("accepted", true));
  }
  summary.rawCounts.pin_market_estimates = await countOf(db, "pin_market_estimates");
  summary.rawCounts.ebay_listing_snapshots = await countOf(db, "ebay_listing_snapshots");
  summary.rawCounts.pin_ebay_validations = await countOf(db, "pin_ebay_validations");
  summary.sources = sourcesRows.map((s) => ({ id: s.id, enabled: s.enabled, evidence_type: s.evidence_type, retention_days: s.retention_days }));

  fs.mkdirSync(opts.outDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(opts.outDir, 0o700);
  const stamp = summary.generatedAt.replace(/[:.]/g, "-");
  const csvPath = path.join(opts.outDir, `provenance-${label}-${stamp}.csv`);
  const jsonPath = path.join(opts.outDir, `provenance-${label}-${stamp}.json`);
  fs.writeFileSync(csvPath, `${lines.join("\n")}\n`, { mode: 0o600 });
  fs.writeFileSync(jsonPath, `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 });

  print(`Provenance report (${label}, read-only)`);
  for (const [table, t] of Object.entries(summary.tables)) {
    const b = t.ebayBrowseDerived;
    print(`  ${table}: ${t.rows} rows (${Object.entries(t.byBasis).map(([k, v]) => `${k} ${v}`).join(", ")}); eBay Browse-derived ${b.rows} rows on ${b.pins} pins (${b.withFair} with a Fair value)`);
  }
  for (const [k, v] of Object.entries(summary.rawCounts)) print(`  ${k}: ${v ?? "n/a"}`);
  print(`Wrote ${csvPath}`);
  print(`Wrote ${jsonPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => fail(`provenance report failed: ${err instanceof Error ? err.message : "unknown"}`));
}
