/**
 * Verifies eBay notification signatures (Marketplace Account Deletion).
 *
 * eBay sends `X-EBAY-SIGNATURE`: base64 of a JSON object
 *   { alg: "ecdsa", kid: "<key id>", signature: "<base64 DER>", digest: "SHA1" }
 * The public key for `kid` comes from the Notification API
 * (GET /commerce/notification/v1/public_key/{kid}, application token) and is
 * cached here, so a burst of notifications costs one key lookup per kid.
 * Unknown kids are cached briefly; stale keys are served while refreshed;
 * lookups to eBay are capped per minute (known and unknown kids separately).
 *
 * The key fetcher is injectable so tests never call eBay.
 */
import { createPublicKey, verify as cryptoVerify, type KeyObject } from "node:crypto";
import { ebayApiBaseUrl, getAccessToken } from "../ebay";

export interface EbaySignatureHeader {
  alg: string;
  kid: string;
  signature: string;
  digest: string;
}

export interface EbayPublicKey {
  /** e.g. "ECDSA" */
  algorithm: string;
  /** e.g. "SHA1" */
  digest: string;
  /** PEM, as eBay returns it (header and footer, possibly without line breaks). */
  key: string;
}

export type PublicKeyFetcher = (kid: string) => Promise<EbayPublicKey>;
/** A cached lookup; `client` (the caller's IP key) is used for the per-client budget on unknown kids. */
export type PublicKeyLookup = (kid: string, client?: string) => Promise<EbayPublicKey>;

export type VerifyResult =
  | { ok: true; kid: string }
  | {
      ok: false;
      reason:
        | "missing_signature"
        | "malformed_signature"
        | "unsupported_algorithm"
        | "digest_mismatch"
        | "missing_body"
        | "unknown_key"
        | "key_unavailable"
        | "bad_signature";
      /** Set once the header parsed (KID_RE-checked, safe to log). */
      kid?: string;
    };

/**
 * eBay does not document the kid format. Observed and SDK-handled kids are
 * UUID-like; this accepts 8–64 characters of letters, digits, "-" and "_",
 * starting with a letter or digit (UUIDs included), and nothing else.
 */
export const KID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

/** Decode the header. Returns null for anything that isn't the expected shape. */
export function parseSignatureHeader(header: string | undefined | null): EbaySignatureHeader | null {
  if (!header || header.length > 8192) return null;
  try {
    const parsed = JSON.parse(Buffer.from(header, "base64").toString("utf8")) as Record<string, unknown>;
    const { alg, kid, signature, digest } = parsed ?? {};
    if (typeof alg !== "string" || typeof kid !== "string" || typeof signature !== "string" || typeof digest !== "string") return null;
    if (!KID_RE.test(kid) || !signature) return null;
    return { alg, kid, signature, digest };
  } catch {
    return null;
  }
}

/** Normalise eBay's PEM (often one line) into a KeyObject. */
export function toKeyObject(pem: string): KeyObject {
  const body = pem
    .replace(/-----BEGIN PUBLIC KEY-----/, "")
    .replace(/-----END PUBLIC KEY-----/, "")
    .replace(/\s+/g, "");
  const wrapped = body.match(/.{1,64}/g)?.join("\n") ?? "";
  return createPublicKey(`-----BEGIN PUBLIC KEY-----\n${wrapped}\n-----END PUBLIC KEY-----\n`);
}

function nodeDigest(digest: string): string | null {
  switch (digest.toUpperCase().replace("-", "")) {
    case "SHA1": return "sha1";
    case "SHA256": return "sha256";
    default: return null;
  }
}

/** eBay has no key for this kid (HTTP 400/404). Cached briefly as a negative result. */
export class UnknownKeyError extends Error {
  constructor() {
    super("eBay has no public key for this kid.");
    this.name = "UnknownKeyError";
  }
}

/** The global key-fetch budget is spent; no request was made to eBay. */
export class KeyFetchBudgetError extends Error {
  constructor() {
    super("eBay public key fetch budget exhausted.");
    this.name = "KeyFetchBudgetError";
  }
}

