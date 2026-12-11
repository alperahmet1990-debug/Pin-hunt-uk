import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { createClient } from "@supabase/supabase-js";
import { getOpenAIClient, isAiConfigured } from "@workspace/integrations-openai-ai-server";
import {
  createSupabasePinRepository,
  type CataloguePin,
  type PinRepository,
} from "@workspace/pin-repository";
import {
  getVisionSignals,
  visionSearchTerms,
  type VisionSignals,
} from "../services/google-vision";
import { findBoardCandidates } from "../services/boardScan/candidates";
import { FORMAT_MISMATCH_MAX, FORMAT_RULES, formatMismatches, MATCH_PLAUSIBLE_MIN, MATCH_VERIFIED_MIN, UNVERIFIED_MAX } from "../services/boardScan/match";
import { fetchReferenceImage } from "../services/boardScan/references";
import { lookalikePins } from "../services/pictureIndex/search";
import { photoPeers } from "../services/scanCandidates";
import { pictureIndexConfigured } from "../services/pictureIndex/vertex";
import { createStageTimer } from "../services/scanTiming";
import {
  createScanBudget,
  DESCRIBE_MAX_MS,
  RANK_RESERVE_MS,
  VERIFY_MIN_MS,
} from "../services/scanBudget";
import { scanReasoningEffort, scanReasoningSwitchedOff, withScanReasoning } from "../services/scanReasoning";
import { alwaysCompare, referencePlan, richReferenceCount, shouldCompare, verifyDecision } from "../services/scanVerify";
import { pinAndPopReferenceImages } from "../services/scanReferenceImages";
import { cachedResult, imageHash, isAdminUser, recordUsage, withinDailyCap } from "../services/usage-caps";
import { createScanTrace, diagnosticsRequested, effortsSent, scanLogFields } from "../services/scanDiagnostics";
import { DEFAULT_SCAN_RANK_MAX_CANDIDATES, scanRankImageDetail, scanRankMaxCandidates } from "../services/scanConfig";
import { isScanId, recordScanOutcome } from "../services/scan-outcomes";
import { randomUUID } from "node:crypto";

const router: IRouter = Router();

// ── Repository ────────────────────────────────────────────────────────────────
// Created once per server process. Falls back gracefully when Supabase
// credentials are not yet configured (during initial setup).

function makeRepository(): PinRepository | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createSupabasePinRepository(url, key);
}

const repository: PinRepository | null = makeRepository();

/**
 * The spelling-tolerant title search (migration 105) is granted to the
 * service role only. That client asks for the matching pin ids; the pins
 * themselves are loaded by the scan's own repository, under RLS (#944).
 */
function makeSimilarTitleSource(): PinRepository | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createSupabasePinRepository(url, key);
}

