/**
 * Collector board scans (#923): the non-admin side of board scanning.
 *
 * A collector's board is a board_scans row with mode 'collector'. It reuses
 * detection and matching (pipeline.ts) but never Pixian and never
 * publishing: the pipeline skips clean-up for it, and cleanItem, approveItem
 * and approveReady refuse it. Migration 112 also stops a collector board
 * from ever having public display permission.
 *
 * What a collector can do with a pin on their board is "Send this photo":
 * the crop becomes a pending contributed photo (the existing review queue),
 * with the rights tick, the daily photo cap and the one-pending-per-pin rule
 * of routes/contribute-pin-image.ts. The crop is sent as cut from the board
 * (no Pixian); an admin reviews it like any other contribution.
 *
 * Caps (collectorLimits.ts), checked before a board is stored, fail closed:
 * if the boards can't be counted, no board is started.
 *
 * Retention: a collector's board, its photo and its crops are deleted 30
 * days after upload. A crop that was sent in was copied into the
 * contributions bucket when it was sent, so it is kept with its contribution.
 */
import { createSupabasePinRepository, createSupabaseUserRepository } from "@workspace/pin-repository";
import { withinPhotoCap, dailyLimit } from "../usage-caps";
import * as store from "./store";
import type { BoardScan, BoardScanItem } from "./store";
import { isRunning, reconcileStale } from "./pipeline";
import {
  COLLECTOR_RETENTION_DAYS,
  collectorGlobalDailyBoards,
  collectorMaxPins,
  collectorCropPath,
  collectorUserDailyBoards,
} from "./collectorLimits";

const DAY_MS = 24 * 60 * 60 * 1000;

export class CollectorError extends Error {
  constructor(message: string, public status = 400, public code?: string) {
    super(message);
  }
}

// ── Caps ─────────────────────────────────────────────────────────────────────

/**
 * Throws a CollectorError unless this collector may start another board now:
 * under their own daily limit and under everyone's together. Fails closed.
 */
export async function assertWithinCaps(userId: string, now = Date.now()): Promise<void> {
  const since = new Date(now - DAY_MS).toISOString();
  let mine: number;
  let everyone: number;
  try {
    [mine, everyone] = await Promise.all([
      store.countCollectorScansSince(since, userId),
      store.countCollectorScansSince(since),
    ]);
  } catch (err) {
    console.warn("[board-scan] collector cap check failed, refusing:", err instanceof Error ? err.message : err);
    throw new CollectorError("Board scanning isn't available right now. Please try again later.", 503, "cap_unavailable");
  }
  const perUser = collectorUserDailyBoards();
  if (mine >= perUser) {
    throw new CollectorError(
      `You've scanned ${perUser} board${perUser === 1 ? "" : "s"} today, the most for one day. You can scan more tomorrow.`,
      429, "daily_board_cap",
    );
  }
  if (everyone >= collectorGlobalDailyBoards()) {
    throw new CollectorError("Board scanning is busy today. Please try again tomorrow.", 429, "global_board_cap");
  }
}

// ── Loading ──────────────────────────────────────────────────────────────────

/** The collector's own board, or a 404 (another collector's board, or an admin's, looks the same as none). */
export async function ownBoard(userId: string, scanId: string): Promise<BoardScan> {
  const scan = await store.getScan(scanId);
  if (!scan || scan.mode !== "collector" || scan.created_by !== userId) {
    throw new CollectorError("Board not found", 404, "not_found");
  }
  return reconcileStale(scan);
}

// ── What a collector sees ────────────────────────────────────────────────────

/**
 * Only public PinHunt catalogue photos are shown to collectors: an https
 * photo in this project's public pin-catalogue bucket. Pin & Pop references,
 * other hosts and private buckets never are.
 */
export function isPublicCatalogueUrl(url: string | null | undefined, supabaseUrl = process.env.SUPABASE_URL): boolean {
  if (!url || !supabaseUrl) return false;
  const base = supabaseUrl.replace(/\/+$/, "");
  if (!base.startsWith("https://")) return false;
  const prefix = `${base}/storage/v1/object/public/pin-catalogue/`;
  return url.startsWith(prefix) && !url.slice(prefix.length).includes("..");
}

export const COLLECTOR_CANDIDATES = 5;

/** A collector's board as the app shows it: no permission record, costs, Pin & Pop pictures or admin fields. */
export async function collectorView(scan: BoardScan) {
  const items = (await store.listItems(scan.id)).filter((i) => i.decision !== "excluded");
  const [boardUrls, cropUrls] = await Promise.all([
    store.signedUrls(store.BOARD_BUCKET, [scan.image_path]),
    store.signedUrls(store.BOARD_BUCKET, items.map((i) => i.crop_path ?? "")),
  ]);
  return {
    board: {
      id: scan.id,
      status: scan.status,
      processing: isRunning(scan.id),
      error: scan.error ?? null,
      createdAt: scan.created_at,
      imageUrl: boardUrls[scan.image_path] ?? null,
      pinCount: items.length,
      /** More pins than the limit were found; only the first ones were kept. */
      pinLimitReached: !!scan.detection_truncated,
      maxPins: collectorMaxPins(),
      /** Some pins weren't matched because the board reached its cost ceiling. */
      costLimitReached: (scan.stats?.costLimitStopped ?? 0) > 0,
      deleteAfter: new Date(new Date(scan.created_at).getTime() + COLLECTOR_RETENTION_DAYS * DAY_MS).toISOString(),
    },
    pins: items.map((i) => collectorItem(i, cropUrls)),
  };
}

