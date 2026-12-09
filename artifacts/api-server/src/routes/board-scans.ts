/**
 * Bulk board scanning — admin catalogue image capture (Step A).
 *
 * POST   /admin/board-scans                         Upload a board photo + permission record; processing starts in the background.
 * GET    /admin/board-scans                         Recent boards.
 * GET    /admin/board-scans/:id                     Board + pins (signed image URLs), metrics.
 * POST   /admin/board-scans/:id/resume              Finish an interrupted/partial board.
 * POST   /admin/board-scans/:id/items               Add a pin detection missed: { box, pinId? }.
 * PATCH  /admin/board-scans/:id/items/:itemId       { action: confirm | set_pin | exclude | reset | reject_image }.
 * POST   /admin/board-scans/:id/items/:itemId/box      Adjust one pin's box: { box } → new crop, re-matched in the background.
 * POST   /admin/board-scans/:id/boxes                  Adjust several: { boxes: [{ itemId, box }] }, one save.
 * POST   /admin/board-scans/:id/items/:itemId/clean    Pixian clean-up on request ({ force } lifts the judgement calls).
 * POST   /admin/board-scans/:id/items/:itemId/rotate   Turn the cleaned photo: { degrees } clockwise, or { degrees: "auto" } to straighten.
 * POST   /admin/board-scans/:id/items/:itemId/approve  Publish the cleaned photo to its pin ({ pinId?, replaceExisting? }).
 * POST   /admin/board-scans/:id/items/:itemId/unpublish Take a published photo off its pin; the pin goes back to review.
 * POST   /admin/board-scans/:id/approve-ready       Publish every cleaned, confident photo of a pin with no photo.
 * POST   /admin/board-scans/:id/rescan              Scan the same photo again from the start ({ setHint? }); refused once anything is published.
 * DELETE /admin/board-scans/:id                     Delete the board, its pins and their images; refused once anything is published.
 * GET    /admin/board-scans-pin-search?q=           Catalogue search for corrections (with the admin-only Pin & Pop picture for the App Creator).
 *
 * Same Bearer JWT → profiles.is_admin check as routes/pin-images.ts. Staging
 * first: needs migration 083. Pipeline: services/boardScan/pipeline.ts.
 *
 * Off unless BOARD_SCAN_ENABLED=true (every route 404s otherwise), so the
 * feature — and its AI and Pixian spend — can't go live on a server by
 * accident. Same convention as BULK_IMAGE_MATCHER_ENABLED.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { isAiConfigured } from "@workspace/integrations-openai-ai-server";
import {
  addManualItem,
  approveItem,
  approveReady,
  unpublishItem,
  catalogueRepository,
  cleanSetName,
  deleteBoard,
  rescanBoard,
  learnSet,
  MAX_BOX_EDITS,
  redrawItems,
  rotateCleaned,
  cleanItem,
  enqueue,
  isRunning,
  matchDeps,
  reconcileStale,
  ReviewError,
} from "../services/boardScan/pipeline";
import { boardMaxPins } from "../services/boardScan/detect";
import { isBlankPhoto, normaliseBoardPhoto, ORIGINAL_MAX_SIDE, sha256, type Box } from "../services/boardScan/quality";
import { indexerState, ratePerMinute, runIndexer, stopIndexer } from "../services/pictureIndex/indexer";
import { accuracyRunning, answeredItems, startAccuracyCheck } from "../services/boardScan/accuracy";
import { indexStatus } from "../services/pictureIndex/store";
import { pictureIndexConfigured, vertexLocation } from "../services/pictureIndex/vertex";
import { lookalikePins } from "../services/pictureIndex/search";
import { boardMetrics, itemPriority } from "../services/boardScan/rules";
import * as store from "../services/boardScan/store";
import type { BoardScan, BoardScanItem, ExcludeReason } from "../services/boardScan/store";
import { pixianConfigured } from "../services/pixian";
import { describeAdminRefusal, describeTokenRejection } from "../services/auth/tokenDiagnostics";
import { idQueryFor, pinhuntIdsFor } from "../services/pinAndPopIdSearch";

/** An HEIC/HEIF photo (iPhone's default), which the server's image library can't decode. */
export function isHeicPhoto(buf: Buffer): boolean {
  if (buf.length < 12 || buf.toString("latin1", 4, 8) !== "ftyp") return false;
  return ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1", "heif"].includes(buf.toString("latin1", 8, 12));
}