/** `repo`, with searchSimilarTitles = ids from `source`, pins from `repo`, in the ids' order. */
export function withSimilarTitles(repo: PinRepository, source: PinRepository | null): PinRepository {
  const idsFrom = source?.similarTitleIds?.bind(source);
  if (!idsFrom) return repo;
  const searchSimilarTitles = async (term: string, limit?: number): Promise<CataloguePin[]> => {
    const ids = await idsFrom(term, limit);
    if (ids.length === 0) return [];
    const byId = new Map((await repo.getPinsByIds(ids)).map((p) => [p.id, p]));
    return ids.map((id) => byId.get(id)).filter((p): p is CataloguePin => !!p);
  };
  return new Proxy(repo, {
    get(target, prop) {
      if (prop === "searchSimilarTitles") return searchSimilarTitles;
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

const candidateRepository: PinRepository | null = repository && withSimilarTitles(repository, makeSimilarTitleSource());

// ── Catalogue helpers ─────────────────────────────────────────────────────────

function buildCatalogueText(pins: CataloguePin[]): string {
  return pins
    .map(
      (p) => {
        const chars = [...new Set([
          ...(p.mainCharacter ? [p.mainCharacter] : []),
          ...p.characters,
          ...(p.allCharacters ?? "").split(/[;,]/).map(c => c.trim()).filter(Boolean),
        ])];
        return `ID: ${p.id} | "${p.title}" | ${p.brand} | ${p.collection}` +
          ` | Characters: ${chars.join(", ") || "none"}` +
          ` | ${p.edition ?? "Open Edition"}`;
      },
    )
    .join("\n");
}

// ── POST /scan/identify ───────────────────────────────────────────────────────

interface ScanMatch {
  pinId: string;
  confidence: number;
  reasoning: string;
  /** This pin's own reference picture was compared with the photo. */
  verified?: boolean;
}

/** `promise`'s value, or null if it takes longer than `ms` (the timer is always cleared). */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Catalogue candidates searched per scan (the board scanner's cap), by
 * default. SCAN_RANK_MAX_CANDIDATES changes it (services/scanConfig.ts).
 */
export const SCAN_MAX_CANDIDATES = DEFAULT_SCAN_RANK_MAX_CANDIDATES;

/**
 * The list the ranking reads: text/look-alike candidates first, then the
 * pins with photos (#944) in reserved places at the end, never past the cap.
 */
export function rankCandidateList<T>(found: readonly T[], photoExtras: readonly T[], maxCandidates: number): T[] {
  return [...found.slice(0, Math.max(0, maxCandidates - photoExtras.length)), ...photoExtras].slice(0, maxCandidates);
}
/** Pins the picture index adds to the candidates (closest first). */
export const SCAN_LOOKALIKES = 30;
/** Of those, the closest few always get a place in the picture check. */
export const SCAN_LOOKALIKES_COMPARED = 3;
/** Same-character candidates with a catalogue photo that always get a place in the picture check (#944). */
export const SCAN_PHOTO_PEERS_COMPARED = 2;
/** Pins of the top character with a catalogue photo looked up for that (#944). */
export const SCAN_PHOTO_PEERS_SEARCHED = 10;
/** A slow picture search mustn't hold up the scan: it's dropped after this. */
export const LOOKALIKE_TIMEOUT_MS = 5_000;
/** The "this character, with a photo" lookup (#944) gives up after this; it then adds nothing. */
export const PHOTO_PEERS_TIMEOUT_MS = 3_000;

/**
 * Look-alikes in collector scans need SCAN_PICTURE_SEARCH=true as well as the
 * picture index itself: collectors' photos then also go to Google Vertex AI,
 * so switch it on only once the app's consent sheet naming Vertex (consent
 * version 2026-11-28) has reached phones.
 */
export function scanPictureSearchOn(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.SCAN_PICTURE_SEARCH === "true" && pictureIndexConfigured(env);
}

/**
 * The board scanner's confidence rules, applied to a scan's final matches:
 * only a picture comparison can make a match confident (unchecked matches
 * are capped at UNVERIFIED_MAX), a reference that showed a different format
 * caps that pin at FORMAT_MISMATCH_MAX, and the list is re-sorted after the
 * caps. "unmatched" when no checked match reaches MATCH_VERIFIED_MIN (or,
 * unchecked, nothing reaches MATCH_PLAUSIBLE_MIN): the app then shows the
 * matches as "Not sure — is it one of these?" rather than "Is this your pin?".
 */
export function applyConfidenceRules(
  matches: ScanMatch[],
  opts: { verified: boolean; pictured: Set<string>; formatMismatch: Set<string> },
): { matches: ScanMatch[]; status: "suggested" | "unmatched" } {
  const out = matches.map((m) => {
    const checked = opts.verified && opts.pictured.has(m.pinId);
    let confidence = Math.max(0, Math.min(100, Math.round(Number(m.confidence) || 0)));
    if (!checked) confidence = Math.min(confidence, UNVERIFIED_MAX);
    else if (opts.formatMismatch.has(m.pinId)) confidence = Math.min(confidence, FORMAT_MISMATCH_MAX);
    return { pinId: m.pinId, confidence, reasoning: String(m.reasoning ?? ""), verified: checked };
  }).sort((a, b) => b.confidence - a.confidence || Number(b.verified) - Number(a.verified));
  const top = out[0];
  const min = top?.verified ? MATCH_VERIFIED_MIN : MATCH_PLAUSIBLE_MIN;
  return { matches: out, status: top && top.confidence >= min ? "suggested" : "unmatched" };
}

/**
 * Text to search by: what the describe step read on the pin, then Google
 * Vision's OCR lines (the first two are searched as printed text by the
 * board scanner's search), then Vision's other search terms.
 */
export function scanTextTerms(describedText: string, signals: Pick<VisionSignals, "ocrLines"> | null, visionTerms: string[]): string[] {
  const seen = new Set<string>();
  return [describedText, ...(signals?.ocrLines ?? []).slice(0, 2), ...visionTerms]
    .map((t) => (t ?? "").replace(/\s+/g, " ").trim())
    .filter((t) => {
      const k = t.toLowerCase();
      if (t.length < 2 || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

/** User-facing summary of what the scan understood from the photo. */
interface ImageInsights {
  /** Characters the AI thinks are on/represented by the pin. */
  characters: string[];
  /** Descriptive keywords from the AI (object type, series guesses). */
  keywords: string[];
  /** Exact text Google Vision read off the pin (OCR), if any. */
  textOnPin: string | null;
  /** Logos Google Vision recognised (e.g. Disney, Loungefly). */
  logos: string[];
  /** Google Vision web-detection guesses (best-guess labels + entities). */
  webGuesses: string[];
}

function buildImageInsights(
  description: { characters: string[]; keywords: string[] },
  signals: VisionSignals | null,
): ImageInsights {
  const dedupe = (arr: string[]) => {
    const seen = new Set<string>();
    return arr.filter((s) => {
      const k = s.trim().toLowerCase();
      if (!k || seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  return {
    characters: dedupe(description.characters).slice(0, 4),
    keywords: dedupe(description.keywords).slice(0, 8),
    textOnPin: signals?.ocrText
      ? signals.ocrText.replace(/\s+/g, " ").trim().slice(0, 200) || null
      : null,
    logos: dedupe(signals?.logos ?? []).slice(0, 4),
    webGuesses: dedupe([
      ...(signals?.bestGuessLabels ?? []),
      ...(signals?.webEntities ?? []),
    ]).slice(0, 6),
  };
}

/** True when the OpenAI SDK gave up on a call because it timed out. */
export function isUpstreamTimeout(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name ?? "";
  const ctor = (err as object | null)?.constructor?.name ?? "";
  return name === "APIConnectionTimeoutError" || ctor === "APIConnectionTimeoutError";
}

/** Require a valid signed-in Supabase user (Bearer token). */
async function requireUser(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  if (!token) {
    res.status(401).json({ error: "Sign in to identify pins" });
    return;
  }
  try {
    const authStart = performance.now();
    const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);
    const { data: { user }, error } = await client.auth.getUser(token);
    (req as Request & { authMs?: number }).authMs = Math.round(performance.now() - authStart);
    if (error || !user) {
      res.status(401).json({ error: "Invalid or expired session" });
      return;
    }
    (req as Request & { userId?: string }).userId = user.id;
    next();
  } catch {
    res.status(401).json({ error: "Authentication failed" });
  }
}

// Per-user cooldown: the scan runs up to 3 AI calls, so rapid retries are
// expensive. One scan per user every 5 seconds is plenty for real use.
const SCAN_COOLDOWN_MS = 5_000;
const MAX_IMAGE_BASE64_CHARS = 8_000_000; // ~6MB image
const lastScanAt = new Map<string, number>();

/**
 * Several pins in one photo (a board, a lanyard, a pile): the scan matches
 * one pin, so it stops after the describe step and asks for one pin at a
 * time. Counted by the describe call that runs anyway, so spotting it costs
 * no extra AI call, and the ranking and picture-check calls are skipped.
 */
export const SEVERAL_PINS_MIN = 2;

/** The describe step's count of separate pins, or null when it gave none. */
export function describedPinCount(parsed: unknown): number | null {
  const raw = (parsed as { pins?: unknown } | null)?.pins;
  const n = typeof raw === "string" ? (raw.trim() === "" ? null : Number(raw.trim())) : raw;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 1000 ? n : null;
}

/**
 * The photo each user was last told shows several pins. "Identify anyway"
 * on that same photo straight afterwards isn't held back by the cooldown.
 */
const severalPinsWarned = new Map<string, string>();

// Vision-capable OpenAI model used for all 3 scan stages. Configurable so
// the tier can change without a redeploy; gpt-5.6-luna is OpenAI's current
// "efficient, high-volume workloads" tier — a real, current model, not a
// placeholder.
const SCAN_MODEL = process.env.OPENAI_SCAN_MODEL ?? "gpt-5.6-luna";

/**
 * Model for stage 1 only (describe: which character, which series). Naming
 * the character is what the catalogue search hangs on, and the efficient
 * tier misreads some art styles: a chibi Kuzco came back as Moana, Raya or
 * Mulan in every run, where gpt-5.5 named Kuzco every time, in about 2 s and
 * ~60 output tokens. On 12 staging catalogue photos the right pin came first
 * 7 times with gpt-5.5 describing, 5 with gpt-5.6-luna (6 Dec 2026).
 * OPENAI_SCAN_DESCRIBE_MODEL overrides it. Ranking and the check stay on
 * SCAN_MODEL.
 */
export const DEFAULT_SCAN_DESCRIBE_MODEL = "gpt-5.5";
export function scanDescribeModel(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPENAI_SCAN_DESCRIBE_MODEL?.trim() || DEFAULT_SCAN_DESCRIBE_MODEL;
}

router.post("/scan/identify", requireUser, async (req, res) => {
  if (!isAiConfigured()) {
    res.status(503).json({ error: "Scan/Identify is not configured on this server yet." });
    return;
  }

  const { imageBase64, mimeType = "image/jpeg", checkSeveralPins: rawCheckSeveral } = req.body as {
    imageBase64: string;
    mimeType?: string;
    /**
     * Stop and say so when the photo shows several pins. Opt-in, so app
     * builds that can't show that answer (and Add a pin's duplicate check)
     * get a normal scan, as before. "Identify anyway" sends it as false.
     */
    checkSeveralPins?: unknown;
  };
  const checkSeveralPins = rawCheckSeveral === true;

  if (!imageBase64) {
    res.status(400).json({ error: "imageBase64 is required" });
    return;
  }
  if (imageBase64.length > MAX_IMAGE_BASE64_CHARS) {
    res.status(413).json({ error: "Photo is too large — please retake it." });
    return;
  }
  const userId = (req as Request & { userId?: string }).userId ?? "unknown";

  // The same photo again (a retry, or the add-pin flow re-checking a photo
  // the scan screen already identified) gets the earlier answer: no AI
  // calls, no cooldown, doesn't count towards the daily cap.
  const photoHash = imageHash(imageBase64);
  const cached = await cachedResult<{ matches: unknown[]; imageInsights: unknown }>(userId, "scan", photoHash);
  if (cached) {
    res.json({ ...cached, cached: true });
    return;
  }

  // "Identify anyway" right after the several-pins answer for this photo.
  const anywayAfterWarning = !checkSeveralPins && severalPinsWarned.get(userId) === photoHash;
  if (anywayAfterWarning) severalPinsWarned.delete(userId);
  const last = lastScanAt.get(userId);
  if (!anywayAfterWarning && last && Date.now() - last < SCAN_COOLDOWN_MS) {
    // How long is left, so the app offers "Try again" only once it's allowed.
    const retryAfterSeconds = Math.max(1, Math.ceil((SCAN_COOLDOWN_MS - (Date.now() - last)) / 1000));
    res.set("Retry-After", String(retryAfterSeconds));
    res.status(429).json({ error: "One moment — please wait a few seconds between scans.", retryAfterSeconds });
    return;
  }
  lastScanAt.set(userId, Date.now());
  if (lastScanAt.size > 5000) lastScanAt.clear();

  if (!(await withinDailyCap(userId, "scan"))) {
    res.status(429).json({
      error: "You've reached today's limit for photo identification. You can still add the pin without it.",
      capReached: true,
    });
    return;
  }

  if (!repository) {
    res.status(503).json({ error: "Pin catalogue is not available yet." });
    return;
  }

  // Diagnostics (services/scanDiagnostics.ts) go back only to an admin who
  // asked for them. The admin check runs only when asked, alongside the scan.
  // The .catch means it can never become an unhandled rejection when the scan
  // ends early (error, timeout, empty catalogue) without awaiting it.
  const diagnosticsAllowed: Promise<boolean> = diagnosticsRequested(req.headers, req.body)
    ? isAdminUser(userId).catch(() => false)
    : Promise.resolve(false);

  // Per-stage timings (#349), logged once per scan however it ends.
  const timer = createStageTimer();
  const pictureSearch = scanPictureSearchOn();
  // Benchmark switches (services/scanConfig.ts); unset = as before.
  const maxCandidates = scanRankMaxCandidates();
  const rankImageDetail = scanRankImageDetail();
  const trace = createScanTrace({
    describeModel: scanDescribeModel(),
    scanModel: SCAN_MODEL,
    // Configured efforts; what each call actually sent is in its own record.
    reasoningEffort: scanReasoningEffort(),
    describeEffort: scanReasoningEffort(process.env, "describe"),
    rankEffort: scanReasoningEffort(process.env, "rank"),
    verifyEffort: scanReasoningEffort(process.env, "verify"),
    alwaysCompare: alwaysCompare(),
    maxReferences: richReferenceCount(),
    candidateCap: maxCandidates,
    rankImageDetail,
    pictureSearch,
    reasoningEffortSwitchedOff: scanReasoningSwitchedOff(),
  });
  trace.pictureIndexOn(pictureSearch);
  // One time budget for the whole scan, so it answers before the app stops
  // waiting (services/scanBudget.ts). Steps it had to skip are logged.
  const budget = createScanBudget();
  const skipped: string[] = [];
  const stageTimings = () => ({
    auth: (req as Request & { authMs?: number }).authMs ?? null,
    ...timer.summary(),
    ...(skipped.length ? { skipped } : {}),
  });
  const logTimings = (outcome: string) => console.log("[scan] timings:", JSON.stringify({
    outcome,
    ...stageTimings(),
    ...scanLogFields(trace.data),
  }));

  try {
    // isAiConfigured() was already checked above, so this won't throw here.
    const openai = getOpenAIClient();

    // ── Stage 1: describe the pin in the photo ──
    // Google Vision (OCR + web detection) runs in parallel with the AI
    // describe call — it adds no latency and is entirely best-effort.
    const visionPromise: Promise<VisionSignals | null> = getVisionSignals(imageBase64).catch(
      () => null,
    ).then((signals) => {
      trace.vision(signals);
      return signals;
    });
    // The picture index (migration 085): catalogue pins whose reference
    // pictures look like the photo, also alongside the describe call. One
    // Google Vertex AI call (UK/EU region, ≈ $0.0001); best-effort and capped
    // at LOOKALIKE_TIMEOUT_MS, so a slow or failed search only means none.
    const lookalikesPromise: Promise<CataloguePin[]> = pictureSearch
      ? withTimeout(
        lookalikePins(Buffer.from(imageBase64, "base64"), SCAN_LOOKALIKES, (rows) => trace.pictureIndex(rows)).then(async (ids) => {
          if (ids.length === 0) return [];
          const order = new Map(ids.map((id, i) => [id, i]));
          const pins = await repository.getPinsByIds(ids);
          return pins.filter((p) => order.has(p.id)).sort((a, b) => order.get(a.id)! - order.get(b.id)!);
        }),
        LOOKALIKE_TIMEOUT_MS,
      ).then((pins) => {
        if (pins === null) { skipped.push("lookalikes:timeout"); return []; }
        return pins;
      }).catch((err: unknown) => {
        console.warn("[scan] picture search failed, using text search only:", err instanceof Error ? err.message : err);
        return [] as CataloguePin[];
      }).finally(() => trace.pictureIndexSettled())
      : Promise.resolve([]);
    // A slow or failed description isn't fatal: ranking still sees the photo
    // and whatever Vision found. It just mustn't eat ranking's time.
    const describeModel = scanDescribeModel();
    const describeEffort = effortsSent();
    const describeResp = await withScanReasoning((extra) => (describeEffort.note(extra), openai.chat.completions.create({
      ...extra,
      model: describeModel,
      max_completion_tokens: 2048,
      messages: [
        {
          role: "system",
          content: `You identify Disney enamel pins. Look at the photo and return ONLY valid JSON (no markdown):
{ "pins": <number of separate pins the photo is of>, "characters": ["<Disney character names>"], "keywords": ["<search terms: series/collection name guesses, visible text, distinctive objects>"], "text": "<any words or numbers printed on the pin, exactly as written, or empty>" }

"pins": count separate, physically distinct pins that the photo is OF. One pin always counts as 1, however complex it is: dangles, chains, sliders, spinners, hinges, stacked or 3D layers, pin-on-pin pieces, lenticular or light-up parts, a frame or border, several characters or a whole scene, or a backing card it is attached to. Do not count pins that are cut off by the edge of the photo, out of focus, or small in the background when one pin is clearly the subject. Count 2 or more only when several separate pins are clearly the subject side by side, as on a pin board, lanyard, corkboard, a booster set on its card, or a pile. If unsure, use 1. When pins is 2 or more, describe the most prominent pin in the other fields.

IMPORTANT: many Disney pins are objects THEMED after a character (a dessert, dress, ear hat or flower in a character's colours with their signature props) without showing the character's face. Read the props and palette: e.g. a fan + comb + jade green suggests Mulan; a glass slipper + powder blue suggests Cinderella. Include your best character guesses in "characters" even when no face is visible — up to 4, most likely first.
For keywords, include the object type AND close synonyms/series words (e.g. macaron → pastry, pastries, treats, dessert). Up to 8 keywords. Use empty arrays only if you truly cannot tell.`,
        },
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: { url: `data:${mimeType};base64,${imageBase64}`, detail: "high" },
            },
            { type: "text", text: "Describe this pin as JSON." },
          ],
        },
      ],
    }, { timeout: budget.timeoutFor(DESCRIBE_MAX_MS, RANK_RESERVE_MS), maxRetries: 0 })), "describe").catch((err: unknown) => {
      if (!isUpstreamTimeout(err)) throw err;
      skipped.push("describe");
      return null;
    });

    timer.mark("describe");
    trace.call("describe", describeModel, describeEffort.sent, ["high"], describeResp);

    let description = { characters: [] as string[], keywords: [] as string[] };
    let describedText = "";
    let pinCount: number | null = null;
    try {
      const raw = describeResp?.choices[0]?.message?.content ?? "{}";
      const s = raw.indexOf("{");
      const e = raw.lastIndexOf("}");
      const parsed = s !== -1 && e > s ? JSON.parse(raw.slice(s, e + 1)) : {};
      description = {
        characters: Array.isArray(parsed.characters) ? parsed.characters.map(String) : [],
        keywords: Array.isArray(parsed.keywords) ? parsed.keywords.map(String) : [],
      };
      describedText = typeof parsed.text === "string" ? parsed.text.slice(0, 120) : "";
      pinCount = describedPinCount(parsed);
    } catch { /* fall through with empty description */ }
    console.log("[scan] stage-1 description:", JSON.stringify({ ...description, pins: pinCount }));

    // Several pins in the photo: ask for one at a time rather than return a
    // match for whichever pin the model picked. No count (a timed-out or
    // garbled description) carries on as a normal scan. Vision and the
    // look-alike search were started alongside and are simply not used.
    if (checkSeveralPins && pinCount !== null && pinCount >= SEVERAL_PINS_MIN) {
      logTimings("several_pins");
      // The describe call was billed, so it counts towards the daily cap;
      // with no result saved, "identify anyway" on this photo runs in full.
      void recordUsage(userId, "scan", photoHash);
      severalPinsWarned.set(userId, photoHash);
      if (severalPinsWarned.size > 5000) severalPinsWarned.clear();
      res.json({ matches: [], status: "several_pins", severalPins: true, pinCount });
      return;
    }

    const visionSignals = await visionPromise;
    timer.mark("visionWait");
    const visionTerms = visionSignals ? visionSearchTerms(visionSignals) : [];
    if (visionSignals) {
      console.log("[scan] vision signals:", JSON.stringify({
        ocrLines: visionSignals.ocrLines,
        bestGuessLabels: visionSignals.bestGuessLabels,
        webEntities: visionSignals.webEntities,
        logos: visionSignals.logos,
      }));
    }
    if (description.characters.length === 0 && description.keywords.length === 0) {
      console.log("[scan] stage-1 raw content:", JSON.stringify(describeResp?.choices[0]?.message?.content ?? null), "finish:", describeResp?.choices[0]?.finish_reason);
    }

    // ── Stage 2: search the full catalogue for candidates, then rank ──
    // The board scanner's search, built for the 116k catalogue: each
    // character with each specific word first, then printed text (the
    // describe step's and Vision's OCR), then the broad search.
    const lookalikes = await lookalikesPromise;
    timer.mark("lookalikes");
    // Pins of the top character that have a catalogue photo, looked up
    // directly (#944): with hundreds of pins per character they're often
    // past the candidate cap, yet a photo is what the picture check needs.
    const photoCharacter = description.characters[0]?.trim();
    const [found, withPhotos] = await Promise.all([
      findBoardCandidates(
        candidateRepository ?? repository, description, scanTextTerms(describedText, visionSignals, visionTerms), maxCandidates,
        [], lookalikes,
      ),
      photoCharacter && photoCharacter.length >= 2
        ? withTimeout(
            repository.searchPins("", { status: "active", character: photoCharacter, hasImage: true, limit: SCAN_PHOTO_PEERS_SEARCHED }),
            PHOTO_PEERS_TIMEOUT_MS,
          ).then((pins) => {
            if (pins === null) { skipped.push("photo-peers:timeout"); return [] as CataloguePin[]; }
            return pins;
          }).catch(() => {
            skipped.push("photo-peers:failed");
            return [] as CataloguePin[];
          })
        : Promise.resolve([] as CataloguePin[]),
    ]);
    // The pins with photos take reserved places at the end, so the list the
    // ranking reads never grows past the cap (maxCandidates).
    const foundIds = new Set(found.map((p) => p.id));
    const photoExtras = withPhotos.filter((p) => !foundIds.has(p.id)).slice(0, SCAN_PHOTO_PEERS_SEARCHED);
    const catalogue = rankCandidateList(found, photoExtras, maxCandidates);
    timer.mark("candidates");
    const lookalikeIds = new Set(lookalikes.map((p) => p.id));
    trace.candidates(catalogue.map((p) => p.id), catalogue.filter((p) => lookalikeIds.has(p.id)).length, photoExtras.length);
    if (catalogue.length === 0) {
      logTimings("empty-catalogue");
      res.status(503).json({
        error: "Pin catalogue is empty. Connect Supabase and seed the database first.",
      });
      return;
    }
    const catalogueText = buildCatalogueText(catalogue);

    // Vision hints for the ranking prompt: real text read off the pin plus
    // web-detection guesses. Kept short so the prompt stays bounded.
    const visionHintLines: string[] = [];
    if (visionSignals?.ocrText) {
      visionHintLines.push(`Text read off the pin by OCR: "${visionSignals.ocrText.replace(/\s+/g, " ").slice(0, 200)}"`);
    }
    const webGuesses = [
      ...(visionSignals?.bestGuessLabels ?? []),
      ...(visionSignals?.webEntities ?? []),
      ...(visionSignals?.logos ?? []),
    ].slice(0, 8);
    if (webGuesses.length > 0) {
      visionHintLines.push(`Web image search suggests: ${webGuesses.join(", ")}`);
    }
    const visionHintText = visionHintLines.length > 0
      ? `\n\nADDITIONAL SIGNALS from image analysis (use as strong hints, especially any text that matches a pin title or edition):\n${visionHintLines.join("\n")}`
      : "";

    // Ranking is the one step a scan can't do without. With no time left it
    // fails as a timeout (504), the same as before.
    const rankTimeout = budget.timeoutFor(Number.MAX_SAFE_INTEGER);
    if (rankTimeout <= 0) throw Object.assign(new Error("Scan budget used up"), { name: "APIConnectionTimeoutError" });
    const rankEffort = effortsSent();
    const response = await withScanReasoning((extra) => (rankEffort.note(extra), openai.chat.completions.create({
      ...extra,
      model: SCAN_MODEL,
      max_completion_tokens: 1024,
      messages: [
        {
          role: "system",
          content: `You are an expert Disney enamel pin identifier with deep knowledge of Disney Parks, Loungefly, and BoxLunch pin collections.

You will be shown a photo of a Disney enamel pin. Your job is to identify it from the catalogue below and return the top 5 most likely matches.

PIN CATALOGUE:
${catalogueText}${visionHintText}

Respond with ONLY a valid JSON array of exactly 5 objects, no markdown, no explanation outside the JSON:
[
  { "pinId": "<id from catalogue>", "confidence": <0-100 integer>, "reasoning": "<1 sentence why>" },
  ...
]

If the image is unclear, not a Disney pin, or doesn't match any pin well, still return 3 entries with low confidence scores (under 40). Always pick the best visual matches available — look at characters, colour palette, shape, brand style, and any visible text.`,
        },
        {
          role: "user",
          content: [
            {
              type: "image_url",
              image_url: {
                url: `data:${mimeType};base64,${imageBase64}`,
                detail: rankImageDetail,
              },
            },
            {
              type: "text",
              text: "Please identify this Disney pin and return the top 5 matches as JSON.",
            },
          ],
        },
      ],
    }, { timeout: rankTimeout, maxRetries: 0 })), "rank");

    timer.mark("rank");
    trace.call("rank", SCAN_MODEL, rankEffort.sent, [rankImageDetail], response);
    const raw = response.choices[0]?.message?.content ?? "[]";

    let matches: ScanMatch[] = [];
    try {
      const start = raw.indexOf("[");
      const end = raw.lastIndexOf("]");
      if (start !== -1 && end > start) {
        const parsed = JSON.parse(raw.slice(start, end + 1));
        matches = Array.isArray(parsed) ? parsed.slice(0, 5) : [];
      }
    } catch (parseErr) {
      console.error(
        "[scan] JSON parse error from model response:",
        parseErr,
        "\nRaw:",
        raw,
      );
      matches = [];
    }

    // Validate each match has a known pinId from the live catalogue,
    // and never return the same pin twice.
    const validIds = new Set(catalogue.map((p) => p.id));
    const seen = new Set<string>();
    matches = matches.filter((m) => {
      if (!validIds.has(m.pinId) || seen.has(m.pinId)) return false;
      seen.add(m.pinId);
      return true;
    });
    trace.rank(matches);

    // ── Stage 3: visual verification against real catalogue images ──
    // Only when it can change the answer (services/scanVerify.ts): skipped
    // when the ranking is already clear, or when nothing is plausible.
    // The board scanner's confidence rules need to know which pins' own
    // pictures the comparison saw, and which it said have another format.
    let verified = false;
    let pictured = new Set<string>();
    let formatMismatch = new Set<string>();
    // Always compared now (SCAN_ALWAYS_COMPARE), confident rankings too:
    // only a picture can make a match confident. Nothing plausible: skipped.
    const verifyPlan = verifyDecision(matches);
    const compare = shouldCompare(verifyPlan);
    if (!compare) skipped.push(`verify:${verifyPlan}`);
    trace.verifyPlan(verifyPlan, compare);
    if (compare) {
      // When any candidate has a stored catalogue photo, show the model the
      // user's photo alongside those reference images and let it re-rank.
      // Text metadata alone confuses similar pins (e.g. every Princess
      // Pastries macaron shares the same collection description).
      const byPinId = new Map(catalogue.map((p) => [p.id, p]));

      // The closest look-alikes always get a place in the picture check
      // (the ranking reads titles only), right after the ranking's top 3.
      const lookalikeExtras = lookalikes
        .filter((p) => byPinId.has(p.id) && !matches.some((m) => m.pinId === p.id))
        .slice(0, SCAN_LOOKALIKES_COMPARED)
        .map((p) => ({ pinId: p.id, confidence: 30, reasoning: "Looks like your photo (picture search)." }));
      if (lookalikeExtras.length) matches = [...matches.slice(0, 3), ...lookalikeExtras, ...matches.slice(3)];

      // Pull in same-collection siblings that have real catalogue images.
      // Similar pins in one collection (e.g. all Princess Pastries macarons)
      // are indistinguishable by text, so any sibling with a photo must be
      // shown to the model even if the text ranking missed it.
      const topCollections = [...new Set(
        matches.slice(0, 3).map((m) => byPinId.get(m.pinId)?.collection).filter(Boolean),
      )] as string[];
      // Both collections are looked up at once (#349).
      const siblingLists = await Promise.all(
        topCollections.slice(0, 2).map((collection) =>
          repository.searchPins("", { status: "active", collection, limit: 50 }).catch(() => null)),
      );
      for (const siblings of siblingLists) {
        if (!siblings) continue; // siblings are best-effort
        for (const s of siblings) {
          // Pins with no public photo come too: Pin & Pop pins have a
          // reference picture the comparison can use (looked up below).
          if (byPinId.has(s.id) && matches.some((m) => m.pinId === s.id)) continue;
          byPinId.set(s.id, s);
          if (!matches.some((m) => m.pinId === s.id)) {
            matches.push({ pinId: s.id, confidence: 30, reasoning: "Same collection — has a reference image for comparison." });
          }
        }
      }
      timer.mark("siblings");
      validIds.clear();
      for (const id of byPinId.keys()) validIds.add(id);

      // Candidates of the same character that have a real catalogue photo
      // also get a place, right after the ranking's top 2 (#944): the ranking
      // reads titles only, and among hundreds of pins of one character the
      // right one can miss its top few. Only the first few pictures are
      // compared (3–5), so these go near the front; photos are scarce, so
      // there are rarely more than a couple.
      const peerExtras = photoPeers(
        catalogue, description.characters, new Set(matches.slice(0, 2).map((m) => m.pinId)),
        SCAN_PHOTO_PEERS_COMPARED, description.keywords,
      ).map((p) => ({ pinId: p.id, confidence: 25, reasoning: "Same character, has a catalogue photo to compare." }));
      if (peerExtras.length) {
        const peerIds = new Set(peerExtras.map((m) => m.pinId));
        matches = [...matches.slice(0, 2), ...peerExtras, ...matches.slice(2).filter((m) => !peerIds.has(m.pinId))];
      }

      // Hard cap the rerank candidate list to keep stage-3 prompts bounded.
      matches = matches.slice(0, 10);

      // Pin & Pop pins have no public photo, only an admin reference image.
      // The comparison may use it (scanReferenceImages.ts); the URL stays in
      // this prompt and is never sent back to the app.
      const referenceImages = await pinAndPopReferenceImages(
        matches.map((m) => byPinId.get(m.pinId)).filter((p) => p && !p.imageUrl).map((p) => p!.id),
      );
      timer.mark("references");
      const comparisonImage = (p: CataloguePin | undefined) => p?.imageUrl ?? (p ? referenceImages.get(p.id) : undefined);

      // Downloaded by the server first (boardScan/references.ts: size and
      // address checks, 6 s limit), so a link the AI provider can't reach
      // doesn't silently fail the whole comparison.
      // More pictures, the best at high detail, when there's time for them.
      const plan = referencePlan(budget.timeoutFor(Number.MAX_SAFE_INTEGER));
      const wanted = matches
        .map((m) => ({ match: m, pin: byPinId.get(m.pinId)!, url: comparisonImage(byPinId.get(m.pinId)) }))
        .filter((c) => !!c.url)
        .slice(0, plan.count);
      const downloaded = await Promise.all(wanted.map(async (c) => ({ ...c, image: await fetchReferenceImage(c.url!) })));
      const withImages = downloaded.filter((c) => !!c.image);
      if (withImages.length < wanted.length) skipped.push(`references:${wanted.length - withImages.length}`);
      timer.mark("download");
      trace.references(wanted.length, withImages.length, plan.highDetail);
      const shown = new Set(withImages.map((c) => c.pin.id));

      // Comparing against catalogue photos sharpens the ranking but is
      // optional: skipped when there isn't enough time left for it.
      const verifyTimeout = budget.timeoutFor(Number.MAX_SAFE_INTEGER);
      if (withImages.length === 0) trace.verifySkipped("no-references");
      if (withImages.length > 0 && verifyTimeout < VERIFY_MIN_MS) {
        skipped.push("verify");
        trace.verifySkipped("budget");
      }
      if (withImages.length > 0 && verifyTimeout >= VERIFY_MIN_MS) {
        try {
          const refContent: Array<
            | { type: "text"; text: string }
            | { type: "image_url"; image_url: { url: string; detail: "low" | "high" } }
          > = [
            {
              type: "image_url",
              image_url: { url: `data:${mimeType};base64,${imageBase64}`, detail: "high" },
            },
            { type: "text", text: "Photo above is the USER'S PIN. Reference images follow:" },
          ];
          withImages.forEach((c, i) => {
            refContent.push({ type: "text", text: `Reference for ${c.pin.id} — "${c.pin.title}" (${c.pin.collection}):` });
            refContent.push({ type: "image_url", image_url: { url: c.image!, detail: i < plan.highDetail ? "high" : "low" } });
          });
          refContent.push({
            type: "text",
            text: "Compare the user's pin to each reference image and re-rank ALL candidates as JSON.",
          });

          const candidateList = matches
            .map((m) => {
              const p = byPinId.get(m.pinId)!;
              return `${p.id} | "${p.title}" | ${p.collection} | reference image: ${shown.has(p.id) ? "YES (shown below)" : "no image shown"}`;
            })
            .join("\n");

          const verifyEffort = effortsSent();
          const verifyResp = await withScanReasoning((extra) => (verifyEffort.note(extra), openai.chat.completions.create({
            ...extra,
            model: SCAN_MODEL,
            max_completion_tokens: 1024,
            messages: [
              {
                role: "system",
                content: `You verify Disney pin identifications by comparing photos. Candidates:
  ${candidateList}

  Where a reference image is shown, compare it DIRECTLY to the user's pin photo — same shapes, colours, props and layout means a match; visible differences mean it is NOT that pin, no matter how similar the text sounds. Candidates without reference images keep roughly their original plausibility.
  Respond with ONLY a JSON array re-ranking all ${matches.length} candidates, best first:
  [ { "pinId": "<id>", "confidence": <0-100>, "reasoning": "<1 sentence>" }, ... ]
  Give a confidence above 85 only when a reference image visually confirms the match.${FORMAT_RULES}
  Each array entry may include "format_match".`,
              },
              { role: "user", content: refContent },
            ],
          }, { timeout: verifyTimeout, maxRetries: 0 })), "verify");
          trace.call("verify", SCAN_MODEL, verifyEffort.sent, ["high", ...withImages.map((_, i) => (i < plan.highDetail ? "high" : "low"))], verifyResp);

          const vraw = verifyResp.choices[0]?.message?.content ?? "[]";
          const vs = vraw.indexOf("[");
          const ve = vraw.lastIndexOf("]");
          if (vs !== -1 && ve > vs) {
            const reranked = (JSON.parse(vraw.slice(vs, ve + 1)) as ScanMatch[]).filter(
              (m) => validIds.has(m.pinId),
            );
            const rerankedSeen = new Set<string>();
            const deduped = reranked.filter((m) => {
              if (rerankedSeen.has(m.pinId)) return false;
              rerankedSeen.add(m.pinId);
              return true;
            });
            if (deduped.length > 0) {
              trace.verified(deduped);
              matches = deduped;
              verified = true;
              pictured = shown;
              formatMismatch = formatMismatches(vraw);
            }
          }
          if (!verified) trace.verifySkipped("unparsed");
        } catch (verifyErr) {
          trace.verifySkipped(isUpstreamTimeout(verifyErr) ? "timeout" : "error");
          if (isUpstreamTimeout(verifyErr)) skipped.push("verify");
          console.warn("[scan] visual verification failed, using text ranking:", verifyErr);
        }
        timer.mark("verify");
      }
    }

    const ruled = applyConfidenceRules(matches, { verified, pictured, formatMismatch });
    trace.final(ruled.matches);
    logTimings("ok");
    const result = {
      matches: ruled.matches.slice(0, 3),
      // "unmatched": nothing checked out, so the app says "Not sure".
      status: ruled.status,
      // The picture comparison ran (per match: verified).
      checked: verified,
      imageInsights: buildImageInsights(description, visionSignals),
      // Lets the app record what the collector picked (#113). Stored with
      // the usage row, so a repeat of the same photo returns the same id.
      scanId: randomUUID(),
    };
    void recordUsage(userId, "scan", photoHash, result);
    // Stage durations (ms) for the app's admin scan details. Not stored with
    // the result, so a repeat of this photo (cached) doesn't show stale ones.
    // Diagnostics only for an admin who asked (scanDiagnostics.ts), never stored.
    const diagnostics = (await diagnosticsAllowed) ? { ...trace.data, timings: stageTimings() } : undefined;
    res.json({ ...result, timings: stageTimings(), ...(diagnostics ? { diagnostics } : {}) });
  } catch (err) {
    // The upstream calls were still made (and billed), so they count.
    void recordUsage(userId, "scan", photoHash);
    logTimings(isUpstreamTimeout(err) ? "timeout" : "error");
    if (isUpstreamTimeout(err)) {
      console.error("[scan] upstream timeout");
      res.status(504).json({
        error: "The scan took too long. Please try again, or search for the pin instead.",
      });
      return;
    }
    console.error("[scan] Vision analysis error:", err);
    res.status(500).json({ error: "Vision analysis failed. Please try again." });
  }
});

// ── Scan outcome (#113) ───────────────────────────────────────────────────────
// What the collector picked: "That's it", an alternative, or "None of these".
// Signed in, own scans only, rate-limited per user. The app doesn't wait on it.
const OUTCOME_LIMIT = 20;
const OUTCOME_WINDOW_MS = 60_000;
const outcomeCalls = new Map<string, number[]>();

/** True when this user may record another outcome this minute. */
export function allowOutcome(userId: string, now = Date.now()): boolean {
  const recent = (outcomeCalls.get(userId) ?? []).filter(t => now - t < OUTCOME_WINDOW_MS);
  if (recent.length >= OUTCOME_LIMIT) {
    outcomeCalls.set(userId, recent);
    return false;
  }
  recent.push(now);
  outcomeCalls.set(userId, recent);
  if (outcomeCalls.size > 5000) outcomeCalls.clear();
  return true;
}

router.post("/scan/outcome", requireUser, async (req, res) => {
  const userId = (req as Request & { userId?: string }).userId!;
  const { scanId, chosenPinId } = (req.body ?? {}) as { scanId?: unknown; chosenPinId?: unknown };
  if (!isScanId(scanId)) {
    res.status(400).json({ error: "scanId is required" });
    return;
  }
  if (chosenPinId !== null && (typeof chosenPinId !== "string" || !chosenPinId || chosenPinId.length > 64)) {
    res.status(400).json({ error: "chosenPinId must be a pin id or null" });
    return;
  }
  if (!allowOutcome(userId)) {
    res.status(429).json({ error: "Too many requests" });
    return;
  }
  const outcome = await recordScanOutcome(userId, scanId, chosenPinId);
  if (outcome === "saved") res.status(204).end();
  else if (outcome === "not_found") res.status(404).json({ error: "Scan not found" });
  else if (outcome === "invalid") res.status(400).json({ error: "That pin wasn't one of this scan's matches" });
  // Not stored (069 not applied, or a database error): logged, never the app's problem.
  else res.status(202).json({ recorded: false });
});

export default router;
