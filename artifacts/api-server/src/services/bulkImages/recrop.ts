/**
 * Replace published matcher photos with re-cleaned ones (scripts/bulk-images-recrop.mjs).
 *
 * Photos promoted to production before the pin box was carried across were
 * cleaned without the crop to the main pin, so many kept the seller's backing
 * card. They were re-cleaned with the crop outside the database (cropped,
 * then Pixian) and reviewed; this puts the approved ones live.
 *
 * Input: a folder with recrop.json, [{ itemId, file }] (file relative to the
 * folder: the cleaned JPEG). For each row, only when the item is published
 * and its pin still shows the photo this item published:
 *   1. the cleaned file goes to the private bucket (cleaned-crop.jpg) and the
 *      item points at it;
 *   2. the watermarked copy goes to a NEW public path (bulk-<item>-crop.jpg),
 *      so phones and the CDN don't keep showing the cached old picture;
 *   3. the pin_images row and pins.image_url move to the new address.
 * The old public file is left in place (nothing links to it). A pin whose
 * photo has changed since is skipped, never overwritten.
 */
import { uploadThumbs } from "../catalogueThumbs";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PinRepository } from "@workspace/pin-repository";
import { BULK_SOURCE } from "./publish";
import { BUCKET } from "./pipeline";
import { watermarkPinPhoto } from "../watermark";

/** Supabase's default (one hour), for the re-crop file name that is reused. */
const SHORT_CACHE = "3600";

export { createSupabasePinRepository } from "@workspace/pin-repository";

export class RecropUsageError extends Error {}

export interface RecropOptions {
  production?: string;
  dir: string;
  apply: boolean;
}

export function parseRecropArgs(argv: string[]): RecropOptions {
  const o: Partial<RecropOptions> = { apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") o.apply = true;
    else if (a === "--production") o.production = argv[++i];
    else if (a === "--dir") o.dir = argv[++i];
    else throw new RecropUsageError(`Unknown flag: ${a}`);
  }
  if (!o.dir) throw new RecropUsageError("--dir <folder with recrop.json> is required.");
  if (o.production !== undefined && !o.production) throw new RecropUsageError("--production needs the project ref.");
  return o as RecropOptions;
}

export interface RecropRow { itemId: string; file: string }

export function readRecropManifest(text: string): RecropRow[] {
  const rows = JSON.parse(text) as unknown;
  if (!Array.isArray(rows)) throw new RecropUsageError("recrop.json must be a list.");
  return rows.map((r, i) => {
    const row = r as Partial<RecropRow>;
    if (typeof row?.itemId !== "string" || typeof row?.file !== "string" || row.file.includes("..")) {
      throw new RecropUsageError(`recrop.json row ${i + 1} needs itemId and file.`);
    }
    return { itemId: row.itemId, file: row.file };
  });
}

interface ItemRow { id: string; batch_id: string; status: string; matched_pinhunt_id: string | null }
interface PinRow { id: string; image_url: string | null }

export type RecropResult = "ready" | "not_found" | "not_published" | "pin_missing" | "pin_photo_changed" | "already_recropped";

const isOwnUrl = (url: string | null, pinId: string, itemId: string, suffix = "") =>
  !!url && url.includes(`/pin-catalogue/${pinId}/bulk-${itemId}${suffix}.jpg`);

export async function checkRow(db: SupabaseClient, row: RecropRow): Promise<{ result: RecropResult; item?: ItemRow; pin?: PinRow }> {
  const { data: item, error } = await db.from("bulk_image_items")
    .select("id, batch_id, status, matched_pinhunt_id").eq("id", row.itemId).maybeSingle();
  if (error) throw new Error(`bulk_image_items: ${error.message}`);
  if (!item) return { result: "not_found" };
  const it = item as ItemRow;
  if (it.status !== "published" || !it.matched_pinhunt_id) return { result: "not_published", item: it };
  const { data: pin, error: pinErr } = await db.from("pins").select("id, image_url").eq("pinhunt_id", it.matched_pinhunt_id).maybeSingle();
  if (pinErr) throw new Error(`pins: ${pinErr.message}`);
  if (!pin) return { result: "pin_missing", item: it };
  const p = pin as PinRow;
  if (isOwnUrl(p.image_url, p.id, it.id, "-crop")) return { result: "already_recropped", item: it, pin: p };
  if (!isOwnUrl(p.image_url, p.id, it.id)) return { result: "pin_photo_changed", item: it, pin: p };
  return { result: "ready", item: it, pin: p };
}