const router: IRouter = Router();

// ── Feature flag + admin auth (same convention as pin-images.ts) ─────────────

export function boardScanEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BOARD_SCAN_ENABLED === "true";
}

interface AdminRequest extends Request {
  adminId?: string;
  /** App Creator: also sees the admin-only Pin & Pop reference images. */
  isAppCreator?: boolean;
}

let anonClient: SupabaseClient | null = null;
function getAnonClient(): SupabaseClient {
  if (!anonClient) anonClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);
  return anonClient;
}

async function requireAdmin(req: AdminRequest, res: Response, next: NextFunction) {
  if (!boardScanEnabled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) {
    res.status(401).json({ error: "Missing Authorization header" });
    return;
  }
  try {
    const { data: { user }, error } = await getAnonClient().auth.getUser(auth.slice(7));
    if (error || !user) {
      console.warn("[board-scan] sign-in rejected:", JSON.stringify(describeTokenRejection(auth.slice(7), error)));
      res.status(401).json({ error: "Invalid token" });
      return;
    }
    const { data: profile, error: profileError } = await store.boardDb().from("profiles").select("is_admin, is_app_creator").eq("id", user.id).single();
    const p = profile as { is_admin?: boolean; is_app_creator?: boolean } | null;
    if (!p?.is_admin) {
      console.warn("[board-scan] admin access refused:", JSON.stringify(describeAdminRefusal(p, profileError)));
      res.status(403).json({ error: "Admin access required" });
      return;
    }
    req.adminId = user.id;
    req.isAppCreator = p.is_app_creator === true;
    next();
  } catch (err) {
    console.warn("[board-scan] auth check failed:", err instanceof Error ? err.message : err);
    res.status(500).json({ error: "Auth check failed" });
  }
}