/** Default fetcher: eBay Notification API getPublicKey with an application token. */
export const fetchEbayPublicKey: PublicKeyFetcher = async (kid) => {
  const token = await getAccessToken();
  const resp = await fetch(`${ebayApiBaseUrl()}/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`, {
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (resp.status === 404 || resp.status === 400) throw new UnknownKeyError();
  if (!resp.ok) throw new Error(`eBay public key request failed (HTTP ${resp.status}).`);
  const data = (await resp.json()) as Partial<EbayPublicKey>;
  if (typeof data.key !== "string" || typeof data.algorithm !== "string" || typeof data.digest !== "string") {
    throw new Error("eBay public key response was malformed.");
  }
  return { algorithm: data.algorithm, digest: data.digest, key: data.key };
};

export interface PublicKeyCacheOptions {
  /** How long a found key is fresh (eBay rotates rarely; their SDK caches for an hour). */
  ttlMs?: number;
  /** How long a stale key may still be served while it is refreshed. */
  maxStaleMs?: number;
  /** How long an unknown kid is remembered, so repeats don't reach eBay. */
  negativeTtlMs?: number;
  /** Most kids kept per map (found and unknown each); oldest dropped first. */
  maxEntries?: number;
  /** Most lookups to eBay per window for kids never seen to be valid. */
  maxFetchesPerWindow?: number;
  /** Most refreshes per window for kids that were valid before (own budget). */
  maxRefreshesPerWindow?: number;
  /** Most lookups of never-seen kids per window from one client (on top of the global cap). */
  maxFetchesPerClientPerWindow?: number;
  /** Kids known to be eBay's (e.g. EBAY_NOTIFICATION_KNOWN_KIDS): looked up with the refresh budget even before the first fetch. */
  knownKids?: string[];
  windowMs?: number;
  now?: () => number;
}

function slidingBudget(limit: number, windowMs: number, now: () => number) {
  let times: number[] = [];
  return () => {
    const t = now();
    times = times.filter((at) => at > t - windowMs);
    if (times.length >= limit) return false;
    times.push(t);
    return true;
  };
}

/**
 * Caches keys per kid. Concurrent lookups for the same kid share one request.
 *
 * - A known kid past its TTL is served stale (up to maxStaleMs) while one
 *   background refresh runs.
 * - Lookups to eBay have two budgets per window: one for refreshing kids
 *   that were valid before or configured as known (knownKids), one for kids
 *   never seen. The second is also limited per client, so one source sending
 *   random kids can't use it up for eBay's own first-seen kid.
 * - Unknown kids (eBay 400/404) are cached as misses for negativeTtlMs.
 * - Past a budget, lookups fail with KeyFetchBudgetError without calling eBay
 *   (the route answers 500 so eBay retries). Other failures are not cached.
 */
export function createPublicKeyCache(fetcher: PublicKeyFetcher, opts: PublicKeyCacheOptions = {}) {
  const ttlMs = opts.ttlMs ?? 60 * 60 * 1000;
  const maxStaleMs = opts.maxStaleMs ?? 24 * 60 * 60 * 1000;
  const negativeTtlMs = opts.negativeTtlMs ?? 5 * 60 * 1000;
  const maxEntries = opts.maxEntries ?? 50;
  const windowMs = opts.windowMs ?? 60 * 1000;
  const now = opts.now ?? Date.now;
  const takeUnknownGlobal = slidingBudget(opts.maxFetchesPerWindow ?? 10, windowMs, now);
  const takeKnown = slidingBudget(opts.maxRefreshesPerWindow ?? 10, windowMs, now);
  const perClientLimit = opts.maxFetchesPerClientPerWindow ?? 3;
  const clientBudgets = new Map<string, () => boolean>();
  const MAX_CLIENTS = 10_000;
  const takeUnknown = (client: string | undefined): boolean => {
    const key = client ?? "unknown";
    let take = clientBudgets.get(key);
    if (!take) {
      while (clientBudgets.size >= MAX_CLIENTS) clientBudgets.delete(clientBudgets.keys().next().value as string);
      take = slidingBudget(perClientLimit, windowMs, now);
      clientBudgets.set(key, take);
    }
    // Per-client first, so one client's spent budget doesn't use up the global one.
    return take() && takeUnknownGlobal();
  };
  const configured = new Set((opts.knownKids ?? []).filter((k) => KID_RE.test(k)));

  const entries = new Map<string, { value: EbayPublicKey; expiresAt: number }>();
  const unknown = new Map<string, number>(); // kid -> expiresAt
  const inFlight = new Map<string, Promise<EbayPublicKey>>();

  const put = <V>(map: Map<string, V>, kid: string, value: V) => {
    map.delete(kid);
    while (map.size >= maxEntries) map.delete(map.keys().next().value as string);
    map.set(kid, value);
  };

  const fetchKey = (kid: string): Promise<EbayPublicKey> => {
    const p = fetcher(kid)
      .then(
        (value) => {
          unknown.delete(kid);
          put(entries, kid, { value, expiresAt: now() + ttlMs });
          return value;
        },
        (err: unknown) => {
          if (err instanceof UnknownKeyError) {
            entries.delete(kid); // eBay no longer has it
            put(unknown, kid, now() + negativeTtlMs);
          }
          throw err;
        },
      )
      .finally(() => inFlight.delete(kid));
    inFlight.set(kid, p);
    return p;
  };

  return async function get(kid: string, client?: string): Promise<EbayPublicKey> {
    const t = now();
    const hit = entries.get(kid);
    if (hit && hit.expiresAt > t) return hit.value;
    if (!hit && !configured.has(kid)) {
      const miss = unknown.get(kid);
      if (miss !== undefined && miss > t) throw new UnknownKeyError();
    }
    const pending = inFlight.get(kid);

    if (hit && hit.expiresAt + maxStaleMs > t) {
      // Stale but usable: answer now, refresh in the background.
      if (!pending && takeKnown()) fetchKey(kid).catch(() => {});
      return hit.value;
    }
    if (pending) return pending;
    const known = hit !== undefined || configured.has(kid);
    if (!(known ? takeKnown() : takeUnknown(client))) throw new KeyFetchBudgetError();
    return fetchKey(kid);
  };
}

/**
 * Verify a notification against the exact request bytes. Cheap checks
 * (header shape, algorithm, digest, body present) run before any key lookup.
 */
export async function verifyEbayNotification(opts: {
  header: string | undefined | null;
  rawBody?: Buffer | null;
  getKey: (kid: string) => Promise<EbayPublicKey>;
}): Promise<VerifyResult> {
  if (!opts.header) return { ok: false, reason: "missing_signature" };
  const sig = parseSignatureHeader(opts.header);
  if (!sig) return { ok: false, reason: "malformed_signature" };
  const kid = sig.kid;
  if (sig.alg.toUpperCase() !== "ECDSA") return { ok: false, reason: "unsupported_algorithm", kid };
  const digest = nodeDigest(sig.digest);
  if (!digest) return { ok: false, reason: "unsupported_algorithm", kid };
  const signature = Buffer.from(sig.signature, "base64");
  if (!signature.length || signature.length > 256) return { ok: false, reason: "malformed_signature", kid };
  if (!opts.rawBody || !opts.rawBody.length) return { ok: false, reason: "missing_body", kid };

  let key: KeyObject;
  try {
    const pub = await opts.getKey(sig.kid);
    if (pub.algorithm.toUpperCase() !== "ECDSA") return { ok: false, reason: "unsupported_algorithm", kid: sig.kid };
    // The digest eBay publishes with the key must be the one the header claims.
    if (nodeDigest(pub.digest) !== digest) return { ok: false, reason: "digest_mismatch", kid: sig.kid };
    key = toKeyObject(pub.key);
  } catch (err) {
    if (err instanceof UnknownKeyError) return { ok: false, reason: "unknown_key", kid: sig.kid };
    return { ok: false, reason: "key_unavailable", kid: sig.kid };
  }

  try {
    if (cryptoVerify(digest, opts.rawBody, { key, dsaEncoding: "der" }, signature)) return { ok: true, kid: sig.kid };
  } catch {
    // malformed signature bytes: treat as a mismatch
  }
  return { ok: false, reason: "bad_signature", kid: sig.kid };
}