function collectorItem(i: BoardScanItem, cropUrls: Record<string, string>) {
  return {
    id: i.id,
    position: i.position,
    box: i.box,
    cropUrl: i.crop_path ? cropUrls[i.crop_path] ?? null : null,
    matchStatus: i.match_status,
    note: i.error ?? null,
    candidates: (i.candidates ?? []).slice(0, COLLECTOR_CANDIDATES).map((c) => ({
      pinId: c.pinId,
      title: c.title,
      collection: c.collection ?? null,
      confidence: c.confidence,
      checkedAgainstPhoto: c.verified === true,
      imageUrl: isPublicCatalogueUrl(c.imageUrl) ? c.imageUrl : null,
    })),
    sent: !!i.pin_image_id,
  };
}

// ── "Send this photo" ────────────────────────────────────────────────────────

/**
 * Turn one crop from the collector's board into a pending contributed photo
 * of `pinId` (a pinhunt id). Same rules as any contribution: the rights tick,
 * the daily photo cap (fails closed), the pin must exist, one pending photo
 * per pin per collector. Never publishes.
 */
export async function sendCrop(
  userId: string,
  scan: BoardScan,
  itemId: string,
  body: { pinId?: unknown; consentGranted?: unknown },
): Promise<{ imageId: string }> {
  const pinId = typeof body.pinId === "string" ? body.pinId.trim() : "";
  if (!pinId || pinId.includes("/") || pinId.length > 64) throw new CollectorError("pinId is required");
  if (body.consentGranted !== true) throw new CollectorError("Rights consent is required to contribute a pin image.", 400, "consent_required");

  const item = await store.getItem(scan.id, itemId);
  if (!item || item.decision === "excluded" || !item.crop_path) throw new CollectorError("Pin not found on this board", 404, "not_found");
  if (item.pin_image_id) throw new CollectorError("You've already sent this photo.", 409, "already_sent");

  if (!(await withinPhotoCap(userId))) {
    throw new CollectorError(
      `You've sent ${dailyLimit("photo")} photos today, the most for one day. You can send more tomorrow.`,
      429, "daily_photo_cap",
    );
  }
  const url = process.env.SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  if (!(await createSupabasePinRepository(url, key).getPinByPinhuntId(pinId))) {
    throw new CollectorError("We couldn't find that pin.", 404, "pin_not_found");
  }
  const userRepo = createSupabaseUserRepository(url, key);
  if (await userRepo.hasPendingContributedImage(userId, pinId)) {
    throw new CollectorError("You've already sent a photo of this pin — it's waiting for review.", 409, "already_pending");
  }

  // Copied, not moved: the board keeps its crop until the board is deleted,
  // and the contribution keeps its own copy after that.
  const storagePath = collectorCropPath(userId, pinId, item.id);
  const crop = await store.downloadObject(store.BOARD_BUCKET, item.crop_path);
  await store.uploadObject(store.CLEANED_BUCKET, storagePath, crop);
  let image;
  try {
    image = await userRepo.createContributedImage(userId, pinId, { storagePath, consentGranted: true });
  } catch (err) {
    await store.removeObjects(store.CLEANED_BUCKET, [storagePath]);
    throw err;
  }
  await store.updateItem(item.id, { pin_image_id: image.id });
  return { imageId: image.id };
}

// ── Retention ────────────────────────────────────────────────────────────────

/**
 * Delete collectors' boards older than 30 days: the board photo (and the
 * full-size original), every crop, and the rows. Sent crops survive as their
 * own copies in the contributions bucket. Idempotent; returns counts only.
 */
export async function purgeExpiredCollectorBoards(now = Date.now(), batch = 100): Promise<{ deleted: number; failed: number }> {
  const before = new Date(now - COLLECTOR_RETENTION_DAYS * DAY_MS).toISOString();
  const scans = await store.listCollectorScansBefore(before, batch);
  let deleted = 0;
  let failed = 0;
  for (const scan of scans) {
    if (scan.mode !== "collector") continue; // belt and braces: never an admin's board
    try {
      const crops = await store.listObjects(store.BOARD_BUCKET, `${scan.id}/crops`).catch(() => [] as string[]);
      const paths = [scan.image_path, ...(scan.stats?.original ? [scan.stats.original.path] : []), ...crops]
        .filter((p) => p && p !== "pending");
      await store.removeObjects(store.BOARD_BUCKET, paths);
      await store.deleteScan(scan.id);
      deleted += 1;
    } catch (err) {
      failed += 1;
      console.warn("[board-scan] collector board not deleted:", err instanceof Error ? err.message : err);
    }
  }
  return { deleted, failed };
}

export const COLLECTOR_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Runs the 30-day sweep at start-up, then every 6 hours. It runs even with
 * collector scanning switched off, so boards from before it was switched off
 * still go on time.
 */
export function startCollectorRetention(
  log: { info: (obj: object, msg: string) => void },
  intervalMs = COLLECTOR_SWEEP_INTERVAL_MS,
): () => void {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return () => {};
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      const counts = await purgeExpiredCollectorBoards();
      if (counts.deleted || counts.failed) log.info(counts, "Old collector boards deleted");
    } catch (err) {
      console.warn("[board-scan] collector retention sweep failed:", err instanceof Error ? err.message : err);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