function fail(res: Response, err: unknown) {
  if (err instanceof ReviewError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  const status = (err as { status?: number })?.status;
  const msg = err instanceof Error ? err.message : String(err);
  res.status(status && status >= 400 && status < 600 ? status : 500).json({ error: msg });
}

const MAX_IMAGE_BASE64_CHARS = 18_000_000; // ~13MB photo; app.ts accepts 20mb bodies
const dailyLimit = () => Math.max(1, Number(process.env.BOARD_SCAN_DAILY_LIMIT) || 40);

function cleanText(v: unknown, max = 300): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

function parseBox(v: unknown): Box | null {
  const b = v as Partial<Box> | null;
  if (!b) return null;
  const nums = [b.x, b.y, b.w, b.h].map(Number);
  if (!nums.every(Number.isFinite)) return null;
  const [x, y, w, h] = nums;
  if (x < 0 || y < 0 || w <= 0.005 || h <= 0.005 || x + w > 1.0001 || y + h > 1.0001) return null;
  return { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
}

async function loadScan(req: AdminRequest, res: Response): Promise<BoardScan | null> {
  const scan = await store.getScan(String(req.params.id));
  if (!scan) {
    res.status(404).json({ error: "Board not found" });
    return null;
  }
  return reconcileStale(scan);
}

async function loadItem(req: AdminRequest, res: Response, scan: BoardScan): Promise<BoardScanItem | null> {
  const item = await store.getItem(scan.id, String(req.params.itemId));
  if (!item) {
    res.status(404).json({ error: "Pin not found on this board" });
    return null;
  }
  return item;
}

/** Board + items as the review screen needs them. */
async function scanView(scan: BoardScan, opts: { references?: boolean } = {}) {
  const items = await store.listItems(scan.id);
  // Admin-only Pin & Pop reference images: the target pin and the alternatives.
  const refIds = opts.references
    ? items.flatMap((i) => [store.targetPinId(i), ...(i.candidates ?? []).map((c) => c.pinId)]).filter((x): x is string => !!x)
    : [];
  const [boardUrls, cropUrls, cleanedUrls, pins] = await Promise.all([
    store.signedUrls(store.BOARD_BUCKET, [scan.image_path]),
    store.signedUrls(store.BOARD_BUCKET, items.map((i) => i.crop_path ?? "")),
    store.signedUrls(store.CLEANED_BUCKET, items.map((i) => i.cleaned_path ?? "")),
    store.pinImageState(items.map(store.targetPinId).filter((x): x is string => !!x)),
  ]);
  const refs = refIds.length
    ? await store.pinAndPopReferences(refIds).catch((err) => {
        // The review still works without them; say why they're missing.
        console.warn("[board-scan] Pin & Pop references unavailable:", err instanceof Error ? err.message : err);
        return {} as Awaited<ReturnType<typeof store.pinAndPopReferences>>;
      })
    : {};
  return {
    scan: { ...scan, imageUrl: boardUrls[scan.image_path] ?? null, processing: isRunning(scan.id), accuracyRunning: accuracyRunning(scan.id) },
    items: items.map((i) => {
      const target = store.targetPinId(i);
      return {
        ...i,
        cropUrl: i.crop_path ? cropUrls[i.crop_path] ?? null : null,
        cleanedUrl: i.cleaned_path ? cleanedUrls[i.cleaned_path] ?? null : null,
        targetPinId: target,
        targetPin: target ? pins[target] ?? null : null,
      };
    }),
    metrics: boardMetrics(scan, items),
    pinAndPop: Object.fromEntries(Object.entries(refs).map(([id, r]) => [id, { imageUrl: r.imageUrl ?? null, externalId: r.externalId ?? null }])),
    config: { maxPins: boardMaxPins(), pixianConfigured: pixianConfigured(), aiConfigured: isAiConfigured() },
  };
}

// ── Upload ───────────────────────────────────────────────────────────────────

router.post("/admin/board-scans", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const imageBase64 = typeof body.imageBase64 === "string" ? body.imageBase64 : "";
    if (!imageBase64) { res.status(400).json({ error: "imageBase64 is required" }); return; }
    if (imageBase64.length > MAX_IMAGE_BASE64_CHARS) { res.status(413).json({ error: "Photo is too large." }); return; }
    if (!isAiConfigured()) { res.status(503).json({ error: "Pin recognition isn't configured on this server." }); return; }

    // Permission record — required before anything is cropped or processed.
    const p = (body.permission ?? {}) as Record<string, unknown>;
    const basis = p.basis === "own_photo" || p.basis === "contributor_permission" ? p.basis : null;
    if (!basis) { res.status(400).json({ error: "Say whose photo this is (permission.basis)." }); return; }
    if (p.processing !== true) {
      res.status(400).json({ error: "Permission to crop and process this photo is required." });
      return;
    }
    if (p.notThirdPartyCatalogue !== true) {
      res.status(400).json({ error: "Confirm the photo isn't taken from Pin & Pop or another catalogue or website." });
      return;
    }
    const contributorName = cleanText(p.contributorName, 120);
    const evidence = cleanText(p.evidence, 500);
    if (basis === "contributor_permission" && (!contributorName || !evidence)) {
      res.status(400).json({ error: "For a collector's photo, record who gave permission and where the evidence is kept." });
      return;
    }

    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    if ((await store.countScansSince(req.adminId!, since)) >= dailyLimit()) {
      res.status(429).json({ error: `Daily limit of ${dailyLimit()} boards reached.` });
      return;
    }

    let normalised;
    const raw = Buffer.from(imageBase64, "base64");
    try {
      normalised = await normaliseBoardPhoto(raw);
    } catch {
      res.status(400).json({
        error: isHeicPhoto(raw)
          ? "This is an iPhone HEIC photo, which the server can't open yet. Export it as a JPEG (on a Mac: File › Export › JPEG; on an iPhone: Settings › Camera › Formats › Most Compatible) and upload that."
          : "That file couldn't be read as a photo.",
      });
      return;
    }
    if (await isBlankPhoto(normalised.image)) {
      res.status(400).json({ error: "That photo is blank (all one colour). If you cropped or exported it, export it again as a JPEG and upload that." });
      return;
    }
    // Same photo again: return the existing board rather than paying twice.
    const sha = sha256(normalised.image);
    const existing = await store.findScanByHash(req.adminId!, sha);
    // Optional: the set most of the board's pins come from, searched first.
    const setHint = cleanSetName(body.setHint);
    if (existing) {
      // A set typed this time is kept for the board, ready for "Scan again".
      if (setHint && !(existing.stats?.setHints ?? []).some((h) => h.toLowerCase() === setHint.toLowerCase())) {
        await store.updateScan(existing.id, { stats: { ...(existing.stats ?? {}), setHints: [setHint] } });
      }
      res.json({ scan: existing, duplicate: true });
      return;
    }
    const scan = await store.insertScan({
      created_by: req.adminId!,
      mode: "catalogue_capture",
      status: "queued",
      title: cleanText(body.title, 120),
      image_path: "pending",
      image_sha256: sha,
      image_width: normalised.width,
      image_height: normalised.height,
      permission_basis: basis,
      contributor_name: contributorName,
      contributor_handle: cleanText(p.contributorHandle, 120),
      permission_evidence: evidence,
      permission_processing: true,
      permission_public_display: p.publicDisplay === true,
      not_third_party_catalogue: true,
      ...(setHint ? { stats: { setHints: [setHint] } } : {}),
    });
    const imagePath = `${scan.id}/board.jpg`;
    // A photo bigger than the working size is also kept at up to 6000 px, and
    // pins are cut from that: small pins on a big board keep their detail.
    const original = Math.max(normalised.width, normalised.height) >= 4096
      ? await normaliseBoardPhoto(raw, ORIGINAL_MAX_SIDE).catch(() => null)
      : null;
    const keepOriginal = !!original && Math.max(original.width, original.height) > Math.max(normalised.width, normalised.height);
    try {
      await store.uploadObject(store.BOARD_BUCKET, imagePath, normalised.image);
      if (keepOriginal) await store.uploadObject(store.BOARD_BUCKET, `${scan.id}/original.jpg`, original!.image);
    } catch (err) {
      await store.updateScan(scan.id, { status: "failed", error: "Could not store the photo." });
      throw err;
    }
    await store.updateScan(scan.id, {
      image_path: imagePath,
      ...(keepOriginal ? { stats: { original: { path: `${scan.id}/original.jpg`, width: original!.width, height: original!.height } } } : {}),
    });
    enqueue(scan.id);
    res.status(202).json({ scan: { ...scan, image_path: imagePath }, duplicate: false });
  } catch (err) {
    fail(res, err);
  }
});

