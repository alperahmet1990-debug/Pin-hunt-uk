/**
 * Collector board scanning (#923): scan a whole board of pins.
 *
 * POST /scan/board                              Upload a board photo; matching runs in the background.
 * GET  /scan/board/:id                          The collector's own board and its pins.
 * POST /scan/board/:id/pins/:itemId/send        "Send this photo": { pinId, consentGranted: true }
 *                                               → a pending contributed photo (review queue).
 *
 * Signed-in accounts the collector_board_scan feature flag covers (#924:
 * admins first): starting a board and sending a photo check it on the
 * server, so the paid AI can't be reached by skipping the app. Off unless
 * BOARD_SCAN_COLLECTOR_ENABLED=true: every route 404s otherwise, checked
 * before sign-in, so the AI spend can't start on a server by accident.
 *
 * Uploads are also limited per collector per minute (in memory, per server
 * process), and the daily caps are checked once cheaply before the photo is
 * decoded, so a collector at their limit can't keep the server busy decoding
 * photos. The binding cap check stores the board in one locked step.
 *
 * Limits (services/boardScan/collectorLimits.ts, from the #921 decision):
 * 60 pins and $0.15 of AI per board, a per-collector and a global daily
 * board cap that fail closed. No Pixian and no publishing, ever
 * (services/boardScan/collector.ts). Boards are deleted after 30 days.
 */
import { Router, type IRouter, type Response, type NextFunction } from "express";
import { isAiConfigured } from "@workspace/integrations-openai-ai-server";
import { requireUser, type AuthedRequest } from "../middlewares/auth";
import { createRateLimiter, type RateLimiter } from "../services/market/price-request/rate-limit";
import { enqueue } from "../services/boardScan/pipeline";
import { isBlankPhoto, normaliseBoardPhoto, sha256 } from "../services/boardScan/quality";
import * as store from "../services/boardScan/store";
import { collectorEnabled } from "../services/boardScan/collectorLimits";
import { assertWithinCaps, CollectorError, collectorView, ownBoard, reserveBoard, sendCrop } from "../services/boardScan/collector";
import { isHeicPhoto } from "./board-scans";

const router: IRouter = Router();

type UserRequest = AuthedRequest;

