#!/usr/bin/env node
/**
 * Scan-bench photo intake: a folder of phone photos → manifest.json + a
 * contact sheet to eyeball. See scripts/bench/README.md for the workflow.
 *
 *   node scripts/bench/intake.mjs <photo folder> [options]
 *
 * Name each photo by its pin: PHUK-00012345.jpg, PHUK-00012345_2.jpg, or
 * UNKNOWN_<anything>.jpg for a pin that isn't in the catalogue. An optional
 * labels.csv in the same folder overrides names and adds tags (README).
 *
 * Options:
 *   --out <dir>                 where to write (default <folder>/_intake)
 *   --catalogue-export <file>   a local catalogue export (.json array or .csv with
 *                               pinhunt_id, title, collection, brand, manufacturer,
 *                               origin, edition_type, limited_edition_size,
 *                               release_year, image_url, has_reference_image,
 *                               collection_size) to check ids and tag segments
 *   --catalogue-images <dir>    local catalogue pictures named <PHUK-id>.jpg|png|webp,
 *                               for the leakage check and the contact sheet
 *   --catalogue staging|production
 *                               look ids up in that Supabase project, READ-ONLY,
 *                               after the guard checks (bench/lib/catalogue-target.mjs).
 *                               Needs that env file: node --env-file=.env.<env> …
 *   --leak-distance <n>         photo-to-catalogue-picture hash distance flagged as
 *                               leakage (default 6)
 *
 * No network unless --catalogue is given. Photos are copied with all
 * metadata removed (location, device, time) and turned upright; the
 * originals are never changed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";
import {
  autoSegments, contactSheetHtml, dedupeByHash, dHashFromPixels, finalSegments, LABELS_FILE, leakage,
  LEAK_MAX_DISTANCE, MANIFEST_VERSION, nearDuplicates, normaliseCatalogueRow, parseCsv, parseLabels,
  resolveCase, sha256, splitFor, unusedLabels,
} from "./lib/intake-core.mjs";

const run = promisify(execFile);

export function parseArgs(argv) {
  const opts = { folder: null, out: null, catalogue: null, catalogueExport: null, catalogueImages: null, leakDistance: LEAK_MAX_DISTANCE };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--out") opts.out = next();
    else if (a === "--catalogue") opts.catalogue = next();
    else if (a === "--catalogue-export") opts.catalogueExport = next();
    else if (a === "--catalogue-images") opts.catalogueImages = next();
    else if (a === "--leak-distance") {
      opts.leakDistance = Number(next());
      if (!Number.isInteger(opts.leakDistance) || opts.leakDistance < 0 || opts.leakDistance > 64) throw new Error("--leak-distance must be 0–64");
    } else if (a.startsWith("--")) throw new Error(`unknown option ${a}`);
    else if (!opts.folder) opts.folder = a;
    else throw new Error(`unexpected argument ${a}`);
  }
  if (!opts.folder) throw new Error("give the photo folder: node scripts/bench/intake.mjs <folder>");
  if (opts.catalogue && opts.catalogueExport) throw new Error("use --catalogue or --catalogue-export, not both");
  return opts;
}

/** Image bytes sharp can read; HEIC that sharp can't decode goes through macOS `sips` first. */
async function decodable(file, tmpDir) {
  const buf = fs.readFileSync(file);
  try {
    await sharp(buf).metadata();
    await sharp(buf).resize(8).toBuffer();
    return buf;
  } catch (err) {
    if (!/\.(heic|heif)$/i.test(file) || process.platform !== "darwin") throw err;
    const out = path.join(tmpDir, `${path.basename(file)}.jpg`);
    await run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "95", file, "--out", out]);
    return fs.readFileSync(out);
  }
}

/** Upright JPEG with no metadata at all (sharp drops EXIF/GPS/XMP/ICC unless asked to keep them). */
export async function cleanPhoto(buf) {
  const before = await sharp(buf).metadata();
  const clean = await sharp(buf).rotate().flatten({ background: "#ffffff" }).jpeg({ quality: 95, mozjpeg: false }).toBuffer();
  const after = await sharp(clean).metadata();
  if (after.exif || after.xmp || after.iptc) throw new Error("metadata survived the clean-up");
  return { clean, hadMetadata: !!(before.exif || before.xmp || before.iptc), width: after.width, height: after.height };
}

export async function dHash(buf) {
  const data = await sharp(buf).greyscale().resize(9, 8, { fit: "fill" }).raw().toBuffer();
  return dHashFromPixels(data);
}

