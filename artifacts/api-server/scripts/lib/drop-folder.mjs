/**
 * Pure helpers for the image drop folder (scripts/drop-folder.mjs). No I/O
 * here, so they are unit-tested in drop-folder.test.mjs.
 */
import path from "node:path";

/** The PinHunt admin's own photos are registered as this direct "seller". */
export const PINHUNT_SOURCE = Object.freeze({
  platform: "direct",
  username: "pinhunt",
  displayName: "PinHunt",
  folder: "PinHunt photos",
  evidence: "Photographed by the PinHunt admin (PinHunt's own photos, credited to PinHunt).",
});

export const SELLERS_FOLDER = "Sellers";
export const BOARDS = "Boards";
export const DONE = "Done";
export const PROBLEMS = "Problems";
export const LOG_FILE = "Activity log.txt";
export const MAP_FILE = ".sources.json";

/** Single-pin photo extensions we accept (HEIC is converted to JPEG first). */
export const ACCEPTED = /\.(jpe?g|png|webp|heic|heif)$/i;
export const NEEDS_CONVERSION = /\.(heic|heif)$/i;
/** iCloud Drive placeholder for a file not downloaded yet: ".IMG_1.HEIC.icloud". */
export const ICLOUD_PLACEHOLDER = /^\.(.+)\.icloud$/;

/** A folder name that is safe on macOS, iCloud and the Files app. */
export function folderName(displayName) {
  const s = String(displayName ?? "")
    .replace(/[/\\:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  return s.slice(0, 80) || "Unnamed seller";
}

/**
 * Sources from the authorised_sellers rows: PinHunt first, then every active
 * seller (not revoked) that may be shown publicly and modified. A seller
 * without those permissions gets no folder, so nothing can be dropped for them.
 */
export function sourcesFromSellers(sellers) {
  const out = [{ ...PINHUNT_SOURCE, rel: PINHUNT_SOURCE.folder }];
  const used = new Set([PINHUNT_SOURCE.folder.toLowerCase()]);
  const eligible = (sellers ?? [])
    .filter((s) => s.status === "active" && !s.revoked_at && s.allow_public_display && s.allow_modification)
    .filter((s) => !(s.platform === PINHUNT_SOURCE.platform && s.platform_username === PINHUNT_SOURCE.username))
    .sort((a, b) => String(a.display_name).localeCompare(String(b.display_name)));
  for (const s of eligible) {
    let name = folderName(s.display_name);
    if (used.has(name.toLowerCase())) name = folderName(`${s.display_name} (${s.platform_username})`);
    used.add(name.toLowerCase());
    out.push({
      platform: s.platform,
      username: s.platform_username,
      displayName: s.display_name,
      folder: name,
      evidence: s.permission_evidence,
      rel: path.join(SELLERS_FOLDER, name),
    });
  }
  return out;
}

/**
 * What to do with the entries of one inbox folder (a source folder or its
 * Boards folder). `entries` are { name, isFile, size, mtimeMs }. Files still
 * being written (changed in the last `settleMs`) wait for the next pass.
 */
export function planInbox(entries, { now, settleMs = 30_000 } = {}) {
  const ready = [];
  const waiting = [];
  const placeholders = [];
  const ignored = [];
  for (const e of entries) {
    if (!e.isFile) continue;
    const ph = ICLOUD_PLACEHOLDER.exec(e.name);
    if (ph) { if (ACCEPTED.test(ph[1])) placeholders.push(e.name); continue; }
    if (e.name.startsWith(".") || e.name === LOG_FILE) continue;
    if (!ACCEPTED.test(e.name)) { ignored.push(e.name); continue; }
    if (e.size === 0 || now - e.mtimeMs < settleMs) { waiting.push(e.name); continue; }
    ready.push(e.name);
  }
  return { ready: ready.sort(), waiting, placeholders, ignored };
}

/**
 * The archive file name a dropped photo is imported under. The seller
 * repository keys photos by file name, so a later IMG_0001.jpg must not look
 * like an earlier one: the content hash makes it unique, and the same photo
 * dropped twice gets the same name and is skipped as already imported.
 */
export function archiveName(originalName, sha256Hex) {
  const base = path.basename(originalName).replace(/\.[^.]+$/, "");
  const ext = NEEDS_CONVERSION.test(originalName) ? "jpg" : path.extname(originalName).slice(1).toLowerCase().replace("jpeg", "jpg");
  const safe = base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "photo";
  return `drop-${String(sha256Hex).slice(0, 12)}-${safe}.${ext}`;
}

/** Done/2026-12-06/IMG_1.HEIC, adding " (2)" when a name is taken. */
export function doneName(day, name, taken) {
  let candidate = name;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 2; taken.has(candidate); i++) candidate = `${stem} (${i})${ext}`;
  return path.join(day, candidate);
}

/** The batch id the queue command prints, or null. */
export function batchIdFrom(output) {
  const m = /"batchId":\s*"([0-9a-f-]{36})"/i.exec(String(output ?? ""));
  return m ? m[1] : null;
}

/** One line for the activity log the maintainer reads on their phone. */
export function logLine(date, source, message) {
  const t = date.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `${t} · ${source} · ${message}`;
}

/** Whether a changed path should wake the watcher (not our own Done/Problems/log writes). */
export function isInboxChange(rel) {
  if (!rel) return false;
  const parts = String(rel).split(/[\\/]/);
  if (parts.includes(DONE) || parts.includes(PROBLEMS)) return false;
  const last = parts[parts.length - 1];
  if (last === LOG_FILE || last === MAP_FILE || last === "README.txt") return false;
  return true;
}

/**
 * The queue command for one pass: only photos imported since `since`, from
 * the seller's own uploads, so a seller's older listings (eBay ones the
 * pin filter set aside included) never reach the matcher from here.
 */
export function queueArgs(who, since) {
  return ["queue", ...who, "--source", "seller_upload", "--since", since, "--limit", "500", "--include-non-pins", "--apply"];
}

/** The keys not seen before, now remembered in `seen`. */
export function firstNotice(seen, keys) {
  const fresh = keys.filter((k) => !seen.has(k));
  for (const k of fresh) seen.add(k);
  return fresh;
}
