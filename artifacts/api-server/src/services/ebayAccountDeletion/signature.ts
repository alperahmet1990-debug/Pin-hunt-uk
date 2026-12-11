/**
 * Verifies eBay notification signatures (Marketplace Account Deletion).
 *
 * eBay sends `X-EBAY-SIGNATURE`: base64 of a JSON object
 *   { alg: "ecdsa", kid: "<key id>", signature: "<base64 DER>", digest: "SHA1" }
 * The public key for `kid` comes from the Notification API
 * (GET /commerce/notification/v1/public_key/{kid}, application token) and is
 * cached here, so a burst of notifications costs one key lookup per kid.
 * Unknown kids are cached briefly and lookups to eBay are capped per minute.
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

export type VerifyResult =
  | { ok: true; kid: string }
  | { ok: false; reason: "missing_signature" | "malformed_signature" | "unsupported_algorithm" | "missing_body" | "unknown_key" | "key_unavailable" | "bad_signature" };

const KID_RE = /^[A-Za-z0-9._-]{1,200}$/;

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
  /** How long a found key is kept (eBay rotates rarely; their SDK caches for an hour). */
  ttlMs?: number;
  /** How long an unknown kid is remembered, so repeats don't reach eBay. */
  negativeTtlMs?: number;
  /** Most kids kept per map (found and unknown each); oldest dropped first. */
  maxEntries?: number;
  /** Most requests to eBay per window, across all kids. */
  maxFetchesPerWindow?: number;
  windowMs?: number;
  now?: () => number;
}

/**
 * Caches keys per kid. Concurrent lookups for the same kid share one request.
 * Unknown kids are cached as failures for a short time. Requests to eBay are
 * capped globally per window; past the cap, lookups fail with
 * KeyFetchBudgetError without calling eBay (the route answers 500 so eBay
 * retries later). Other failures (network, 5xx) are not cached.
 */
export function createPublicKeyCache(fetcher: PublicKeyFetcher, opts: PublicKeyCacheOptions = {}) {
  const ttlMs = opts.ttlMs ?? 60 * 60 * 1000;
  const negativeTtlMs = opts.negativeTtlMs ?? 5 * 60 * 1000;
  const maxEntries = opts.maxEntries ?? 50;
  const maxFetches = opts.maxFetchesPerWindow ?? 10;
  const windowMs = opts.windowMs ?? 60 * 1000;
  const now = opts.now ?? Date.now;

  const entries = new Map<string, { value: EbayPublicKey; expiresAt: number }>();
  const unknown = new Map<string, number>(); // kid -> expiresAt
  const inFlight = new Map<string, Promise<EbayPublicKey>>();
  let fetchTimes: number[] = [];

  const put = <V>(map: Map<string, V>, kid: string, value: V) => {
    map.delete(kid);
    while (map.size >= maxEntries) map.delete(map.keys().next().value as string);
    map.set(kid, value);
  };

  return async function get(kid: string): Promise<EbayPublicKey> {
    const t = now();
    const hit = entries.get(kid);
    if (hit && hit.expiresAt > t) return hit.value;
    const miss = unknown.get(kid);
    if (miss !== undefined && miss > t) throw new UnknownKeyError();
    const pending = inFlight.get(kid);
    if (pending) return pending;

    fetchTimes = fetchTimes.filter((at) => at > t - windowMs);
    if (fetchTimes.length >= maxFetches) throw new KeyFetchBudgetError();
    fetchTimes.push(t);

    const p = fetcher(kid)
      .then(
        (value) => {
          unknown.delete(kid);
          put(entries, kid, { value, expiresAt: now() + ttlMs });
          return value;
        },
        (err: unknown) => {
          if (err instanceof UnknownKeyError) put(unknown, kid, now() + negativeTtlMs);
          throw err;
        },
      )
      .finally(() => inFlight.delete(kid));
    inFlight.set(kid, p);
    return p;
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
  if (sig.alg.toUpperCase() !== "ECDSA") return { ok: false, reason: "unsupported_algorithm" };
  const digest = nodeDigest(sig.digest);
  if (!digest) return { ok: false, reason: "unsupported_algorithm" };
  const signature = Buffer.from(sig.signature, "base64");
  if (!signature.length || signature.length > 256) return { ok: false, reason: "malformed_signature" };
  if (!opts.rawBody || !opts.rawBody.length) return { ok: false, reason: "missing_body" };

  let key: KeyObject;
  try {
    const pub = await opts.getKey(sig.kid);
    if (pub.algorithm.toUpperCase() !== "ECDSA") return { ok: false, reason: "unsupported_algorithm" };
    key = toKeyObject(pub.key);
  } catch (err) {
    if (err instanceof UnknownKeyError) return { ok: false, reason: "unknown_key" };
    return { ok: false, reason: "key_unavailable" };
  }

  try {
    if (cryptoVerify(digest, opts.rawBody, { key, dsaEncoding: "der" }, signature)) return { ok: true, kid: sig.kid };
  } catch {
    // malformed signature bytes: treat as a mismatch
  }
  return { ok: false, reason: "bad_signature" };
}
