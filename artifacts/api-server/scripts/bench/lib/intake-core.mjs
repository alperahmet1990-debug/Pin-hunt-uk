/**
 * Pure helpers for the scan-bench photo intake (scripts/bench/intake.mjs).
 * No file, image or network I/O here, so they're unit-tested in
 * intake-core.test.mjs.
 */
import { createHash } from "node:crypto";

export const MANIFEST_VERSION = 1;

/** Photo extensions accepted (HEIC/HEIF are converted to JPEG). */
export const PHOTO_EXT = /\.(jpe?g|png|webp|heic|heif)$/i;
/** iCloud Drive placeholder for a photo that hasn't downloaded yet: ".IMG_1.HEIC.icloud". */
export const ICLOUD_PLACEHOLDER = /^\.(.+)\.icloud$/;
export const LABELS_FILE = "labels.csv";

const PINHUNT_ID = /^PHUK-\d+$/i;
/** PHUK-00012345.jpg, PHUK-00012345_2.jpg (anything after "_" is a free suffix). */
const ID_NAME = /^(PHUK-\d+)(?:_[^/\\]*)?\.[a-z0-9]+$/i;
/** UNKNOWN_<anything>.jpg: a pin not in the catalogue (or not known). */
const UNKNOWN_NAME = /^UNKNOWN_[^/\\]+\.[a-z0-9]+$/i;

/** Segments the benchmark reports on (19b; the maintainer's list). */
export const SEGMENTS = Object.freeze([
  "common", "rare", "limited_edition", "loungefly", "paris", "international",
  "backing_card", "similar_variants", "missing_image",
]);
/** Photo conditions (19b section 2.2), plus "board_crop" for crops from board photos. */
export const CONDITIONS = Object.freeze([
  "flat", "in_hand", "backing_card", "board", "low_light", "steep_angle", "board_crop",
]);
export const LABEL_CONFIDENCE = Object.freeze(["certain", "probable"]);

/** Perceptual-hash distance at or under which a photo is "the same picture" (19b section 2.5). */
export const LEAK_MAX_DISTANCE = 6;
/** Two bench photos this close are probably the same shot twice. */
export const NEAR_DUPLICATE_MAX_DISTANCE = 3;
/** Collections with at least this many pins count as "similar variants" (sets of look-alikes). */
export const SIMILAR_VARIANTS_MIN = 5;
/** Share of pins in the dev split (tuning); the rest are the held-out test split. */
export const DEV_SHARE = 0.3;

export const normaliseId = (id) => String(id ?? "").trim().toUpperCase();
export const isPinhuntId = (id) => PINHUNT_ID.test(String(id ?? "").trim());

/**
 * What a file name says: { kind: "pin", pinhuntId } | { kind: "unknown" }
 * | { kind: "unnamed" } (a photo whose name says nothing; labels.csv can
 * name it) | { kind: "skip", reason } (not a photo) | { kind: "problem", reason }.
 */
export function parsePhotoName(name) {
  const base = String(name ?? "");
  if (!base || base === LABELS_FILE || base.startsWith("_")) return { kind: "skip", reason: "not a photo" };
  const placeholder = ICLOUD_PLACEHOLDER.exec(base);
  if (placeholder) return { kind: "problem", reason: `not downloaded from iCloud yet (${placeholder[1]}): open the folder in Finder and wait` };
  if (base.startsWith(".")) return { kind: "skip", reason: "hidden file" };
  if (!PHOTO_EXT.test(base)) return { kind: "skip", reason: "not a photo" };
  const id = ID_NAME.exec(base);
  if (id) return { kind: "pin", pinhuntId: normaliseId(id[1]) };
  if (UNKNOWN_NAME.test(base)) return { kind: "unknown" };
  return { kind: "unnamed" };
}

/** The case id: the file name without its extension, made safe for a file name. */
export function caseIdFor(name) {
  return String(name).replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 100);
}

// ── labels.csv ─────────────────────────────────────────────────────────────

/** RFC 4180-ish CSV: quoted fields, "" escapes, CRLF or LF. */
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
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

const splitTags = (v) => String(v ?? "").split(/[;|]/).map((t) => t.trim().toLowerCase().replace(/[\s-]+/g, "_")).filter(Boolean);

