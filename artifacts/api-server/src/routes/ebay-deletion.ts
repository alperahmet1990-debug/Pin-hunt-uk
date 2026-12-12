/**
 * eBay Marketplace Account Deletion endpoint (Production API compliance).
 *
 * GET  /api/ebay/account-deletion?challenge_code=...  → eBay verification
 * POST /api/ebay/account-deletion                     → deletion notifications
 *
 * Per eBay's spec, the challenge response is:
 *   SHA-256(challengeCode + verificationToken + endpointUrl)
 * where endpointUrl must exactly match the URL entered in the eBay portal.
 * Set EBAY_DELETION_ENDPOINT_URL to that exact URL; otherwise it is derived
 * from the incoming request.
 *
 * POST handling (docs/market-data/EBAY-ACCOUNT-DELETION.md):
 *   0. Intake (mounted in app.ts before the global body parser): per-IP rate
 *      limit (429) and a 64 KB body limit (413); the exact bytes are kept.
 *   1. Verify X-EBAY-SIGNATURE over those exact bytes against eBay's public
 *      key for its kid (cached, served stale while refreshed; unknown kids
 *      cached briefly; eBay lookups capped per minute). Missing body,
 *      missing/bad signature, digest mismatch or unknown kid → 412, nothing
 *      done, only the reason and kid logged. Key lookup failure or cap
 *      reached → 500 so eBay retries.
 *   2. Look up the username in PinHunt's tables (services/ebayAccountDeletion).
 *      EBAY_ACCOUNT_DELETION_PURGE_ENABLED=true anonymises; otherwise it is a
 *      dry run that logs counts only.
 *   3. 204 on success. Repeats are harmless: a notification id already
 *      handled by this process is skipped, and once a seller is anonymised
 *      the username no longer matches anything.
 *
 * Intentionally unauthenticated (eBay calls it directly; the signature is the
 * check). Never logs the username, user id or payload.
 */
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import express, { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import {
  createPublicKeyCache,
  fetchEbayPublicKey,
  verifyEbayNotification,
  type EbayPublicKey,
} from "../services/ebayAccountDeletion/signature";
import { processEbayUserDeletion } from "../services/ebayAccountDeletion/purge";
import { createRateLimiter, type RateLimiter } from "../services/market/price-request/rate-limit";
import { clientKey } from "./shared-list";

export const EBAY_DELETION_PATH = "/api/ebay/account-deletion";
const DELETION_TOPIC = "MARKETPLACE_ACCOUNT_DELETION";
const SEEN_LIMIT = 5000;

export const EBAY_DELETION_BODY_LIMIT = "64kb";
export const EBAY_DELETION_REQUESTS_PER_MINUTE = 120;

/** express.json `verify` hook: keep the exact bytes so the signature can be checked against them. */
function captureRawBody(req: IncomingMessage, _res: unknown, buf: Buffer): void {
  (req as IncomingMessage & { rawBody?: Buffer }).rawBody = buf;
}

/**
 * Rate limit and body parsing for the deletion endpoint only. Mount it before
 * the app-wide parser: once this has read the body, the 20 MB parser skips
 * the request. Any content type is parsed as JSON so no other parser sees it.
 */
export function createEbayDeletionIntake(
  limiter: RateLimiter = createRateLimiter(EBAY_DELETION_REQUESTS_PER_MINUTE, 60_000),
): IRouter {
  const intake: IRouter = Router();
  const parse = express.json({ limit: EBAY_DELETION_BODY_LIMIT, type: () => true, verify: captureRawBody });
  intake.use(EBAY_DELETION_PATH, (req: Request, res: Response, next: NextFunction) => {
    if (!limiter.take(clientKey(req))) {
      res.set("Retry-After", "60").status(429).json({ error: "Too many requests" });
      return;
    }
    parse(req, res, (err?: unknown) => {
      if (!err) return next();
      const status = (err as { status?: number }).status;
      if (status === 413) {
        req.log.warn("eBay account deletion: body too large; ignored");
        res.status(413).json({ error: "Payload too large" });
        return;
      }
      res.status(400).json({ error: "Invalid request body" });
    });
  });
  return intake;
}

/** EBAY_NOTIFICATION_KNOWN_KIDS: comma-separated kids already seen from eBay; they use the refresh budget from the first lookup after a restart. */
export function knownKidsFromEnv(): string[] {
  return (process.env.EBAY_NOTIFICATION_KNOWN_KIDS ?? "").split(",").map((k) => k.trim()).filter(Boolean);
}

export function purgeEnabled(): boolean {
  return process.env.EBAY_ACCOUNT_DELETION_PURGE_ENABLED === "true";
}

// Same lazy service-role client pattern as routes/account.ts (no anon-key fallback).
let serviceClient: SupabaseClient | null = null;
function getServiceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  if (!serviceClient) serviceClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return serviceClient;
}