router.get("/admin/board-scans", requireAdmin, async (_req: AdminRequest, res: Response) => {
  try {
    const scans = await Promise.all((await store.listScans()).map(reconcileStale));
    res.json({ scans: scans.map((s) => ({ ...s, processing: isRunning(s.id) })) });
  } catch (err) {
    fail(res, err);
  }
});

/** Pins as the pick screens show them, with the App Creator's admin-only Pin & Pop pictures. */
async function pickRows(pins: Array<{ id: string; title: string; collection: string; imageUrl?: string | null }>, isAppCreator: boolean) {
  // Pin & Pop pins have no public photo yet; the App Creator gets their
  // admin-only reference picture to tell similar pins apart (same rule as
  // the review screen, approved on #648).
  const refs = isAppCreator
    ? await store.pinAndPopReferences(pins.map((p) => p.id)).catch((err) => {
        console.warn("[board-scan] Pin & Pop references unavailable for search:", err instanceof Error ? err.message : err);
        return {} as Awaited<ReturnType<typeof store.pinAndPopReferences>>;
      })
    : {};
  return pins.map((p) => ({
    pinId: p.id, title: p.title, collection: p.collection, imageUrl: p.imageUrl ?? null,
    referenceUrl: refs[p.id]?.imageUrl ?? null,
  }));
}

/** Pins per page in "Which pin is it?". */
export const PICK_PAGE = 30;