/**
 * labels.csv → { labels: Map<filename, label>, problems: string[] }.
 * Columns (header row, any order, case-insensitive): filename (required),
 * pinhunt_id, segments, conditions, notes, label_confidence, alternates.
 * Tags are separated by ";" (or "|"). pinhunt_id "UNKNOWN" (or empty with an
 * UNKNOWN_ file) marks a pin that isn't in the catalogue.
 */
export function parseLabels(text) {
  const problems = [];
  const labels = new Map();
  const rows = parseCsv(text);
  if (rows.length === 0) return { labels, problems };
  const header = rows[0].map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
  const col = (name) => header.indexOf(name);
  if (col("filename") === -1) return { labels, problems: ["labels.csv: no \"filename\" column in the first row"] };
  for (const [i, raw] of rows.slice(1).entries()) {
    const get = (name) => (col(name) === -1 ? "" : String(raw[col(name)] ?? "").trim());
    const line = i + 2;
    const filename = get("filename");
    if (!filename) { problems.push(`labels.csv line ${line}: no filename`); continue; }
    if (labels.has(filename)) { problems.push(`labels.csv line ${line}: ${filename} is listed twice (the first row is used)`); continue; }
    const id = get("pinhunt_id");
    const label = { line };
    if (id) {
      if (id.toUpperCase() === "UNKNOWN") label.pinhuntId = null;
      else if (isPinhuntId(id)) label.pinhuntId = normaliseId(id);
      else { problems.push(`labels.csv line ${line}: "${id}" isn't a PinHunt id (PHUK-…) or UNKNOWN`); continue; }
    }
    const segments = splitTags(get("segments"));
    const conditions = splitTags(get("conditions"));
    for (const s of segments) if (!SEGMENTS.includes(s)) problems.push(`labels.csv line ${line}: unknown segment "${s}" (known: ${SEGMENTS.join(", ")})`);
    for (const c of conditions) if (!CONDITIONS.includes(c)) problems.push(`labels.csv line ${line}: unknown condition "${c}" (known: ${CONDITIONS.join(", ")})`);
    if (segments.length) label.segments = segments.filter((s) => SEGMENTS.includes(s));
    if (conditions.length) label.conditions = conditions.filter((c) => CONDITIONS.includes(c));
    const notes = get("notes");
    if (notes) label.notes = notes.slice(0, 500);
    const confidence = get("label_confidence").toLowerCase();
    if (confidence) {
      if (LABEL_CONFIDENCE.includes(confidence)) label.labelConfidence = confidence;
      else problems.push(`labels.csv line ${line}: label_confidence must be certain or probable`);
    }
    const alternates = String(get("alternates")).split(/[;|\s]+/).filter(Boolean);
    const badAlt = alternates.filter((a) => !isPinhuntId(a));
    if (badAlt.length) problems.push(`labels.csv line ${line}: alternates must be PinHunt ids (${badAlt.join(", ")})`);
    if (alternates.length) label.alternates = alternates.filter(isPinhuntId).map(normaliseId);
    labels.set(filename, label);
  }
  return { labels, problems };
}

/**
 * One photo's case from its name and its labels.csv row (which wins).
 * Returns { case } or { problem }.
 */
export function resolveCase(name, label) {
  const parsed = parsePhotoName(name);
  if (parsed.kind === "skip") return { skip: parsed.reason };
  if (parsed.kind === "problem") return { problem: parsed.reason };
  let pinhuntId = parsed.kind === "pin" ? parsed.pinhuntId : null;
  let unknown = parsed.kind === "unknown";
  if (label && "pinhuntId" in label) {
    pinhuntId = label.pinhuntId;
    unknown = label.pinhuntId === null;
  }
  if (!pinhuntId && !unknown) {
    return { problem: "the name doesn't say which pin: rename it PHUK-<id>.jpg (or UNKNOWN_<anything>.jpg), or give it a row in labels.csv" };
  }
  return {
    case: {
      id: caseIdFor(name),
      originalFile: name,
      truthId: pinhuntId,
      unknown,
      alternates: label?.alternates ?? [],
      labelConfidence: label?.labelConfidence ?? "certain",
      segments: label?.segments ?? [],
      conditions: label?.conditions ?? [],
      notes: label?.notes ?? "",
      labelSource: label ? "labels.csv" : "filename",
    },
  };
}

/** labels.csv rows that match no photo in the folder. */
export function unusedLabels(labels, names) {
  const present = new Set(names);
  return [...labels.keys()].filter((f) => !present.has(f));
}

// ── catalogue metadata → segments ───────────────────────────────────────────