export async function recropOne(
  db: SupabaseClient,
  pinRepo: PinRepository,
  item: ItemRow,
  pin: PinRow,
  cleaned: Buffer,
  watermark: (b: Buffer) => Promise<Buffer> = watermarkPinPhoto,
): Promise<string> {
  const sha = createHash("sha256").update(cleaned).digest("hex");
  const privatePath = `${item.batch_id}/${item.id}/cleaned-crop.jpg`;
  const up = await db.storage.from(BUCKET).upload(privatePath, cleaned, { contentType: "image/jpeg", upsert: true });
  if (up.error) throw new Error(`private upload: ${up.error.message}`);

  const publicPath = `${pin.id}/bulk-${item.id}-crop.jpg`;
  const watermarked = await watermark(cleaned);
  // A fixed file name (overwritten if re-cropped again), so the default short cache, not a year.
  const pub = await db.storage.from("pin-catalogue").upload(publicPath, watermarked, { contentType: "image/jpeg", upsert: true, cacheControl: SHORT_CACHE });
  if (pub.error) throw new Error(`public upload: ${pub.error.message}`);
  await uploadThumbs(db.storage, publicPath, watermarked, { cacheControl: SHORT_CACHE });
  const publicUrl = db.storage.from("pin-catalogue").getPublicUrl(publicPath).data.publicUrl;

  const pi = await db.from("pin_images").update({ image_url: publicUrl, content_hash: sha })
    .eq("source", BULK_SOURCE).eq("source_record_id", item.id);
  if (pi.error) throw new Error(`pin_images: ${pi.error.message}`);
  await pinRepo.updatePin(item.matched_pinhunt_id!, { imageUrl: publicUrl, needsFrontImage: false });
  const it = await db.from("bulk_image_items").update({ cleaned_path: privatePath, cleaned_sha256: sha, published_image_url: publicUrl }).eq("id", item.id);
  if (it.error) throw new Error(`bulk_image_items: ${it.error.message}`);
  return publicUrl;
}

export interface RecropDeps {
  db: SupabaseClient;
  pinRepo: PinRepository;
  readFile: (name: string) => Promise<Buffer>;
  print: (line: string) => void;
  watermark?: (b: Buffer) => Promise<Buffer>;
}

/** Plans (and with apply, replaces). Returns the exit code. */
export async function executeRecropCli(opts: RecropOptions, deps: RecropDeps): Promise<number> {
  const rows = readRecropManifest((await deps.readFile("recrop.json")).toString("utf8"));
  const counts: Record<string, number> = {};
  const ready: Array<{ row: RecropRow; item: ItemRow; pin: PinRow }> = [];
  for (const row of rows) {
    const c = await checkRow(deps.db, row);
    counts[c.result] = (counts[c.result] ?? 0) + 1;
    if (c.result === "ready") ready.push({ row, item: c.item!, pin: c.pin! });
  }
  deps.print(`${opts.apply ? "APPLY" : "DRY RUN"}: ${rows.length} photos in recrop.json: ${JSON.stringify(counts)}`);
  if (!opts.apply) {
    deps.print("Dry run: nothing written. Add --apply to replace the ready ones.");
    return 0;
  }
  let done = 0;
  let failed = 0;
  for (const { row, item, pin } of ready) {
    try {
      await recropOne(deps.db, deps.pinRepo, item, pin, await deps.readFile(row.file), deps.watermark);
      done++;
      if (done % 25 === 0) deps.print(`  replaced ${done}/${ready.length}`);
    } catch (err) {
      failed++;
      deps.print(`  ${item.matched_pinhunt_id}: failed (${err instanceof Error ? err.message : String(err)})`);
    }
  }
  deps.print(`Replaced ${done}, failed ${failed}, left alone ${rows.length - ready.length}.`);
  return failed > 0 ? 1 : 0;
}