function readCatalogueExport(file) {
  const text = fs.readFileSync(file, "utf8");
  let rows;
  if (/\.json$/i.test(file)) {
    rows = JSON.parse(text);
    if (!Array.isArray(rows)) throw new Error("--catalogue-export JSON must be an array of rows");
  } else {
    const [header, ...body] = parseCsv(text);
    const cols = header.map((h) => h.trim().toLowerCase());
    rows = body.map((r) => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
  }
  return new Map(rows.map(normaliseCatalogueRow).filter((r) => r.pinhuntId).map((r) => [r.pinhuntId, r]));
}

function catalogueImageFiles(dir) {
  const map = new Map();
  for (const name of fs.readdirSync(dir)) {
    const m = /^(PHUK-\d+)\.(jpe?g|png|webp)$/i.exec(name);
    if (m && !map.has(m[1].toUpperCase())) map.set(m[1].toUpperCase(), path.join(dir, name));
  }
  return map;
}

export async function intake(opts, { env = process.env, log = console.log } = {}) {
  const folder = path.resolve(opts.folder);
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`not a folder: ${folder}`);
  const out = path.resolve(opts.out ?? path.join(folder, "_intake"));
  const photosDir = path.join(out, "photos");
  const catDir = path.join(out, "catalogue");
  fs.mkdirSync(photosDir, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "bench-intake-"));

  const problems = [];
  const names = fs.readdirSync(folder).filter((n) => fs.statSync(path.join(folder, n)).isFile()).sort();
  const labelsPath = path.join(folder, LABELS_FILE);
  const { labels, problems: labelProblems } = fs.existsSync(labelsPath) ? parseLabels(fs.readFileSync(labelsPath, "utf8")) : { labels: new Map(), problems: [] };
  for (const p of labelProblems) problems.push({ file: LABELS_FILE, reason: p });
  for (const f of unusedLabels(labels, names)) problems.push({ file: LABELS_FILE, reason: `row for ${f}, but there's no such photo` });

  // 1. Names and labels → cases.
  let cases = [];
  for (const name of names) {
    const r = resolveCase(name, labels.get(name));
    if (r.skip) continue;
    if (r.problem) { problems.push({ file: name, reason: r.problem }); continue; }
    cases.push(r.case);
  }
  const ids = new Set();
  for (const c of cases) {
    if (ids.has(c.id)) { problems.push({ file: c.originalFile, reason: `another photo has the same name stem (${c.id}); rename one` }); c.drop = true; }
    ids.add(c.id);
  }
  cases = cases.filter((c) => !c.drop);

  // 2. Catalogue (first, so a refused guard stops before any photo work): none, a local export, or a read-only lookup.
  const wanted = [...new Set(cases.flatMap((c) => [c.truthId, ...c.alternates]).filter(Boolean))];
  let catalogue = null;
  let catalogueInfo = { source: "none" };
  if (opts.catalogueExport) {
    catalogue = readCatalogueExport(opts.catalogueExport);
    catalogueInfo = { source: "export", file: path.basename(opts.catalogueExport), rows: catalogue.size };
  } else if (opts.catalogue) {
    const { connectCatalogue, lookupPins } = await import("./lib/catalogue-target.mjs");
    const { db, target } = await connectCatalogue(env, opts.catalogue);
    catalogue = await lookupPins(db, wanted);
    catalogueInfo = { source: opts.catalogue, ref: target.ref, lookedUp: wanted.length, found: catalogue.size, at: new Date().toISOString() };
  }

  // 3. Bytes: hash, de-duplicate, clean, perceptual hash.
  const read = [];
  for (const c of cases) {
    try {
      const buf = await decodable(path.join(folder, c.originalFile), tmpDir);
      read.push({ ...c, sha256: sha256(fs.readFileSync(path.join(folder, c.originalFile))), buf });
    } catch (err) {
      problems.push({ file: c.originalFile, reason: `can't read the photo (${err.message})` });
    }
  }
  const { kept, duplicates } = dedupeByHash(read);
  const done = [];
  for (const c of kept) {
    try {
      const { clean, hadMetadata, width, height } = await cleanPhoto(c.buf);
      const file = path.join("photos", `${c.id}.jpg`);
      fs.writeFileSync(path.join(out, file), clean);
      const { buf: _buf, ...rest } = c;
      done.push({ ...rest, file, cleanSha256: sha256(clean), dhash: await dHash(clean), width, height, hadMetadata });
    } catch (err) {
      problems.push({ file: c.originalFile, reason: `couldn't clean the photo (${err.message})` });
    }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true });

  // 4. Local catalogue pictures: leakage check and the contact sheet's right-hand picture.
  const catImages = opts.catalogueImages ? catalogueImageFiles(path.resolve(opts.catalogueImages)) : new Map();
  const catHash = new Map();
  if (catImages.size) fs.mkdirSync(catDir, { recursive: true });
  for (const id of new Set(done.map((c) => c.truthId).filter(Boolean))) {
    const f = catImages.get(id);
    if (!f) continue;
    try {
      const buf = fs.readFileSync(f);
      catHash.set(id, await dHash(buf));
      fs.writeFileSync(path.join(catDir, `${id}.jpg`), await sharp(buf).rotate().resize(600, 600, { fit: "inside" }).flatten({ background: "#ffffff" }).jpeg({ quality: 85 }).toBuffer());
    } catch (err) {
      problems.push({ file: path.basename(f), reason: `can't read the catalogue picture (${err.message})` });
    }
  }

  // 5. Per case: catalogue details, segments, leakage, split.
  const near = nearDuplicates(done);
  const result = done.map((c) => {
    const meta = c.truthId && catalogue ? catalogue.get(c.truthId) ?? null : null;
    const warnings = near.filter((p) => p.a === c.id || p.b === c.id).map((p) => `near-identical to ${p.a === c.id ? p.b : p.a} (distance ${p.distance})`);
    const excludeReasons = [];
    const leak = leakage(c.dhash, c.truthId ? catHash.get(c.truthId) : null, opts.leakDistance);
    if (leak.flagged) excludeReasons.push("leakage: near-identical to the pin's catalogue picture");
    if (catalogue && c.truthId && !meta) excludeReasons.push("id not found in the catalogue");
    const missingAlternates = catalogue ? c.alternates.filter((a) => !catalogue.has(a)) : [];
    if (missingAlternates.length) warnings.push(`alternates not in catalogue: ${missingAlternates.join(", ")}`);
    const segmentsAuto = c.unknown ? [] : autoSegments(meta, c.conditions);
    return {
      id: c.id,
      file: c.file,
      originalFile: c.originalFile,
      truthId: c.truthId,
      unknown: c.unknown,
      alternates: c.alternates,
      labelConfidence: c.labelConfidence,
      labelSource: c.labelSource,
      segments: c.unknown ? c.segments : finalSegments(c.segments, segmentsAuto),
      segmentsManual: c.segments,
      segmentsAuto,
      conditions: c.conditions,
      notes: c.notes,
      split: splitFor(c.truthId ?? c.id),
      sha256: c.sha256,
      cleanSha256: c.cleanSha256,
      dhash: c.dhash,
      width: c.width,
      height: c.height,
      metadataRemoved: c.hadMetadata,
      catalogue: catalogue && c.truthId ? (meta ? { exists: true, ...meta } : { exists: false }) : null,
      catalogueImage: catHash.has(c.truthId) ? path.join("catalogue", `${c.truthId}.jpg`) : (meta?.imageUrl ?? null),
      leakage: leak,
      exclude: excludeReasons.length > 0,
      excludeReasons,
      warnings,
    };
  });

  const manifest = {
    version: MANIFEST_VERSION,
    createdAt: new Date().toISOString(),
    input: path.basename(folder),
    catalogue: catalogueInfo,
    leakDistance: opts.leakDistance,
    counts: {
      cases: result.length,
      known: result.filter((c) => c.truthId).length,
      unknown: result.filter((c) => c.unknown).length,
      excluded: result.filter((c) => c.exclude).length,
      duplicates: duplicates.length,
      problems: problems.length,
      pins: new Set(result.map((c) => c.truthId).filter(Boolean)).size,
    },
    cases: result,
    duplicates,
    problems,
  };
  fs.writeFileSync(path.join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  fs.writeFileSync(path.join(out, "contact-sheet.html"), contactSheetHtml(manifest));
  log(`[bench-intake] ${manifest.counts.cases} photos of ${manifest.counts.pins} pins (${manifest.counts.unknown} unknown), ${manifest.counts.excluded} excluded, ${duplicates.length} duplicates skipped, ${problems.length} problems.`);
  for (const p of problems) log(`  ! ${p.file}: ${p.reason}`);
  log(`[bench-intake] wrote ${path.join(out, "manifest.json")}`);
  log(`[bench-intake] open ${path.join(out, "contact-sheet.html")}`);
  return manifest;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("bench/intake.mjs")) {
  try {
    await intake(parseArgs(process.argv.slice(2)));
  } catch (err) {
    console.error(`[bench-intake] ${err.message}`);
    process.exit(1);
  }
}
