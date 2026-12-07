/**
 * Collector board scanning (#923): scan a whole board of pins.
 *
 * POST /scan/board                              Upload a board photo; matching runs in the background.
 * GET  /scan/board/:id                          The collector's own board and its pins.
 * POST /scan/board/:id/pins/:itemId/send        "Send this photo": { pinId, consentGranted: true }
 *                                               → a pending contributed photo (review queue).
 *
 * Any signed-in collector (same Bearer-token check as scan.ts). Off unless
 * BOARD_SCAN_COLLECTOR_ENABLED=true: every route 404s otherwise, so the AI
 * spend can't start on a server by accident.
 *
 * Limits (services/boardScan/collectorLimits.ts, from the #921 decision):
 * 60 pins and $0.15 of AI per board, a per-collector and a global daily
 * board cap that fail closed. No Pixian and no publishing, ever
 * (services/boardScan/collector.ts). Boards are deleted after 30 days.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isAiConfigured } from "@workspace/integrations-openai-ai-server";
import { enqueue } from "../services/boardScan/pipeline";
import { isBlankPhoto, normaliseBoardPhoto, sha256 } from "../services/boardScan/quality";
import * as store from "../services/boardScan/store";
import { collectorEnabled } from "../services/boardScan/collectorLimits";
import { assertWithinCaps, CollectorError, collectorView, ownBoard, sendCrop } from "../services/boardScan/collector";
import { isHeicPhoto } from "./board-scans";

const router: IRouter = Router();

interface UserRequest extends Request {
  userId?: string;
}

let anonClient: SupabaseClient | null = null;
function getAnonClient(): SupabaseClient {
  if (!anonClient) anonClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);
  return anonClient;
}

async function requireCollector(req: UserRequest, res: Response, next: NextFunction) {
  if (!collectorEnabled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const auth = req.headers.authorization ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  if (!token) {
    res.status(401).json({ error: "Sign in to scan a board" });
    return;
  }
  try {
    const { data: { user }, error } = await getAnonClient().auth.getUser(token);
    if (error || !user) {
      res.status(401).json({ error: "Invalid or expired session" });
      return;
    }
    req.userId = user.id;
    next();
  } catch {
    res.status(401).json({ error: "Authentication failed" });
  }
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

router.post("/scan/board", requireCollector, async (req: UserRequest, res: Response) => {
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

    let normalised;
    const raw = Buffer.from(imageBase64, "base64");
    try {
      normalised = await normaliseBoardPhoto(raw);
    } catch {
      res.status(400).json({
        error: isHeicPhoto(raw) ? "This photo format can't be read yet. Please send it as a JPEG." : "That file couldn't be read as a photo.",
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

    await assertWithinCaps(userId);

    const scan = await store.insertScan({
      created_by: userId,
      mode: "collector",
      status: "queued",
      image_path: "pending",
      image_sha256: sha,
      image_width: normalised.width,
      image_height: normalised.height,
      permission_basis: "own_photo",
      permission_processing: true,
      permission_public_display: false,
      not_third_party_catalogue: true,
    });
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

router.get("/scan/board/:id", requireCollector, async (req: UserRequest, res: Response) => {
  try {
    const scan = await ownBoard(req.userId!, String(req.params.id));
    res.json(await collectorView(scan));
  } catch (err) {
    fail(res, err);
  }
});

router.post("/scan/board/:id/pins/:itemId/send", requireCollector, async (req: UserRequest, res: Response) => {
  try {
    const scan = await ownBoard(req.userId!, String(req.params.id));
    const result = await sendCrop(req.userId!, scan, String(req.params.itemId), (req.body ?? {}) as Record<string, unknown>);
    res.json({ sent: true, ...result });
  } catch (err) {
    fail(res, err);
  }
});

export default router;