const LIMITED = /\b(limited|LE|LR|limited release|limited edition)\b/i;
const PARIS = /paris|\bDLP\b|\bDLRP\b/i;
const UK = /\bUK\b|United Kingdom|Disney Store UK|London/i;
const INTERNATIONAL = /Walt Disney World|\bWDW\b|Disneyland Resort$|\bDLR\b|Hong Kong|Shanghai|Tokyo|Disney Store (US|Japan)|Hollywood|BoxLunch|Disney Cruise|Aulani/i;

/**
 * A catalogue row (live lookup or export) in one shape. Accepts snake_case
 * columns as in the pins table; unknown fields are ignored.
 */
export function normaliseCatalogueRow(row) {
  const s = (v) => (v === null || v === undefined || v === "" ? null : String(v));
  const bool = (v) => v === true || v === "true" || v === "TRUE" || v === 1 || v === "1" || v === "yes";
  return {
    pinhuntId: normaliseId(row.pinhunt_id ?? row.pinhuntId),
    title: s(row.title),
    collection: s(row.collection),
    brand: s(row.brand),
    manufacturer: s(row.manufacturer),
    origin: s(row.origin),
    edition: s(row.edition_type ?? row.edition),
    editionSize: Number(row.limited_edition_size) > 0 ? Number(row.limited_edition_size) : null,
    year: Number(row.release_year ?? row.year) || null,
    imageUrl: s(row.image_url ?? row.imageUrl),
    hasPublicImage: !!s(row.image_url ?? row.imageUrl) || bool(row.has_public_image),
    hasReferenceImage: bool(row.has_reference_image),
    collectionSize: Number(row.collection_size) > 0 ? Number(row.collection_size) : null,
  };
}

/** Segments the catalogue metadata implies (the maintainer's own tags are added to these). */
export function autoSegments(meta, conditions = []) {
  const out = new Set();
  if (conditions.includes("backing_card")) out.add("backing_card");
  if (!meta) return [...out];
  const text = [meta.brand, meta.manufacturer, meta.collection, meta.title].filter(Boolean).join(" ");
  if (/loungefly/i.test(text) || /loungefly/i.test(meta.origin ?? "")) out.add("loungefly");
  if (PARIS.test(meta.origin ?? "") || /disneyland paris|\bDLP\b/i.test(text)) out.add("paris");
  else if (meta.origin && INTERNATIONAL.test(meta.origin) && !UK.test(meta.origin)) out.add("international");
  if (meta.editionSize || LIMITED.test(meta.edition ?? "")) out.add("limited_edition");
  if (!meta.hasPublicImage && !meta.hasReferenceImage) out.add("missing_image");
  if (meta.collectionSize !== null && meta.collectionSize >= SIMILAR_VARIANTS_MIN) out.add("similar_variants");
  return [...out];
}

/** The maintainer's segments plus the automatic ones; "common" unless rare or limited. */
export function finalSegments(manual, auto) {
  const all = new Set([...manual, ...auto]);
  if (!all.has("rare") && !all.has("limited_edition")) all.add("common");
  return SEGMENTS.filter((s) => all.has(s));
}

/** dev or test, decided by the pin (both photos of a pin land in the same split). */
export function splitFor(key, devShare = DEV_SHARE) {
  const h = createHash("sha256").update(String(key)).digest();
  return h.readUInt32BE(0) / 0x100000000 < devShare ? "dev" : "test";
}

// ── hashes ──────────────────────────────────────────────────────────────────

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Differing bits between two 64-bit hex difference hashes (as boardScan/quality.ts). */
export function hammingDistance(a, b) {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let d = 0;
  while (x) { d += Number(x & 1n); x >>= 1n; }
  return d;
}

/** Difference hash of a 9×8 greyscale raw buffer (row-major). */
export function dHashFromPixels(data) {
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) bits = (bits << 1n) | (data[y * 9 + x] > data[y * 9 + x + 1] ? 1n : 0n);
  }
  return bits.toString(16).padStart(16, "0");
}

/**
 * Exact duplicates (same bytes): the first (by name) is kept.
 * Returns { kept, duplicates: [{ file, sameAs }] }.
 */
export function dedupeByHash(items) {
  const firstBy = new Map();
  const kept = [];
  const duplicates = [];
  for (const it of [...items].sort((a, b) => (a.originalFile < b.originalFile ? -1 : a.originalFile > b.originalFile ? 1 : 0))) {
    const earlier = firstBy.get(it.sha256);
    if (earlier) duplicates.push({ file: it.originalFile, sameAs: earlier.originalFile });
    else { firstBy.set(it.sha256, it); kept.push(it); }
  }
  return { kept, duplicates };
}