/** Flag off: every route is a 404 for everyone, before sign-in is checked. */
function collectorGate(_req: UserRequest, res: Response, next: NextFunction) {
  if (!collectorEnabled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  next();
}

/**
 * Only accounts the collector_board_scan flag covers may start a board or
 * send a photo (the AI and storage spend). Not covered: the same 404 as the
 * switch being off, which the app reads as "not available". The check
 * failing: 503, never let through.
 */
async function requireFeature(req: UserRequest, res: Response, next: NextFunction) {
  try {
    if (!(await store.canUseFeature(req.userId!, store.COLLECTOR_FEATURE))) {
      res.status(404).json({ error: "Not found" });
      return;
    }
  } catch (err) {
    // Not the raw message: it could carry query details into the logs.
    console.error("[board-scan] feature check failed", err instanceof Error ? err.name : typeof err);
    res.status(503).json({ error: "Board scanning is unavailable right now. Please try again later." });
    return;
  }
  next();
}

/** Board uploads per collector per minute (each one decodes a large photo). */
export const UPLOADS_PER_MINUTE = 6;
let uploadLimit: RateLimiter = createRateLimiter(UPLOADS_PER_MINUTE, 60_000);

/**
 * "Send this photo" per collector per minute: ahead of the flag check, so
 * nobody can make unlimited database reads through it.
 */
export const SENDS_PER_MINUTE = 30;
let sendLimit: RateLimiter = createRateLimiter(SENDS_PER_MINUTE, 60_000);

/**
 * Board reads per collector per minute. The app polls every 2.5 s while a
 * board is being read (24 a minute), so this only stops a runaway client.
 */
export const READS_PER_MINUTE = 60;
let readLimit: RateLimiter = createRateLimiter(READS_PER_MINUTE, 60_000);

/** For tests. */
export function resetCollectorUploadLimitForTests() {
  uploadLimit = createRateLimiter(UPLOADS_PER_MINUTE, 60_000);
  sendLimit = createRateLimiter(SENDS_PER_MINUTE, 60_000);
  readLimit = createRateLimiter(READS_PER_MINUTE, 60_000);
}

function limitUploads(req: UserRequest, res: Response, next: NextFunction) {
  if (!uploadLimit.take(req.userId ?? "")) {
    res.status(429).json({ error: "Too many photos at once. Please wait a minute and try again.", code: "rate_limited" });
    return;
  }
  next();
}

function limitSends(req: UserRequest, res: Response, next: NextFunction) {
  if (!sendLimit.take(req.userId ?? "")) {
    res.status(429).json({ error: "Too many photos at once. Please wait a minute and try again.", code: "rate_limited" });
    return;
  }
  next();
}

function limitReads(req: UserRequest, res: Response, next: NextFunction) {
  if (!readLimit.take(req.userId ?? "")) {
    res.status(429).json({ error: "Too many requests. Please wait a minute and try again.", code: "rate_limited" });
    return;
  }
  next();
}

function fail(res: Response, err: unknown) {
  if (err instanceof CollectorError) {
    res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    return;
  }
  // Details stay in the server log; the app gets a plain message.
  console.error("[board-scan] collector request failed:", err instanceof Error ? err.message : err);
  res.status(500).json({ error: "Something went wrong with this board. Please try again." });
}

const MAX_IMAGE_BASE64_CHARS = 18_000_000; // ~13MB photo; app.ts accepts 20mb bodies
/** Largest collector photo, in pixels (about 50 MP; a 48 MP phone photo fits). */
export const COLLECTOR_MAX_INPUT_PIXELS = 50_000_000;

router.post("/scan/board", collectorGate, requireUser, limitUploads, requireFeature, async (req: UserRequest, res: Response) => {
  try {
    const userId = req.userId!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
    if (!imageBase64) { res.status(400).json({ error: "imageBase64 is required" }); return; }
    if (imageBase64.length > MAX_IMAGE_BASE64_CHARS) { res.status(413).json({ error: "Photo is too large." }); return; }
    if (!isAiConfigured()) { res.status(503).json({ error: "Pin recognition isn't available right now." }); return; }

    // The collector's own photo, theirs to have processed, not from a catalogue or website.
    const p = (body.permission ?? {}) as Record<string, unknown>;
    if (p.ownPhoto !== true || p.processing !== true) {
      res.status(400).json({ error: "Confirm this is your own photo and that PinHunt may process it.", code: "permission_required" });
      return;
    }
    if (p.notThirdPartyCatalogue !== true) {
      res.status(400).json({ error: "Confirm the photo isn't taken from Pin & Pop or another catalogue or website.", code: "permission_required" });
      return;
    }

    // Cheap count first, so a collector at a daily limit costs no photo decode.
    // A photo they already scanned is refused here too while they're at their
    // limit; under it, the same photo still returns the earlier board below.
    await assertWithinCaps(userId);

    let normalised;
    const raw = Buffer.from(imageBase64, "base64");
    try {
      // An explicit, conservative pixel limit for collectors (security review
      // of #1012): checked from the header, so a huge image is refused before
      // any full decode. The app sends photos at up to 4000 px.
      normalised = await normaliseBoardPhoto(raw, undefined, { limitInputPixels: COLLECTOR_MAX_INPUT_PIXELS, failOn: "error" });
    } catch (err) {
      const tooLarge = err instanceof Error && /pixel limit/i.test(err.message);
      res.status(400).json({
        error: tooLarge
          ? "That photo is too large. Please send a smaller one."
          : isHeicPhoto(raw) ? "This photo format can't be read yet. Please send it as a JPEG." : "That file couldn't be read as a photo.",
        ...(tooLarge ? { code: "photo_too_large" } : {}),
      });
      return;
    }
    if (await isBlankPhoto(normalised.image)) {
      res.status(400).json({ error: "That photo is blank. Please take it again." });
      return;
    }

    // The same photo again returns the earlier board: no second charge, no cap used.
    const sha = sha256(normalised.image);
    const existing = await store.findScanByHash(userId, sha);
    if (existing && existing.mode === "collector") {
      res.json({ board: (await collectorView(existing)).board, duplicate: true });
      return;
    }

    // The caps and the new board in one locked step (migration 112).
    const scan = await reserveBoard(userId, { sha256: sha, width: normalised.width, height: normalised.height });
    const imagePath = `${scan.id}/board.jpg`;
    try {
      await store.uploadObject(store.BOARD_BUCKET, imagePath, normalised.image);
    } catch (err) {
      await store.updateScan(scan.id, { status: "failed", error: "Could not store the photo." });
      throw err;
    }
    await store.updateScan(scan.id, { image_path: imagePath });
    enqueue(scan.id);
    res.status(202).json({ board: (await collectorView({ ...scan, image_path: imagePath })).board, duplicate: false });
  } catch (err) {
    fail(res, err);
  }
});

router.get("/scan/board/:id", collectorGate, requireUser, limitReads, async (req: UserRequest, res: Response) => {
  try {
    const scan = await ownBoard(req.userId!, String(req.params.id));
    res.json(await collectorView(scan));
  } catch (err) {
    fail(res, err);
  }
});

router.post("/scan/board/:id/pins/:itemId/send", collectorGate, requireUser, limitSends, requireFeature, async (req: UserRequest, res: Response) => {
  try {
    const scan = await ownBoard(req.userId!, String(req.params.id));
    const result = await sendCrop(req.userId!, scan, String(req.params.itemId), (req.body ?? {}) as Record<string, unknown>);
    res.json({ sent: true, ...result });
  } catch (err) {
    fail(res, err);
  }
});

export default router;
