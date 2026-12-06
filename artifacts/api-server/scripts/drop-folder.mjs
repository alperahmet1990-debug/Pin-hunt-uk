#!/usr/bin/env node
/**
 * Image drop folder → seller repository → Bulk Image Matcher / Board Scans.
 * STAGING ONLY.
 *
 * The maintainer drops photos into a folder (by default in iCloud Drive, so it
 * works from the Files app on a phone):
 *
 *   PinHunt Drop/
 *     PinHunt photos/            your own photos, credited to PinHunt
 *       Boards/                  photos of whole boards → board scanning
 *     Sellers/
 *       <Seller name>/           one per authorised seller (allowed to display and modify)
 *         Boards/
 *     Activity log.txt           what happened to each drop
 *
 * Each pass, for every folder with new photos:
 *   single photos: HEIC → JPEG, then the existing seller pipeline:
 *     seller-images.mjs import-files → precheck → queue --include-non-pins (one matcher batch;
 *       dropped photos are pins by definition, so the eBay "title says pin" filter is skipped)
 *     bulk-images-process.mjs --batch <id>                (suggested matches only)
 *   Boards/: board-scan-benchmark.mjs upload (needs the staging API running with
 *     BOARD_SCAN_ENABLED and BOARD_BENCH_EMAIL / _PASSWORD; otherwise they wait).
 * Originals then move to Done/<date>/ (or Problems/ with a note).
 *
 * Every child script keeps its own gates (staging guard, seller permission,
 * daily AI and Pixian caps). Nothing is confirmed or published: matches wait
 * for review in Admin → Bulk Image Matcher / Board Scans, as before.
 *
 *   node --env-file=.env.staging scripts/drop-folder.mjs setup [--apply]     create folders (+ register PinHunt as a direct source)
 *   node --env-file=.env.staging scripts/drop-folder.mjs run [--apply] [--no-match]
 *   node --env-file=.env.staging scripts/drop-folder.mjs watch [--no-match]  run on every change (and every 10 minutes)
 *   node --env-file=.env.staging scripts/drop-folder.mjs install-agent [--apply]  start `watch` at login (macOS LaunchAgent)
 *
 * --root <dir> overrides the folder (env DROP_FOLDER_ROOT works too).
 */
import fs from "node:fs/promises";
import { createReadStream, existsSync, watch as fsWatch } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { requireStaging } from "./lib/staging-guard.mjs";
import {
  BOARDS, DONE, LOG_FILE, MAP_FILE, NEEDS_CONVERSION, PINHUNT_SOURCE, PROBLEMS, SELLERS_FOLDER,
  archiveName, batchIdFrom, doneName, firstNotice, isInboxChange, logLine, planInbox, queueArgs, sourcesFromSellers,
} from "./lib/drop-folder.mjs";

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const API_DIR = path.dirname(HERE);
const DEFAULT_ROOT = path.join(os.homedir(), "Library", "Mobile Documents", "com~apple~CloudDocs", "PinHunt Drop");

const argv = process.argv.slice(2);
const command = argv[0];
const flag = (name) => argv.includes(name);
const value = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const APPLY = flag("--apply") || command === "watch";
const MATCH = !flag("--no-match");
const ROOT = path.resolve(value("--root") ?? process.env.DROP_FOLDER_ROOT ?? DEFAULT_ROOT);

if (!["setup", "run", "watch", "install-agent"].includes(command)) {
  console.error("Usage: drop-folder.mjs setup|run|watch|install-agent [--apply] [--no-match] [--root <dir>]");
  process.exit(2);
}

const ENV_FILE = process.execArgv.find((a) => a.startsWith("--env-file="));

if (command === "install-agent") { await installAgent(); process.exit(0); }

// Staging only, before anything connects.
await requireStaging();
const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });

async function loadSources() {
  const { data, error } = await db.from("authorised_sellers")
    .select("platform,platform_username,display_name,status,revoked_at,allow_public_display,allow_modification,permission_evidence");
  if (error) throw new Error(`authorised_sellers: ${error.message}`);
  return { sources: sourcesFromSellers(data), pinhuntRegistered: data.some((s) => s.platform === "direct" && s.platform_username === PINHUNT_SOURCE.username) };
}

