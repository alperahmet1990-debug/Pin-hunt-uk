/**
 * Clean and publish confirmed Bulk Image Matcher photos without the admin
 * API (scripts/bulk-images-publish.mjs). Production has no API server, so
 * photos promoted from staging (promote-seller-matches.mjs) would otherwise
 * wait as "confirmed" for ever.
 *
 * It does exactly what the Admin screen does, with the same code:
 *   1. clean: confirmed → cleaned through pipeline.ts (live Pixian, the
 *      BULK_CLEAN_DAILY_LIMIT cap, the per-photo retry limit);
 *   2. publish: cleaned → published through publish.ts (PinHunt watermark,
 *      pins.image_url, a pin_images provenance row with the seller credit).
 * It never matches, never confirms a match, and never replaces a pin's
 * existing photo: a pin that already has one is counted and left alone.
 *
 * Without apply it only reads and prints what it would do. Output is counts,
 * batch titles and PinHunt ids only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PinRepository } from "@workspace/pin-repository";
import { normalizePinPhoto } from "../pixian";
import { pausedReasons, processBatch, type PipelineDeps } from "./pipeline";
import { publishItem, PublishBlockedError, sellerCreditForBulkItem, type PublishableItem } from "./publish";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Batches promote-seller-matches.mjs makes ("<seller> · promoted from staging <date> (<n>)"). */
export const PROMOTED_TITLE = "promoted from staging";

export class PublishUsageError extends Error {}

export interface PublishCliOptions {
  batchIds: string[];
  publishedBy?: string;
  apply: boolean;
  production?: string;
  /** Publish photos already cleaned, without cleaning more (no Pixian calls). */
  noClean: boolean;
}

export function parsePublishArgs(argv: string[]): PublishCliOptions {
  const o: PublishCliOptions = { batchIds: [], apply: false, noClean: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new PublishUsageError(`${a} needs a value`);
      return v;
    };
    if (a === "--apply") o.apply = true;
    else if (a === "--no-clean") o.noClean = true;
    else if (a === "--production") o.production = value();
    else if (a === "--published-by") o.publishedBy = value();
    else if (a === "--batch") o.batchIds.push(...value().split(",").map((s) => s.trim()).filter(Boolean));
    else throw new PublishUsageError(`Unknown flag ${a}`);
  }
  for (const id of [...o.batchIds, ...(o.publishedBy ? [o.publishedBy] : [])]) {
    if (!UUID_RE.test(id)) throw new PublishUsageError(`Not an id: ${id.slice(0, 40)}`);
  }
  if (o.apply && !o.publishedBy) throw new PublishUsageError("--apply needs --published-by <your admin profile id>");
  return o;
}

export interface BatchPlan {
  id: string;
  title: string;
  publicDisplay: boolean;
  toClean: number;
  toPublish: number;
  /** Of the photos to clean or publish, how many go to a pin that already has a photo (left alone). */
  pinHasPhoto: number;
  /** Of the same photos, how many carry a seller credit. */
  credited: number;
  published: number;
}

interface ItemRow extends PublishableItem {
  published_image_url?: string | null;
}

async function itemsOf(db: SupabaseClient, batchId: string): Promise<ItemRow[]> {
  const out: ItemRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from("bulk_image_items")
      .select("id, batch_id, status, matched_pinhunt_id, cleaned_path, cleaned_sha256, published_image_url")
      .eq("batch_id", batchId).order("created_at", { ascending: true }).range(from, from + 999);
    if (error) throw new Error(`bulk_image_items: ${error.message}`);
    out.push(...((data ?? []) as ItemRow[]));
    if ((data ?? []).length < 1000) return out;
  }
}