/**
 * Search the catalogue for "Which pin is it?". With `set`, browse that set
 * (optionally narrowed by `q`), so a pin titled only by character can be
 * picked from its set's pictures. Paged with `offset`.
 */
router.get("/admin/board-scans-pin-search", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const q = cleanText(req.query.q, 100) ?? "";
    const set = cleanText(req.query.set, 120);
    const offset = Math.max(0, Math.min(Number(req.query.offset) || 0, 5_000));
    // An id rather than words (services/pinAndPopIdSearch.ts): a pasted Pin & Pop
    // page, "P&P 12345", just "12345", or a PHUK id. Inside a set only a pasted
    // page or named Pin & Pop id is an id; numbers there are words.
    const byId = idQueryFor(q, set);
    if (byId) {
      const repo = catalogueRepository();
      const ids = await pinhuntIdsFor(byId, store.boardDb());
      const idPins = ids.length ? await repo.getPinsByIds(ids) : [];
      if (!byId.alsoWords || q.length < 2) {
        res.json({ pins: await pickRows(idPins, req.isAppCreator === true), total: idPins.length, more: false });
        return;
      }
      // Just a number can also be in titles (FiGPiN "Stitch (#1783)"). The id
      // matches come first in one list with the title matches, and `offset`
      // counts along that list (the app asks for the next page at the number
      // of pins it already has), so a page is never longer than PICK_PAGE.
      const lead = idPins.slice(offset, offset + PICK_PAGE);
      const wordOffset = Math.max(0, offset - idPins.length);
      const page = await repo.searchPinsPage(q, { status: "active", limit: PICK_PAGE - lead.length, offset: wordOffset });
      const idSet = new Set(idPins.map((p) => p.id));
      // An id match that is also a title match shows once, in the lead.
      const pins = [...lead, ...page.pins.filter((p) => !idSet.has(p.id))];
      res.json({
        pins: await pickRows(pins, req.isAppCreator === true),
        total: idPins.length + page.total,
        more: wordOffset + page.pins.length < page.total,
      });
      return;
    }
    if (!set && q.length < 2) { res.json({ pins: [], total: 0, more: false }); return; }
    // Only a PHUK id idQuery doesn't read (not 8 digits) gets here.
    const exact = !set && /^PHUK-\d+$/i.test(q) ? await catalogueRepository().getPinByPinhuntId(q.toUpperCase()) : null;
    const page = exact
      ? { pins: [exact], total: 1 }
      : await catalogueRepository().searchPinsPage(q, { status: "active", limit: PICK_PAGE, offset, ...(set ? { collection: set } : {}) });
    res.json({
      pins: await pickRows(page.pins, req.isAppCreator === true),
      total: page.total,
      more: offset + page.pins.length < page.total,
    });
  } catch (err) {
    fail(res, err);
  }
});

/**
 * Starting points for "Which pin is it?" on one pin: the board's sets (and
 * the sets of its suggestions), and — when the picture index is on — the
 * catalogue pins that look most like its crop.
 */
router.get("/admin/board-scans/:id/items/:itemId/picks", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await store.getScan(String(req.params.id));
    if (!scan) { res.status(404).json({ error: "Board not found" }); return; }
    const item = await store.getItem(scan.id, String(req.params.itemId));
    if (!item) { res.status(404).json({ error: "Pin not found" }); return; }
    const sets: string[] = [];
    for (const s of [...(scan.stats?.setHints ?? []), ...(item.candidates ?? []).map((c) => c.collection)]) {
      const name = (s ?? "").trim();
      if (name && !sets.some((x) => x.toLowerCase() === name.toLowerCase())) sets.push(name);
    }
    let lookalikes: Awaited<ReturnType<typeof pickRows>> = [];
    if (pictureIndexConfigured() && item.crop_path) {
      try {
        const crop = await store.downloadObject(store.BOARD_BUCKET, item.crop_path);
        const ids = await lookalikePins(crop, LOOKALIKE_PICKS);
        const pins = await catalogueRepository().getPinsByIds(ids);
        const rank = new Map(ids.map((pinId, i) => [pinId, i]));
        lookalikes = await pickRows(
          pins.filter((p) => rank.has(p.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!),
          req.isAppCreator === true,
        );
      } catch (err) {
        console.warn("[board-scan] look-alikes unavailable:", err instanceof Error ? err.message : err);
      }
    }
    res.json({ sets: sets.slice(0, 6), lookalikes });
  } catch (err) {
    fail(res, err);
  }
});