export interface EbayDeletionDeps {
  /** `client` is the caller's IP key, for the per-IP budget on unknown kids. */
  getKey: (kid: string, client?: string) => Promise<EbayPublicKey>;
  db: () => SupabaseClient | null;
}

function endpointUrl(req: Request): string {
  const configured = process.env.EBAY_DELETION_ENDPOINT_URL;
  if (configured) return configured;
  const host = req.get("x-forwarded-host") ?? req.get("host");
  return `https://${host}/api/ebay/account-deletion`;
}

export function createEbayDeletionRouter(deps?: Partial<EbayDeletionDeps>): IRouter {
  const getKey = deps?.getKey ?? createPublicKeyCache(fetchEbayPublicKey, { knownKids: knownKidsFromEnv() });
  const db = deps?.db ?? getServiceClient;
  /** Notification ids handled by this process (bounded, oldest dropped first). */
  const seen = new Set<string>();
  const remember = (id: string) => {
    if (seen.size >= SEEN_LIMIT) seen.delete(seen.values().next().value as string);
    seen.add(id);
  };

  const router: IRouter = Router();

  router.get("/ebay/account-deletion", (req, res) => {
    const challengeCode = req.query.challenge_code;
    const token = process.env.EBAY_DELETION_VERIFICATION_TOKEN;

    if (typeof challengeCode !== "string" || !challengeCode) {
      res.status(400).json({ error: "challenge_code is required" });
      return;
    }
    if (!token) {
      req.log.error("EBAY_DELETION_VERIFICATION_TOKEN is not set");
      res.status(500).json({ error: "Verification token not configured" });
      return;
    }

    const hash = createHash("sha256");
    hash.update(challengeCode);
    hash.update(token);
    hash.update(endpointUrl(req));
    res.status(200).json({ challengeResponse: hash.digest("hex") });
  });

  router.post("/ebay/account-deletion", async (req, res) => {
    // Nothing from the body is logged until the signature checks out.
    const verified = await verifyEbayNotification({
      header: req.get("x-ebay-signature"),
      rawBody: (req as Request & { rawBody?: Buffer }).rawBody ?? null,
      getKey: (kid) => getKey(kid, clientKey(req)),
    });
    if (!verified.ok) {
      const unverified = { reason: verified.reason, kid: verified.kid };
      if (verified.reason === "key_unavailable") {
        req.log.error(unverified, "eBay account deletion: public key unavailable; not processed");
        res.status(500).json({ error: "Temporarily unavailable" });
        return;
      }
      req.log.warn(unverified, "eBay account deletion: signature not verified; ignored");
      res.status(412).json({ error: "Signature verification failed" });
      return;
    }

    const body = req.body as
      | { metadata?: { topic?: unknown }; notification?: { notificationId?: unknown; data?: { username?: unknown; userId?: unknown } } }
      | undefined;
    const topic = typeof body?.metadata?.topic === "string" ? body.metadata.topic.slice(0, 100) : undefined;
    const notificationId = typeof body?.notification?.notificationId === "string" ? body.notification.notificationId.slice(0, 100) : undefined;
    const meta = { topic, notificationId, kid: verified.kid };

    if (topic !== DELETION_TOPIC) {
      req.log.info(meta, "eBay notification with another topic; ignored");
      res.sendStatus(204);
      return;
    }
    if (notificationId && seen.has(notificationId)) {
      req.log.info(meta, "eBay account deletion: already handled; skipped");
      res.sendStatus(204);
      return;
    }

    const data = body?.notification?.data;
    const username = typeof data?.username === "string" ? data.username.trim().slice(0, 200) : "";
    const dryRun = !purgeEnabled();
    // PinHunt stores eBay usernames only (no eBay user ids), so a notice
    // without a username cannot match anything.
    if (!username) {
      req.log.info({ ...meta, dryRun, matched: false, hasUserId: typeof data?.userId === "string" }, "eBay account deletion: no username; nothing stored to match");
      if (notificationId) remember(notificationId);
      res.sendStatus(204);
      return;
    }

    const client = db();
    if (!client) {
      req.log.error(meta, "eBay account deletion: database not configured; not processed");
      res.status(500).json({ error: "Temporarily unavailable" });
      return;
    }

    try {
      const { counts, sellerIds } = await processEbayUserDeletion(client, username, { dryRun });
      // sellerIds are PinHunt's own authorised_sellers ids (no eBay identifiers);
      // a dry-run match can be replayed from them once the purge is enabled.
      req.log.info(
        { ...meta, dryRun, matched: counts.sellers > 0, counts, sellerIds },
        dryRun ? "eBay account deletion: dry run (purge disabled), counts only" : "eBay account deletion: processed",
      );
      if (notificationId) remember(notificationId);
      res.sendStatus(204);
    } catch (err) {
      const step = (err as { step?: string })?.step;
      req.log.error({ ...meta, dryRun, step }, "eBay account deletion: processing failed");
      res.status(500).json({ error: "Temporarily unavailable" });
    }
  });

  return router;
}

export default createEbayDeletionRouter();