/** Run a child script in API_DIR with the same env file; resolves with its output. */
function child(script, args, { quiet = false } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [...(ENV_FILE ? [ENV_FILE] : []), path.join("scripts", script), ...args], { cwd: API_DIR, env: process.env });
    let out = "";
    p.stdout.on("data", (d) => { out += d; if (!quiet) process.stdout.write(d); });
    p.stderr.on("data", (d) => { out += d; if (!quiet) process.stderr.write(d); });
    p.on("close", (code) => resolve({ code, out }));
  });
}

async function appendLog(source, message) {
  const line = logLine(new Date(), source, message);
  console.log(line);
  if (APPLY) await fs.appendFile(path.join(ROOT, LOG_FILE), line + "\n").catch(() => {});
}

// ── setup ────────────────────────────────────────────────────────────────
async function setup() {
  let { sources, pinhuntRegistered } = await loadSources();
  if (!pinhuntRegistered) {
    console.log(`${APPLY ? "Registering" : "Would register"} "${PINHUNT_SOURCE.displayName}" as a direct source for your own photos.`);
    if (APPLY) {
      const r = await child("seller-images.mjs", ["register", "--platform", "direct", "--seller", PINHUNT_SOURCE.username,
        "--display-name", PINHUNT_SOURCE.displayName, "--evidence", PINHUNT_SOURCE.evidence, "--public-display", "--allow-modification", "--apply"]);
      if (r.code !== 0) throw new Error("registering PinHunt failed");
      // Own photos: basis "other" and the PinHunt credit, not a seller's written permission.
      const { error } = await db.from("authorised_sellers")
        .update({ permission_basis: "other", attribution_text: "PinHunt" })
        .eq("platform", "direct").eq("platform_username", PINHUNT_SOURCE.username);
      if (error) throw new Error(`authorised_sellers: ${error.message}`);
      ({ sources } = await loadSources());
    }
  }
  const map = {};
  for (const s of sources) {
    map[s.rel] = { platform: s.platform, username: s.username, displayName: s.displayName };
    for (const sub of ["", BOARDS]) {
      const dir = path.join(ROOT, s.rel, sub);
      if (!existsSync(dir)) console.log(`${APPLY ? "Creating" : "Would create"} ${path.relative(ROOT, dir) || "."}`);
      if (APPLY) await fs.mkdir(dir, { recursive: true });
    }
  }
  if (APPLY) {
    await fs.mkdir(path.join(ROOT, SELLERS_FOLDER), { recursive: true });
    await fs.writeFile(path.join(ROOT, MAP_FILE), JSON.stringify(map, null, 2));
    await fs.writeFile(path.join(ROOT, "README.txt"), README);
  }
  console.log(`\n${sources.length} source folders under ${ROOT}${APPLY ? "" : " (dry run: add --apply)"}.`);
}

const README = `PinHunt Drop (staging)

PinHunt photos/      Your own photos. Credited to PinHunt.
Sellers/<name>/      Extra photos from an authorised seller.
  .../Boards/        Photos of whole pin boards (one board per photo).

One pin per photo is best. HEIC, JPEG, PNG and WebP all work.
Within a few minutes each photo is imported, checked against the catalogue
and matched. Matches wait for your review in Admin > Bulk Image Matcher
(boards: Admin > Board Scans). Nothing is published without your approval.

Done/ holds photos that went through. Problems/ holds any that didn't,
with a note. "Activity log.txt" says what happened to each drop.

A seller gets a folder only once they are registered with permission to
display and modify their photos. Ask Claude to add a new seller.
`;

// ── one pass ─────────────────────────────────────────────────────────────
async function listInbox(dir) {
  const names = await fs.readdir(dir).catch(() => []);
  const entries = [];
  for (const name of names) {
    const st = await fs.stat(path.join(dir, name)).catch(() => null);
    if (st) entries.push({ name, isFile: st.isFile(), size: st.size, mtimeMs: st.mtimeMs });
  }
  return planInbox(entries, { now: Date.now() });
}

async function sha256(file) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}

/** iCloud placeholders: ask macOS to download them; they're picked up next pass. */
async function fetchPlaceholders(dir, names) {
  for (const n of names) await run("brctl", ["download", path.join(dir, n)]).catch(() => {});
}

/** Copy (or convert to JPEG) into tmp under its archive name. */
async function stage(src, tmp) {
  const name = archiveName(path.basename(src), await sha256(src));
  const dest = path.join(tmp, name);
  if (NEEDS_CONVERSION.test(src)) await run("sips", ["-s", "format", "jpeg", "-s", "formatOptions", "90", src, "--out", dest]);
  else await fs.copyFile(src, dest);
  return dest;
}

