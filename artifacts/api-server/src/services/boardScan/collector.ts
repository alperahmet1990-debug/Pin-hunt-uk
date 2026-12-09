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
 * Caps (collectorLimits.ts) fail closed: if the boards can't be counted, no
 * board is started. A cheap count (assertWithinCaps) runs before the photo
 * is decoded; the binding check is reserveBoard, which counts and stores the
 * new board in one locked database step (migration 112), so parallel
 * uploads can't get past either daily cap.
 *
 * Retention: a collector's board, its photo and its crops are deleted 30
 * days after upload. A crop that was sent in was copied into the
 * contributions bucket when it was sent, so it is kept with its contribution.
 */
import { createSupabaseUserRepository } from "@workspace/pin-repository";
import { contributionBlock, createKeyedLock } from "../contributionRules";
import * as store from "./store";
import type { BoardScan, BoardScanItem } from "./store";
import { COST_LIMIT_NOTE, isRunning, reconcileStale } from "./pipeline";
import {
  COLLECTOR_RETENTION_DAYS,
  collectorGlobalDailyBoards,
  collectorMaxPins,
  collectorUserDailyBoards,
} from "./collectorLimits";

const DAY_MS = 24 * 60 * 60 * 1000;

export class CollectorError extends Error {
  constructor(message: string, public status = 400, public code?: string) {
    super(message);
  }
}

// ── Caps ─────────────────────────────────────────────────────────────────────

const CAP_UNAVAILABLE = "Board scanning isn't available right now. Please try again later.";
const BUSY_TODAY = "Board scanning is busy today. Please try again tomorrow.";

function userCapError(): CollectorError {
  const perUser = collectorUserDailyBoards();
  return new CollectorError(
    `You've scanned ${perUser} board${perUser === 1 ? "" : "s"} today, the most for one day. You can scan more tomorrow.`,
    429, "daily_board_cap",
  );
}

/**
 * A cheap early check, run before the photo is decoded: throws a
 * CollectorError when this collector, or everyone together, is already at
 * the daily limit. Fails closed. Not atomic on its own; reserveBoard is the
 * check that counts.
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
    throw new CollectorError(CAP_UNAVAILABLE, 503, "cap_unavailable");
  }
  if (mine >= collectorUserDailyBoards()) throw userCapError();
  if (everyone >= collectorGlobalDailyBoards()) throw new CollectorError(BUSY_TODAY, 429, "global_board_cap");
}

/**
 * Store a new queued collector board, only if both daily caps allow it,
 * in one locked database step. Throws a CollectorError (429) at a cap, or
 * 503 when the database can't answer (fails closed).
 */
