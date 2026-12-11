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
 *   1. Verify X-EBAY-SIGNATURE against eBay's public key for its kid (cached).
 *      Missing or bad signature → 412, nothing done. Key lookup failure → 500
 *      so eBay retries.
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
import { Router, type IRouter, type Request } from "express";
import {
  createPublicKeyCache,
  fetchEbayPublicKey,
  verifyEbayNotification,
  type EbayPublicKey,
} from "../services/ebayAccountDeletion/signature";
import { processEbayUserDeletion } from "../services/ebayAccountDeletion/purge";

export const EBAY_DELETION_PATH = "/api/ebay/account-deletion";
const DELETION_TOPIC = "MARKETPLACE_ACCOUNT_DELETION";
const SEEN_LIMIT = 5000;

/**
 * express.json `verify` hook: keep the exact bytes for this endpoint only, so
 * the signature can be checked against what eBay sent.
 */
export function captureEbayRawBody(req: IncomingMessage, _res: unknown, buf: Buffer): void {
  if (req.url && req.url.split("?")[0] === EBAY_DELETION_PATH) {
    (req as IncomingMessage & { rawBody?: Buffer }).rawBody = buf;
  }
}

export function purgeEnabled(): boolean {
  return process.env.EBAY_ACCOUNT_DELETION_PURGE_ENABLED === "true";
}

let serviceClient: SupabaseClient | null = null;
function defaultDb(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  if (!serviceClient) serviceClient = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return serviceClient;
}

export interface EbayDeletionDeps {
  getKey: (kid: string) => Promise<EbayPublicKey>;
  db: () => SupabaseClient | null;
}

function endpointUrl(req: Request): string {
  const configured = process.env.EBAY_DELETION_ENDPOINT_URL;
  if (configured) return configured;
  const host = req.get("x-forwarded-host") ?? req.get("host");
  return `https://${host}/api/ebay/account-deletion`;
}

export function createEbayDeletionRouter(deps?: Partial<EbayDeletionDeps>): IRouter {
  const getKey = deps?.getKey ?? createPublicKeyCache(fetchEbayPublicKey);
  const db = deps?.db ?? defaultDb;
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
    const body = req.body as
      | { metadata?: { topic?: unknown }; notification?: { notificationId?: unknown; eventDate?: unknown; data?: { username?: unknown; userId?: unknown } } }
      | undefined;
    const topic = typeof body?.metadata?.topic === "string" ? body.metadata.topic : undefined;
    const notificationId = typeof body?.notification?.notificationId === "string" ? body.notification.notificationId.slice(0, 100) : undefined;
    const meta = { topic, notificationId, eventDate: body?.notification?.eventDate };

    const verified = await verifyEbayNotification({
      header: req.get("x-ebay-signature"),
      rawBody: (req as Request & { rawBody?: Buffer }).rawBody ?? null,
      parsedBody: req.body,
      getKey,
    });
    if (!verified.ok) {
      if (verified.reason === "key_unavailable") {
        req.log.error(meta, "eBay account deletion: public key unavailable; not processed");
        res.status(500).json({ error: "Temporarily unavailable" });
        return;
      }
      req.log.warn({ ...meta, reason: verified.reason }, "eBay account deletion: signature not verified; ignored");
      res.status(412).json({ error: "Signature verification failed" });
      return;
    }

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
      const counts = await processEbayUserDeletion(client, username, { dryRun });
      req.log.info(
        { ...meta, dryRun, matched: counts.sellers > 0, counts },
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