async function moveAll(dir, names, target, note) {
  const day = new Date().toLocaleDateString("en-CA");
  const base = path.join(dir, target);
  await fs.mkdir(path.join(base, day), { recursive: true });
  const taken = new Set(await fs.readdir(path.join(base, day)).catch(() => []));
  for (const n of names) {
    const rel = doneName(day, n, taken);
    taken.add(path.basename(rel));
    await fs.rename(path.join(dir, n), path.join(base, rel));
    if (note) await fs.writeFile(path.join(base, rel + ".txt"), note + "\n");
  }
}

async function processPhotos(source, dir, names) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pinhunt-drop-"));
  try {
    const failed = [];
    for (const n of names) {
      try { await stage(path.join(dir, n), tmp); } catch (e) { failed.push([n, `Couldn't read or convert this file: ${e.message}`]); }
    }
    const ok = names.filter((n) => !failed.some(([f]) => f === n));
    for (const [n, why] of failed) await moveAll(dir, [n], PROBLEMS, why);
    if (!ok.length) return;
    const who = ["--platform", source.platform, "--seller", source.username];
    // Only this pass's photos go to the matcher (a minute's margin for clock
    // drift is safe: photos already queued are no longer "stored").
    const since = new Date(Date.now() - 60_000).toISOString();
    const imp = await child("seller-images.mjs", ["import-files", ...who, "--dir", tmp, "--apply"], { quiet: true });
    if (imp.code !== 0) {
      await moveAll(dir, ok, PROBLEMS, `Import failed:\n${imp.out.slice(-1500)}`);
      return appendLog(source.displayName, `${ok.length} photo(s) couldn't be imported; see Problems/.`);
    }
    await moveAll(dir, ok, DONE);
    const pre = await child("seller-images.mjs", ["precheck", ...who, "--apply"], { quiet: true });
    if (pre.code !== 0) console.warn(`precheck failed for ${source.displayName} (queueing anyway):\n${pre.out.slice(-800)}`);
    const queue = queueArgs(who, since);
    const q = await child("seller-images.mjs", queue, { quiet: true });
    if (q.code !== 0) {
      console.warn(`queue failed for ${source.displayName}:\n${q.out.slice(-800)}`);
      return appendLog(source.displayName, `${ok.length} photo(s) imported but not sent to the matcher (queue failed). To retry: node scripts/seller-images.mjs ${queue.join(" ")}`);
    }
    const batchId = batchIdFrom(q.out);
    const skipped = /"skippedPinHasImage":\s*(\d+)/.exec(q.out)?.[1];
    if (!batchId) {
      return appendLog(source.displayName, `${ok.length} photo(s) imported. Nothing new to match${skipped && skipped !== "0" ? ` (${skipped} are of pins that already have a photo)` : ""}.`);
    }
    let matched = "";
    if (MATCH && process.env.OPENAI_API_KEY) {
      const m = await child("bulk-images-process.mjs", ["--batch", batchId], { quiet: true });
      matched = m.code === 0 ? " and matched" : " (matching paused or failed: open the batch to resume)";
    } else {
      matched = MATCH ? " (not matched: no OpenAI key in the drop folder's settings; open the batch to match)" : " (not matched: --no-match)";
    }
    await appendLog(source.displayName, `${ok.length} photo(s) imported${matched}. Review: Admin > Bulk Image Matcher (batch ${batchId.slice(0, 8)}).`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

/** Board photos already reported as waiting, so each is logged once per run rather than every pass. */
const heldBoards = new Set();

async function processBoards(source, dir, names) {
  if (!process.env.BOARD_BENCH_EMAIL || !process.env.BOARD_BENCH_PASSWORD) {
    const fresh = firstNotice(heldBoards, names.map((n) => `${source.username}/${n}`));
    if (!fresh.length) return;
    return appendLog(source.displayName, `${fresh.length} board photo(s) waiting: board scanning isn't set up for the drop folder yet.`);
  }
  for (const n of names) {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "pinhunt-board-"));
    try {
      const file = await stage(path.join(dir, n), tmp);
      const extra = source.username === PINHUNT_SOURCE.username ? [] : ["--contributor", source.displayName, "--evidence", `Authorised seller ${source.platform}:${source.username}`];
      const r = await child("board-scan-benchmark.mjs", ["upload", file, ...extra], { quiet: true });
      if (r.code !== 0) {
        if (/ECONNREFUSED|fetch failed|404/.test(r.out)) {
          if (firstNotice(heldBoards, [`${source.username}/${n}`]).length) await appendLog(source.displayName, `Board "${n}" waiting: the staging API with board scanning isn't reachable.`);
          continue;
        }
        await moveAll(dir, [n], PROBLEMS, `Board upload failed:\n${r.out.slice(-1500)}`);
        await appendLog(source.displayName, `Board "${n}" failed; see Boards/Problems/.`);
        continue;
      }
      await moveAll(dir, [n], DONE);
      await appendLog(source.displayName, `Board "${n}" scanned. Review: Admin > Board Scans.`);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }
}

async function pass() {
  const { sources } = await loadSources();
  let found = 0;
  for (const s of sources) {
    for (const [sub, handler] of [["", processPhotos], [BOARDS, processBoards]]) {
      const dir = path.join(ROOT, s.rel, sub);
      if (!existsSync(dir)) continue;
      const plan = await listInbox(dir);
      if (plan.placeholders.length) await fetchPlaceholders(dir, plan.placeholders);
      if (plan.ignored.length && APPLY) {
        await moveAll(dir, plan.ignored, PROBLEMS, "Not a photo PinHunt can use (HEIC, JPEG, PNG or WebP only).");
      }
      if (!plan.ready.length) continue;
      found += plan.ready.length;
      console.log(`${s.displayName}${sub ? " / " + sub : ""}: ${plan.ready.length} new`);
      if (APPLY) await handler(s, dir, plan.ready);
    }
  }
  if (!found) console.log("No new photos.");
  else if (!APPLY) console.log("Dry run: add --apply to import them.");
}

// ── watch ────────────────────────────────────────────────────────────────
async function watchLoop() {
  if (!existsSync(ROOT)) { console.error(`${ROOT} doesn't exist. Run setup --apply first.`); process.exit(1); }
  let running = false;
  let again = false;
  let timer = null;
  const go = async () => {
    if (running) { again = true; return; }
    running = true;
    try { await pass(); } catch (e) { console.error(`Pass failed: ${e.message}`); await appendLog("Drop folder", `A pass failed: ${e.message}`); }
    running = false;
    if (again) { again = false; schedule(5_000); }
  };
  // Wait for a burst of drops (and iCloud downloads) to settle before a pass.
  const schedule = (ms) => { clearTimeout(timer); timer = setTimeout(go, ms); };
  fsWatch(ROOT, { recursive: true }, (_event, rel) => { if (isInboxChange(rel)) schedule(40_000); });
  setInterval(() => schedule(1_000), 10 * 60_000);
  console.log(`Watching ${ROOT}`);
  await go();
}

// ── LaunchAgent ──────────────────────────────────────────────────────────
async function installAgent() {
  const label = "uk.pinhunt.drop-folder";
  const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", `${label}.plist`);
  const logDir = path.join(os.homedir(), "Library", "Logs", "PinHunt");
  const envFile = ENV_FILE ?? "--env-file=.env.staging";
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array>
    <string>${esc(process.execPath)}</string><string>${esc(envFile)}</string>
    <string>scripts/drop-folder.mjs</string><string>watch</string>
  </array>
  <key>WorkingDirectory</key><string>${esc(API_DIR)}</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:${esc(path.dirname(process.execPath))}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>${esc(path.join(logDir, "drop-folder.log"))}</string>
  <key>StandardErrorPath</key><string>${esc(path.join(logDir, "drop-folder.log"))}</string>
</dict></plist>
`;
  if (!flag("--apply")) { console.log(`Would write ${plistPath}:\n\n${plist}\nAdd --apply to install and start it.`); return; }
  await fs.mkdir(logDir, { recursive: true });
  await fs.mkdir(path.dirname(plistPath), { recursive: true });
  await fs.writeFile(plistPath, plist);
  const uid = os.userInfo().uid;
  await run("launchctl", ["bootout", `gui/${uid}/${label}`]).catch(() => {});
  await run("launchctl", ["bootstrap", `gui/${uid}`, plistPath]);
  console.log(`Installed and started ${label}. Log: ${path.join(logDir, "drop-folder.log")}`);
  console.log(`Stop it with: launchctl bootout gui/${uid}/${label}`);
}

try {
  if (command === "setup") await setup();
  else if (command === "run") await pass();
  else if (command === "watch") await watchLoop();
} catch (e) {
  console.error(`Failed: ${e.message}`);
  process.exit(1);
}
