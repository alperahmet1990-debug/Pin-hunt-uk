/**
 * Bulk Image Matcher — split a photo of several pins into one photo per pin.
 *
 * Seller batches include group photos (a boxed set, a "set of 4", a lot).
 * One photo of several pins must never become one pin's photo, so since #824
 * the review page defaults them to Skip. Splitting keeps the pictures:
 *
 *   preview  find the pins with board scanning's detector (detectPins): one
 *            AI call, or five on a very large photo, counted against the
 *            bulk matcher's daily AI budget. Nothing is saved.
 *   split    the admin keeps the boxes they want. Each becomes a new item in
 *            the same batch: the padded crop is stored as the item's photo
 *            (a "cropped-N.jpg", so clean-up uses it as it is) and starts at
 *            "uploaded", so the normal pipeline matches, cleans and publishes
 *            it. No AI call.
 *
 * A split-off pin keeps the original's listing hint: the set's catalogue
 * pins become its candidates, but the listing title no longer counts as a
 * strong single-pin clue (it describes the group), and the matcher is told
 * the photo is one pin cut from a group photo (match.ts, fromGroupPhoto).
 *
 * The link lives in `description.split` (no migration):
 *   { sourceItemId, parentItemId, index, of, box }
 * `sourceItemId` is the photo that came from the seller (seller_photos
 * .bulk_item_id points at it), so the listing and the seller's credit are
 * found through it (sourceItemIdFor). The original becomes "skipped" with
 * `description.splitInto` listing its pins, so it can't be split twice.
 */
import { randomUUID, createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import sharp from "sharp";
import type { DetectedPin, TokenUsage } from "../boardScan/detect";
import { quartersHelp } from "../boardScan/detect";
import { cropBox, type Box } from "../boardScan/quality";
import { parseHint, type MatchHint } from "./match";
import { BUCKET, download, reserveFor, type PipelineDeps } from "./pipeline";
import { logRetry, withRetry, type RetryOptions } from "./retry";

/** Photos that can be split: not yet on their way to publishing. */
export const SPLITTABLE = ["suggested", "unmatched", "flagged", "skipped"];
/** At most this many pins from one photo (a large lot is better uploaded as single photos). */
export const MAX_SPLIT = 12;
/** A box narrower or shorter than this (fraction of the photo) is a speck, not a pin. */
export const MIN_BOX_SIDE = 0.04;
/** Detected boxes run a little tight: the same padding board scanning uses. */
export const SPLIT_CROP_PAD = 0.06;

export class SplitError extends Error {
  constructor(message: string, readonly status = 409) { super(message); }
}

export interface SplitLink {
  sourceItemId: string;
  parentItemId: string;
  index: number;
  of: number;
  box: Box;
}

export interface SplitItem {
  id: string;
  batch_id: string;
  status: string;
  original_path: string;
  original_filename?: string | null;
  description?: unknown;
}

export interface SplitDeps extends Pick<PipelineDeps, "db" | "reserve" | "env"> {
  /** Find the pins (default: board scanning's detectPins with the matcher's model). */
  detect: (photo: { image: Buffer; width: number; height: number }) => Promise<{ pins: DetectedPin[]; truncated: boolean; usage: TokenUsage }>;
  retry?: RetryOptions;
  now?: () => number;
}

export interface SplitPreview {
  boxes: Array<{ box: Box; label: string }>;
  /** More pins than MAX_SPLIT were found; only the first are offered. */
  truncated: boolean;
  aiCalls: number;
  /** The photo's size, so the review page can draw the boxes on it. */
  width: number;
  height: number;
}

const desc = (item: { description?: unknown }) =>
  (item.description && typeof item.description === "object" ? item.description : {}) as Record<string, unknown>;

/** The split link of a split-off pin, validated (it comes from a jsonb column), or null. */
export function splitLinkOf(item: { description?: unknown }): SplitLink | null {
  const s = desc(item).split as Partial<SplitLink> | undefined;
  if (!s || typeof s !== "object" || typeof s.sourceItemId !== "string" || typeof s.parentItemId !== "string") return null;
  return s as SplitLink;
}

/** Why this item can't be split now, or null. */
export function cannotSplit(item: SplitItem): string | null {
  if (Array.isArray(desc(item).splitInto)) return "This photo has already been split.";
  if (!SPLITTABLE.includes(item.status)) return `This photo is ${item.status} and can't be split now.`;
  return null;
}

/** Boxes sent back by the review page: 2 to MAX_SPLIT, each inside the photo and not a speck. */
export function parseSplitBoxes(raw: unknown): Box[] | null {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_SPLIT) return null;
  const boxes: Box[] = [];
  for (const r of raw) {
    const b = r as Partial<Box> | null;
    if (!b || ![b.x, b.y, b.w, b.h].every((n) => typeof n === "number" && Number.isFinite(n))) return null;
    const x = Math.max(0, b.x!), y = Math.max(0, b.y!);
    const w = Math.min(1 - x, b.w!), h = Math.min(1 - y, b.h!);
    if (w < MIN_BOX_SIDE || h < MIN_BOX_SIDE) return null;
    boxes.push({ x, y, w, h });
  }
  return boxes;
}