/** Pairs of different photos that are near-identical (probably the same shot twice). */
export function nearDuplicates(items, max = NEAR_DUPLICATE_MAX_DISTANCE) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      if (!items[i].dhash || !items[j].dhash) continue;
      const d = hammingDistance(items[i].dhash, items[j].dhash);
      if (d <= max) out.push({ a: items[i].id, b: items[j].id, distance: d });
    }
  }
  return out;
}

/** Leakage verdict for one photo against its pin's own catalogue picture hash (or null: not checked). */
export function leakage(photoDhash, catalogueDhash, max = LEAK_MAX_DISTANCE) {
  if (!photoDhash || !catalogueDhash) return { checked: false, distance: null, flagged: false };
  const distance = hammingDistance(photoDhash, catalogueDhash);
  return { checked: true, distance, flagged: distance <= max };
}

// ── contact sheet ───────────────────────────────────────────────────────────

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** A self-contained HTML page: each photo next to its pin id and catalogue details, with flags. */
export function contactSheetHtml(manifest) {
  const cards = manifest.cases.map((c) => {
    const m = c.catalogue;
    const flags = [
      c.exclude ? `<b class="bad">excluded: ${esc(c.excludeReasons.join(", "))}</b>` : "",
      c.unknown ? `<b class="warn">UNKNOWN (not in catalogue)</b>` : "",
      m && !m.exists ? `<b class="bad">id not found in catalogue</b>` : "",
      c.leakage?.checked ? `leak distance ${c.leakage.distance}` : "",
      ...(c.warnings ?? []).map((w) => `<b class="warn">${esc(w)}</b>`),
    ].filter(Boolean).join("<br>");
    const ref = c.catalogueImage ? `<img src="${esc(c.catalogueImage)}" alt="catalogue picture" loading="lazy">` : `<div class="noimg">no catalogue picture here</div>`;
    return `<figure class="${c.exclude ? "excluded" : ""}">
  <div class="pair"><img src="${esc(c.file)}" alt="${esc(c.id)}" loading="lazy">${ref}</div>
  <figcaption><code>${esc(c.truthId ?? "UNKNOWN")}</code> · ${esc(c.originalFile)}<br>
  ${m?.exists ? `${esc(m.title)}<br><small>${esc([m.collection, m.origin, m.edition, m.year].filter(Boolean).join(" · "))}</small><br>` : ""}
  <small>segments: ${esc(c.segments.join(", "))}${c.conditions.length ? ` · conditions: ${esc(c.conditions.join(", "))}` : ""} · ${esc(c.split)}</small>
  ${c.notes ? `<br><small>${esc(c.notes)}</small>` : ""}${flags ? `<br>${flags}` : ""}</figcaption>
</figure>`;
  }).join("\n");
  const problems = [...manifest.problems.map((p) => `${p.file}: ${p.reason}`), ...manifest.duplicates.map((d) => `${d.file}: same photo as ${d.sameAs} (skipped)`)];
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Scan bench intake — ${esc(manifest.createdAt)}</title>
<style>
body{font:14px -apple-system,system-ui,sans-serif;margin:16px;color:#222}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:12px}
figure{margin:0;border:1px solid #ddd;border-radius:8px;padding:8px}
figure.excluded{opacity:.55;border-color:#c33}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:6px}
.pair img,.noimg{width:100%;aspect-ratio:1;object-fit:contain;background:#f4f4f4;border-radius:4px}
.noimg{display:flex;align-items:center;justify-content:center;color:#999;font-size:12px}
.bad{color:#b00}.warn{color:#a60}code{font-weight:600}
</style></head><body>
<h1>Scan bench intake</h1>
<p>${manifest.counts.cases} photos (${manifest.counts.known} with a pin id, ${manifest.counts.unknown} unknown, ${manifest.counts.excluded} excluded) · catalogue: ${esc(manifest.catalogue.source)} · ${esc(manifest.createdAt)}</p>
<p>Left: your photo (location data removed). Right: the pin's catalogue picture, when the intake had one. Check each pair is the same pin.</p>
${problems.length ? `<h2>Needs attention (${problems.length})</h2><ul>${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul>` : ""}
<div class="grid">
${cards}
</div></body></html>
`;
}