/** Look-alikes offered in "Which pin is it?". */
const LOOKALIKE_PICKS = 24;

/**
 * Accuracy check: re-run matching on the pins the reviewer confirmed or
 * corrected, without changing them, and save how often the right pin came
 * first / in the top 5 (services/boardScan/accuracy.ts). Runs in the
 * background; the board view shows it running and, after, the result.
 */
router.post("/admin/board-scans/:id/accuracy", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await store.getScan(String(req.params.id));
    if (!scan) { res.status(404).json({ error: "Board not found" }); return; }
    if (isRunning(scan.id)) { res.status(409).json({ error: "This board is still being processed. Try again when it has finished." }); return; }
    if (!isAiConfigured()) { res.status(400).json({ error: "Pin recognition (OpenAI) isn't configured on this server." }); return; }
    const answered = answeredItems(await store.listItems(scan.id)).length;
    if (answered === 0) { res.status(400).json({ error: "Confirm or correct some pins on this board first: the check compares matching with your answers." }); return; }
    if (!startAccuracyCheck(scan, { matchDeps })) { res.status(409).json({ error: "An accuracy check is already running for this board." }); return; }
    res.status(202).json({ running: true, pins: answered });
  } catch (err) {
    fail(res, err);
  }
});

// ── Picture index (migration 085) ────────────────────────────────────────────
// Building it describes every Pin & Pop reference picture once, in the
// background on this server; matching then also finds pins by picture.

router.get("/admin/board-scans-picture-index", requireAdmin, async (_req: AdminRequest, res: Response) => {
  const configured = pictureIndexConfigured();
  let status: Awaited<ReturnType<typeof indexStatus>> | null = null;
  let statusError: string | null = null;
  if (configured) {
    try {
      status = await indexStatus();
    } catch (err) {
      // Details stay in the server log; the screen gets a short reason.
      console.warn("[picture-index] status failed:", err instanceof Error ? err.message : err);
      statusError = "Could not read the picture index. Has migration 085 been applied?";
    }
  }
  res.json({
    configured,
    // Builds by itself after each start and every 24 hours (PICTURE_INDEX_AUTO_RESUME=true).
    autoResume: process.env.PICTURE_INDEX_AUTO_RESUME === "true",
    location: vertexLocation(),
    ratePerMinute: ratePerMinute(),
    status,
    statusError,
    run: indexerState(),
  });
});

router.post("/admin/board-scans-picture-index/run", requireAdmin, async (req: AdminRequest, res: Response) => {
  if (!pictureIndexConfigured()) {
    res.status(400).json({ error: "The picture index isn't switched on (PICTURE_INDEX_ENABLED and Google credentials)." });
    return;
  }
  if (indexerState().running) {
    res.status(409).json({ error: "The picture index is already being built." });
    return;
  }
  const retryFailed = (req.body as { retryFailed?: unknown } | undefined)?.retryFailed === true;
  void runIndexer({ retryFailed });
  res.status(202).json({ run: indexerState() });
});

router.post("/admin/board-scans-picture-index/stop", requireAdmin, async (_req: AdminRequest, res: Response) => {
  stopIndexer();
  res.json({ run: indexerState() });
});