/** The hint a split-off pin is matched with: the group's, minus what only fits the whole photo. */
export function hintForSplitPin(parentHint: MatchHint | undefined): MatchHint {
  const { textStrong: _strong, ...rest } = parentHint ?? {};
  return { ...rest, fromGroupPhoto: true };
}

function label(pin: DetectedPin): string {
  return [pin.characters.join(", "), pin.text].filter(Boolean).join(" · ").slice(0, 80);
}

/** Find the pins on a photo, for the admin to choose from. Saves nothing. */
export async function previewSplit(item: SplitItem, deps: SplitDeps): Promise<SplitPreview> {
  const why = cannotSplit(item);
  if (why) throw new SplitError(why);
  const photo = await download(deps.db, item.original_path, deps.retry);
  const meta = await sharp(photo).metadata();
  const width = meta.width ?? 0, height = meta.height ?? 0;
  if (!width || !height) throw new SplitError("This photo can't be read.", 422);

  // Detection: one call, plus four quarter passes on a very large photo (detectPins).
  const calls = quartersHelp(width, height) ? 5 : 1;
  const budget = await reserveFor(deps, calls);
  if (!budget.allowed) throw new SplitError(budget.reason, 429);

  const found = await deps.detect({ image: photo, width, height });
  const pins = found.pins.filter((p) => p.box.w >= MIN_BOX_SIDE && p.box.h >= MIN_BOX_SIDE);
  if (pins.length < 2) {
    throw new SplitError(pins.length === 1
      ? "Only one pin was found in this photo, so there's nothing to split. Review it as one pin, or skip it."
      : "No pins were found in this photo. Skip it, or flag it.", 422);
  }
  return {
    boxes: pins.slice(0, MAX_SPLIT).map((p) => ({ box: p.box, label: label(p) })),
    truncated: found.truncated || pins.length > MAX_SPLIT,
    aiCalls: found.usage.calls,
    width,
    height,
  };
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * Split a photo into one new item per box. The original is claimed first
 * (a conditional update), so a double click can't split it twice; if
 * anything fails, it goes back to how it was and the new photos are removed.
 */
export async function splitItem(item: SplitItem, boxes: Box[], adminId: string, deps: SplitDeps): Promise<{ itemIds: string[] }> {
  const why = cannotSplit(item);
  if (why) throw new SplitError(why);
  const retry = { onRetry: logRetry("split"), ...deps.retry };
  const now = deps.now ?? Date.now;
  const before = desc(item);

  const { data: claimed, error: claimErr } = await deps.db.from("bulk_image_items")
    .update({ status: "skipped", description: { ...before, splitInto: [] }, review_notes: "Splitting into single pins…" })
    .eq("id", item.id).eq("status", item.status)
    .select("id").maybeSingle();
  if (claimErr) throw new Error(claimErr.message);
  if (!claimed) throw new SplitError("This photo changed while you were splitting it. Reload and try again.");

  const uploaded: string[] = [];
  let inserted: string[] = [];
  try {
    const photo = await download(deps.db, item.original_path, deps.retry);
    const meta = await sharp(photo).metadata();
    const width = meta.width ?? 0, height = meta.height ?? 0;
    if (!width || !height) throw new SplitError("This photo can't be read.", 422);

    const parentLink = splitLinkOf(item);
    const sourceItemId = parentLink?.sourceItemId ?? item.id;
    const hint = hintForSplitPin(parseHint(before.hint));
    const base = (item.original_filename ?? "photo").replace(/\.[a-z0-9]+$/i, "").slice(0, 120);

    const rows: Array<Record<string, unknown>> = [];
    const seen = new Set<string>();
    for (const [i, box] of boxes.entries()) {
      const crop = await cropBox(photo, width, height, box, SPLIT_CROP_PAD);
      const digest = sha256(crop);
      if (seen.has(digest)) continue; // the same box twice
      seen.add(digest);
      const cm = await sharp(crop).metadata();
      const id = randomUUID();
      const path = `${item.batch_id}/${id}/cropped-${now()}.jpg`;
      await withRetry(async () => {
        const { error } = await deps.db.storage.from(BUCKET).upload(path, crop, { contentType: "image/jpeg", upsert: true });
        if (error) throw new Error(`Could not store pin ${i + 1}: ${error.message}`);
      }, retry);
      uploaded.push(path);
      rows.push({
        id,
        batch_id: item.batch_id,
        created_by: adminId,
        status: "uploaded",
        original_filename: `${base} (pin ${i + 1} of ${boxes.length}).jpg`,
        original_path: path,
        original_sha256: digest,
        width: cm.width ?? null,
        height: cm.height ?? null,
        description: {
          hint,
          split: { sourceItemId, parentItemId: item.id, index: i + 1, of: boxes.length, box } satisfies SplitLink,
        },
      });
    }

    await withRetry(async () => {
      const { error } = await deps.db.from("bulk_image_items").insert(rows);
      if (error) throw new Error(`Could not save the pins: ${error.message}`);
    }, retry);
    const itemIds = rows.map((r) => r.id as string);
    inserted = itemIds;

    await withRetry(async () => {
      const { error } = await deps.db.from("bulk_image_items")
        .update({ description: { ...before, splitInto: itemIds }, review_notes: `Split into ${itemIds.length} pins` })
        .eq("id", item.id);
      if (error) throw new Error(error.message);
    }, retry);
    return { itemIds };
  } catch (err) {
    // Put the original back and remove what was stored, so the admin can try again.
    if (inserted.length) await deps.db.from("bulk_image_items").delete().in("id", inserted).eq("status", "uploaded");
    await deps.db.from("bulk_image_items")
      .update({ status: item.status, description: before, review_notes: (item as { review_notes?: string | null }).review_notes ?? null })
      .eq("id", item.id).eq("status", "skipped");
    if (uploaded.length) await deps.db.storage.from(BUCKET).remove(uploaded).catch(() => {});
    throw err;
  }
}

/**
 * The item whose seller photo this is: the item itself, or for a pin split
 * from a group photo, the group photo that came from the seller. Used to find
 * the listing and the seller's credit (seller_photos.bulk_item_id).
 */
export async function sourceItemIdFor(db: SupabaseClient, itemId: string): Promise<string> {
  const { data, error } = await db.from("bulk_image_items").select("description").eq("id", itemId).maybeSingle();
  if (error || !data) return itemId;
  return splitLinkOf(data as { description?: unknown })?.sourceItemId ?? itemId;
}