/** The batches to work on: the ones named, or every promoted batch with photos waiting. */
export async function selectBatches(db: SupabaseClient, ids: string[]): Promise<Array<{ id: string; title: string; permission_public_display: boolean; permission_recorded_at: string }>> {
  let q = db.from("bulk_image_batches").select("id, title, permission_public_display, permission_recorded_at");
  q = ids.length ? q.in("id", ids) : q.ilike("title", `%${PROMOTED_TITLE}%`);
  const { data, error } = await q.order("created_at", { ascending: true });
  if (error) throw new Error(`bulk_image_batches: ${error.message}`);
  const rows = (data ?? []) as Array<{ id: string; title: string | null; permission_public_display: boolean; permission_recorded_at: string }>;
  if (ids.length && rows.length !== new Set(ids).size) throw new PublishUsageError("Some of the given batches don't exist.");
  return rows.map((r) => ({ ...r, title: r.title ?? "unnamed" }));
}

async function pinsWithPhoto(db: SupabaseClient, pinhuntIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (let i = 0; i < pinhuntIds.length; i += 100) {
    const { data, error } = await db.from("pins").select("pinhunt_id, image_url").in("pinhunt_id", pinhuntIds.slice(i, i + 100));
    if (error) throw new Error(`pins: ${error.message}`);
    for (const p of (data ?? []) as Array<{ pinhunt_id: string; image_url: string | null }>) if (p.image_url) out.set(p.pinhunt_id, p.image_url);
  }
  return out;
}

/** A photo's own earlier publish (a retry) doesn't count as the pin "already having a photo". */
const ownPhoto = (url: string, itemId: string) => url.includes(`/bulk-${itemId}.jpg`);

export async function planBatch(db: SupabaseClient, batch: { id: string; title: string; permission_public_display: boolean }): Promise<BatchPlan> {
  const items = await itemsOf(db, batch.id);
  const work = items.filter((i) => ["confirmed", "cleaning", "cleaned"].includes(i.status) && i.matched_pinhunt_id);
  const photos = await pinsWithPhoto(db, [...new Set(work.map((i) => i.matched_pinhunt_id!))]);
  let credited = 0;
  for (const i of work) if (await sellerCreditForBulkItem(db, i.id)) credited++;
  return {
    id: batch.id,
    title: batch.title,
    publicDisplay: batch.permission_public_display,
    toClean: work.filter((i) => i.status !== "cleaned").length,
    toPublish: work.length,
    pinHasPhoto: work.filter((i) => { const u = photos.get(i.matched_pinhunt_id!); return !!u && !ownPhoto(u, i.id); }).length,
    credited,
    published: items.filter((i) => i.status === "published").length,
  };
}

export interface PublishCliDeps {
  db: SupabaseClient;
  pinRepo: PinRepository;
  env: NodeJS.ProcessEnv;
  print: (line: string) => void;
  /** Pixian clean-up (default: services/pixian.ts). */
  clean?: (photo: Buffer) => Promise<Buffer>;
}

export interface PublishTotals {
  cleaned: number;
  published: number;
  pinHasPhoto: number;
  failed: number;
  notCleaned: number;
}