router.get("/admin/board-scans/:id", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    res.json(await scanView(scan, { references: req.isAppCreator }));
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/resume", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    if (isRunning(scan.id)) { res.status(202).json({ queued: true }); return; }
    // Failed pins get a fresh set of attempts when a person asks.
    for (const i of await store.listItems(scan.id)) {
      if (i.match_status === "failed") await store.updateItem(i.id, { attempts: 0 });
    }
    await store.updateScan(scan.id, { status: "queued", error: null });
    enqueue(scan.id);
    res.status(202).json({ queued: true });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/items", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    const box = parseBox((req.body ?? {}).box);
    if (!box) { res.status(400).json({ error: "box {x, y, w, h} (fractions of the photo) is required" }); return; }
    const pinId = cleanText((req.body ?? {}).pinId, 64) ?? undefined;
    const item = await addManualItem(scan, box, pinId);
    res.json({ item });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/items/:itemId/box", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    const item = await loadItem(req, res, scan);
    if (!item) return;
    const box = parseBox((req.body ?? {}).box);
    if (!box) { res.status(400).json({ error: "box {x, y, w, h} (fractions of the photo) is required" }); return; }
    const [updated] = await redrawItems(scan, [{ item, box }]);
    res.json({ item: updated, rematching: 1 });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/boxes", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    const raw = (req.body ?? {}).boxes;
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_BOX_EDITS) {
      res.status(400).json({ error: `boxes: 1–${MAX_BOX_EDITS} of { itemId, box }` });
      return;
    }
    const items = new Map((await store.listItems(scan.id)).map((i) => [i.id, i]));
    const edits: Array<{ item: BoardScanItem; box: NonNullable<ReturnType<typeof parseBox>> }> = [];
    for (const e of raw as Array<{ itemId?: unknown; box?: unknown }>) {
      const item = typeof e?.itemId === "string" ? items.get(e.itemId) : undefined;
      const box = parseBox(e?.box);
      if (!item || !box) { res.status(400).json({ error: "Each entry needs an itemId on this board and a box {x, y, w, h}." }); return; }
      edits.push({ item, box });
    }
    const updated = await redrawItems(scan, edits);
    res.json({ items: updated, rematching: updated.length });
  } catch (err) {
    fail(res, err);
  }
});

const EXCLUDE_REASONS: readonly ExcludeReason[] = ["not_a_pin", "duplicate", "not_wanted"];