export async function reserveBoard(
  userId: string,
  photo: { sha256: string; width: number; height: number },
): Promise<BoardScan> {
  let result: store.CollectorReservation;
  try {
    result = await store.reserveCollectorScan({
      userId,
      imageSha256: photo.sha256,
      width: photo.width,
      height: photo.height,
      userLimit: collectorUserDailyBoards(),
      globalLimit: collectorGlobalDailyBoards(),
    });
  } catch (err) {
    console.warn("[board-scan] collector board reservation failed, refusing:", err instanceof Error ? err.message : err);
    throw new CollectorError(CAP_UNAVAILABLE, 503, "cap_unavailable");
  }
  if (result.outcome !== "ok") {
    throw result.outcome === "user_cap" ? userCapError() : new CollectorError(BUSY_TODAY, 429, "global_board_cap");
  }
  return result.scan;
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

/**
 * What a collector is told about a board's problem. The stored text is for
 * admins and the server log (it can hold provider, storage or database
 * errors), so collectors only ever see one of these.
 */
export const COLLECTOR_BOARD_NOTES = {
  noPins: "No pins were found in this photo. Try a closer, brighter photo of the board.",
  failed: "This board couldn't be scanned. Please try again with a new photo.",
  someUnmatched: "Some pins on this board couldn't be matched.",
} as const;

export const COLLECTOR_PIN_NOTES = {
  costLimit: COST_LIMIT_NOTE,
  failed: "We couldn't match this pin.",
  notPictureChecked: "This match wasn't checked against a picture.",
} as const;

export function collectorBoardNote(scan: Pick<BoardScan, "status" | "error">): string | null {
  if (!scan.error) return null;
  if (scan.error.startsWith("No pins were found")) return COLLECTOR_BOARD_NOTES.noPins;
  if (scan.status === "failed") return COLLECTOR_BOARD_NOTES.failed;
  return COLLECTOR_BOARD_NOTES.someUnmatched;
}

export function collectorPinNote(item: Pick<BoardScanItem, "match_status" | "error">): string | null {
  if (!item.error) return null;
  if (item.error === COST_LIMIT_NOTE) return COLLECTOR_PIN_NOTES.costLimit;
  if (item.match_status === "failed") return COLLECTOR_PIN_NOTES.failed;
  if (item.error.includes("checked against a picture")) return COLLECTOR_PIN_NOTES.notPictureChecked;
  return null;
}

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
      error: collectorBoardNote(scan),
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
    note: collectorPinNote(i),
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

/** One "Send this photo" at a time per collector in this server process. */
const sendLock = createKeyedLock();

/**
 * Turn one crop from the collector's board into a pending contributed photo
 * of `pinId` (a pinhunt id). Same rules as any contribution
 * (services/contributionRules.ts): the rights tick, the daily photo cap
 * (fails closed), the pin must exist, one pending photo per pin per
 * collector. Never publishes.
 *
 * A collector's sends run one at a time, so two parallel requests can't both
 * pass the "already sent" and "already pending" checks. The item's photo is
 * also recorded with a conditional update, as a backstop across servers.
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

  return sendLock(userId, async () => {
    const item = await store.getItem(scan.id, itemId);
    if (!item || item.decision === "excluded" || !item.crop_path) throw new CollectorError("Pin not found on this board", 404, "not_found");
    if (item.pin_image_id) throw new CollectorError("You've already sent this photo.", 409, "already_sent");

    const block = await contributionBlock(userId, pinId);
    if (block) throw new CollectorError(block.error, block.status, block.code);

    // Copied, not moved: the board keeps its crop until the board is deleted,
    // and the contribution keeps its own copy after that.
    const storagePath = `${userId}/${pinId}/board-${item.id}.jpg`;
    const crop = await store.downloadObject(store.BOARD_BUCKET, item.crop_path);
    await store.uploadObject(store.CLEANED_BUCKET, storagePath, crop);
    const userRepo = createSupabaseUserRepository(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!);
    let image;
    try {
      image = await userRepo.createContributedImage(userId, pinId, { storagePath, consentGranted: true });
    } catch (err) {
      await store.removeObjects(store.CLEANED_BUCKET, [storagePath]);
      throw err;
    }
    if (!(await store.setItemImageIfUnset(item.id, image.id))) {
      // Only possible with a parallel send on another server. The photo is
      // already in the review queue; an admin sees it like any other.
      console.warn(`[board-scan] board pin ${item.id} was already sent; contribution ${image.id} kept for review`);
    }
    return { imageId: image.id };
  });
}

// ── Retention ────────────────────────────────────────────────────────────────

/**
 * Delete collectors' boards older than 30 days: the board photo (and the
 * full-size original), every crop, and the rows. Sent crops survive as their
 * own copies in the contributions bucket. Idempotent; returns counts only.
 */
export async function purgeExpiredCollectorBoards(
  now = Date.now(),
  batch = 100,
  maxPages = 50,
): Promise<{ deleted: number; failed: number }> {
  const before = new Date(now - COLLECTOR_RETENTION_DAYS * DAY_MS).toISOString();
  let deleted = 0;
  let failed = 0;
  const seen = new Set<string>();
  let from: string | undefined;
  // Pages oldest first. A board that fails stays for the next run, and the
  // paging means a run of failures can't hide newer expired boards.
  for (let page = 0; page < maxPages; page++) {
    const scans = (await store.listCollectorScansBefore(before, batch, from)).filter((s) => !seen.has(s.id));
    if (scans.length === 0) break;
    for (const scan of scans) {
      seen.add(scan.id);
      if (scan.mode !== "collector") continue; // belt and braces: never an admin's board
      try {
        // Not caught (security review of #1012): if the crops can't be listed,
        // the board row stays, so its crops aren't left with nothing to find them.
        const crops = await store.listObjects(store.BOARD_BUCKET, `${scan.id}/crops`);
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
    from = String(scans[scans.length - 1].created_at);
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