/** Prints the plan; with apply, cleans and publishes. Returns the exit code. */
export async function executePublishCli(o: PublishCliOptions, d: PublishCliDeps): Promise<number> {
  const { db, print } = d;
  const batches = await selectBatches(db, o.batchIds);
  if (batches.length === 0) {
    print(`No ${o.batchIds.length ? "" : `"${PROMOTED_TITLE}" `}batches found.`);
    return 0;
  }
  const plans: BatchPlan[] = [];
  for (const b of batches) plans.push(await planBatch(db, b));
  print(`${o.apply ? "APPLY" : "DRY RUN"}: ${plans.length} batch(es).`);
  for (const p of plans) {
    print(`  ${p.title}: ${p.toClean} to clean (Pixian), ${p.toPublish} to publish (${p.credited} with a seller credit, ${p.pinHasPhoto} skipped: pin already has a photo), ${p.published} already published${p.publicDisplay ? "" : " · NO public display permission: nothing will be published"}`);
  }
  const pixianCalls = o.noClean ? 0 : plans.filter((p) => p.publicDisplay).reduce((n, p) => n + p.toClean, 0);
  print(`Pixian clean-ups: up to ${pixianCalls}${o.noClean ? " (--no-clean)" : ""}.`);
  if (!o.apply) {
    print("Dry run: nothing written. Add --apply --published-by <your admin profile id> to clean and publish.");
    return 0;
  }

  // Checks before any write.
  const { data: admin, error: adminErr } = await db.from("profiles").select("is_admin").eq("id", o.publishedBy!).maybeSingle();
  if (adminErr) throw new Error(`profiles: ${adminErr.message}`);
  if (!(admin as { is_admin?: boolean } | null)?.is_admin) {
    print("--published-by must be an admin profile in this project. Nothing was changed.");
    return 1;
  }
  if (!o.noClean && pixianCalls > 0) {
    if (!d.env.PIXIAN_API_ID || !d.env.PIXIAN_API_SECRET) {
      print("PIXIAN_API_ID / PIXIAN_API_SECRET are not set (or use --no-clean). Nothing was changed.");
      return 1;
    }
    if (o.production && d.env.PIXIAN_TEST_MODE === "true") {
      print("PIXIAN_TEST_MODE=true would put Pixian's test watermark on production photos. Nothing was changed.");
      return 1;
    }
  }

  const totals: PublishTotals = { cleaned: 0, published: 0, pinHasPhoto: 0, failed: 0, notCleaned: 0 };
  const clean = d.clean ?? ((photo: Buffer) => normalizePinPhoto(photo, "image/jpeg"));
  const deps: PipelineDeps = {
    db,
    env: d.env,
    clean,
    match: () => Promise.reject(new Error("matching is not part of publishing")),
  };
  for (const b of batches) {
    if (!b.permission_public_display) continue;
    if (!o.noClean) {
      const before = (await itemsOf(db, b.id)).filter((i) => i.status === "cleaned").length;
      const { done } = await processBatch(b.id, deps, ["clean"]);
      await done;
      const after = (await itemsOf(db, b.id)).filter((i) => i.status === "cleaned").length;
      totals.cleaned += Math.max(0, after - before);
      const paused = pausedReasons(b.id).clean;
      if (paused) print(`  ${b.title}: cleaning paused: ${paused}`);
    }
    const items = await itemsOf(db, b.id);
    totals.notCleaned += items.filter((i) => ["confirmed", "cleaning"].includes(i.status)).length;
    for (const item of items.filter((i) => i.status === "cleaned")) {
      try {
        const r = await publishItem(item, b, o.publishedBy!, { replaceExisting: false }, { db, pinRepo: d.pinRepo });
        const { error } = await db.from("bulk_image_items").update({
          status: "published",
          failed_stage: null,
          error: null,
          published_pin_image_id: r.pinImageId,
          published_image_url: r.publicUrl,
          replaced_image_url: r.replacedImageUrl,
          published_by: o.publishedBy,
          published_at: new Date().toISOString(),
        }).eq("id", item.id);
        if (error) throw new Error(error.message);
        totals.published++;
      } catch (err) {
        if (err instanceof PublishBlockedError && err.code === "has_image") {
          totals.pinHasPhoto++;
          continue;
        }
        totals.failed++;
        print(`  ${item.matched_pinhunt_id ?? item.id}: not published (${err instanceof PublishBlockedError ? err.code : "error"})`);
        if (!(err instanceof PublishBlockedError)) {
          await db.from("bulk_image_items").update({
            status: "failed", failed_stage: "publish", error: (err instanceof Error ? err.message : String(err)).slice(0, 500),
          }).eq("id", item.id).eq("status", "cleaned");
        }
      }
    }
    print(`  ${b.title}: done.`);
  }
  print("");
  print(`Cleaned ${totals.cleaned}, published ${totals.published}, left alone (pin already has a photo) ${totals.pinHasPhoto}, failed ${totals.failed}, still waiting to be cleaned ${totals.notCleaned}.`);
  return totals.failed > 0 ? 1 : 0;
}

/** For the script, which loads this file as its only bundle. */
export { createSupabasePinRepository } from "@workspace/pin-repository";