router.patch("/admin/board-scans/:id/items/:itemId", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    const item = await loadItem(req, res, scan);
    if (!item) return;
    const body = (req.body ?? {}) as { action?: string; pinId?: string; reason?: string };
    let patch: Partial<BoardScanItem>;
    switch (body.action) {
      case "confirm":
        if (!item.suggested_pin_id) { res.status(400).json({ error: "There's no suggestion to confirm." }); return; }
        patch = { decision: "confirmed", decided_pin_id: item.suggested_pin_id, exclude_reason: null };
        break;
      case "set_pin": {
        const pinId = cleanText(body.pinId, 64);
        const pin = pinId ? await catalogueRepository().getPinByPinhuntId(pinId) : null;
        if (!pin) { res.status(404).json({ error: "That catalogue pin wasn't found." }); return; }
        patch = {
          decision: pin.id === item.suggested_pin_id ? "confirmed" : "corrected",
          decided_pin_id: pin.id,
          exclude_reason: null,
          pin_has_image: !!pin.imageUrl,
        };
        break;
      }
      case "exclude": {
        const reason = EXCLUDE_REASONS.includes(body.reason as ExcludeReason) ? (body.reason as ExcludeReason) : "not_wanted";
        patch = { decision: "excluded", exclude_reason: reason };
        break;
      }
      case "reset":
        patch = {
          decision: "undecided", decided_pin_id: null, exclude_reason: null,
          ...(item.image_review === "rejected" ? { image_review: "none" as const } : {}),
        };
        break;
      case "reject_image":
        if (item.image_review === "approved") { res.status(400).json({ error: "Already published." }); return; }
        // Not a dead end: the cleaned photo is dropped and "Clean photo" is
        // offered again (e.g. after correcting the crop). Automatic clean-up
        // leaves a rejected photo alone.
        patch = {
          image_review: "rejected", cleanup_status: "skipped", cleaned_path: null,
          cleanup_note: "Photo rejected. Use Clean photo to try again, or leave this pin out.",
        };
        break;
      default:
        res.status(400).json({ error: "Unknown action" });
        return;
    }
    if (item.image_review === "approved" && body.action !== "reject_image") {
      res.status(400).json({ error: "This photo is already published; change the catalogue pin instead." });
      return;
    }
    let updated = await store.updateItem(item.id, { ...patch, priority: itemPriority({ ...item, ...patch }) });

    // A confirmed or corrected match may now qualify for clean-up (the
    // usual rules still apply — no forced Pixian calls here).
    if ((body.action === "confirm" || body.action === "set_pin") && updated.cleanup_status !== "done") {
      const siblings = await store.listItems(scan.id);
      const target = store.targetPinId(updated);
      const pins = target ? await store.pinImageState([target]) : {};
      const stats = { ...(scan.stats ?? {}) };
      updated = await cleanItem(scan, updated, siblings, pins, { stats });
      if (stats.pixianCalls !== scan.stats?.pixianCalls) await store.updateScan(scan.id, { stats });
    }
    // Learn the confirmed pin's set: the board's other undecided pins are
    // re-matched with it searched first.
    let rematching = 0;
    let learned: string | null = null;
    if (body.action === "confirm" || body.action === "set_pin") {
      const target = store.targetPinId(updated);
      const pin = target ? await catalogueRepository().getPinByPinhuntId(target).catch(() => null) : null;
      const fresh = (await store.getScan(scan.id)) ?? scan;
      rematching = await learnSet(fresh, pin?.collection, item.id).catch((err) => {
        console.warn("[board-scan] couldn't re-match with the confirmed pin's set:", err instanceof Error ? err.message : err);
        return 0;
      });
      if (rematching > 0) learned = cleanSetName(pin?.collection);
    }
    res.json({ item: updated, rematching, set: learned });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/items/:itemId/clean", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    const item = await loadItem(req, res, scan);
    if (!item) return;
    if (!pixianConfigured()) { res.status(503).json({ error: "Photo clean-up (Pixian) isn't configured on this server." }); return; }
    const siblings = await store.listItems(scan.id);
    const target = store.targetPinId(item);
    const pins = target ? await store.pinImageState([target]) : {};
    // A failed or skipped clean-up can be retried.
    const retry = item.cleanup_status === "done" ? item : { ...item, cleanup_status: "none" as const };
    const stats = { ...(scan.stats ?? {}) };
    const updated = await cleanItem(scan, retry, siblings, pins, { force: (req.body ?? {}).force === true, stats });
    await store.updateScan(scan.id, { stats });
    res.json({ item: updated });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/rescan", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    await rescanBoard(scan, cleanText((req.body ?? {}).setHint, 120));
    res.status(202).json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

router.delete("/admin/board-scans/:id", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    await deleteBoard(scan);
    res.json({ ok: true });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/items/:itemId/rotate", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    const item = await loadItem(req, res, scan);
    if (!item) return;
    const raw = (req.body ?? {}).degrees;
    const degrees = raw === "auto" ? "auto" : typeof raw === "number" ? raw : NaN;
    if (degrees !== "auto" && (!Number.isFinite(degrees) || degrees === 0 || Math.abs(degrees) > 45)) {
      res.status(400).json({ error: "degrees must be \"auto\" or a turn between -45 and 45." });
      return;
    }
    res.json({ item: await rotateCleaned(scan, item, degrees) });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/items/:itemId/approve", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    const item = await loadItem(req, res, scan);
    if (!item) return;
    const body = (req.body ?? {}) as { pinId?: string; replaceExisting?: boolean };
    const updated = await approveItem(scan, item, req.adminId!, {
      pinId: cleanText(body.pinId, 64) ?? undefined,
      replaceExisting: body.replaceExisting === true,
    });
    res.json({ item: updated });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/items/:itemId/unpublish", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    const item = await loadItem(req, res, scan);
    if (!item) return;
    res.json(await unpublishItem(item));
  } catch (err) {
    fail(res, err);
  }
});

router.post("/admin/board-scans/:id/approve-ready", requireAdmin, async (req: AdminRequest, res: Response) => {
  try {
    const scan = await loadScan(req, res);
    if (!scan) return;
    res.json(await approveReady(scan, req.adminId!));
  } catch (err) {
    fail(res, err);
  }
});

export default router;
