/**
 * Verifies eBay notification signatures (Marketplace Account Deletion).
 *
 * eBay sends `X-EBAY-SIGNATURE`: base64 of a JSON object
 *   { alg: "ecdsa", kid: "<key id>", signature: "<base64 DER>", digest: "SHA1" }
 * The public key for `kid` comes from the Notification API
 * (GET /commerce/notification/v1/public_key/{kid}, application token) and is
 * cached here, so a burst of notifications costs one key lookup per kid.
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
  | { ok: false; reason: "missing_signature" | "malformed_signature" | "unsupported_algorithm" | "key_unavailable" | "bad_signature" };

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

/** Default fetcher: eBay Notification API getPublicKey with an application token. */
export const fetchEbayPublicKey: PublicKeyFetcher = async (kid) => {
  const token = await getAccessToken();
  const resp = await fetch(`${ebayApiBaseUrl()}/commerce/notification/v1/public_key/${encodeURIComponent(kid)}`, {
    signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (!resp.ok) throw new Error(`eBay public key request failed (HTTP ${resp.status}).`);
  const data = (await resp.json()) as Partial<EbayPublicKey>;
  if (typeof data.key !== "string" || typeof data.algorithm !== "string" || typeof data.digest !== "string") {
    throw new Error("eBay public key response was malformed.");
  }
  return { algorithm: data.algorithm, digest: data.digest, key: data.key };
};

/**
 * Caches keys per kid (eBay rotates rarely; their SDK caches for an hour).
 * Concurrent lookups for the same kid share one request. Failures are not cached.
 */
export function createPublicKeyCache(fetcher: PublicKeyFetcher, ttlMs = 60 * 60 * 1000, maxEntries = 50) {
  const entries = new Map<string, { value: EbayPublicKey; expiresAt: number }>();
  const inFlight = new Map<string, Promise<EbayPublicKey>>();
  return async function get(kid: string): Promise<EbayPublicKey> {
    const hit = entries.get(kid);
    if (hit && hit.expiresAt > Date.now()) return hit.value;
    const pending = inFlight.get(kid);
    if (pending) return pending;
    const p = fetcher(kid)
      .then((value) => {
        if (entries.size >= maxEntries) entries.delete(entries.keys().next().value as string);
        entries.set(kid, { value, expiresAt: Date.now() + ttlMs });
        return value;
      })
      .finally(() => inFlight.delete(kid));
    inFlight.set(kid, p);
    return p;
  };
}

/**
 * Verify a notification. `rawBody` is the exact request bytes when available;
 * `parsedBody` is also tried as compact JSON (what eBay's own SDKs verify).
 */
export async function verifyEbayNotification(opts: {
  header: string | undefined | null;
  rawBody?: Buffer | null;
  parsedBody: unknown;
  getKey: (kid: string) => Promise<EbayPublicKey>;
}): Promise<VerifyResult> {
  if (!opts.header) return { ok: false, reason: "missing_signature" };
  const sig = parseSignatureHeader(opts.header);
  if (!sig) return { ok: false, reason: "malformed_signature" };
  if (sig.alg.toUpperCase() !== "ECDSA") return { ok: false, reason: "unsupported_algorithm" };
  const digest = nodeDigest(sig.digest);
  if (!digest) return { ok: false, reason: "unsupported_algorithm" };

  let key: KeyObject;
  try {
    const pub = await opts.getKey(sig.kid);
    if (pub.algorithm.toUpperCase() !== "ECDSA") return { ok: false, reason: "unsupported_algorithm" };
    key = toKeyObject(pub.key);
  } catch {
    return { ok: false, reason: "key_unavailable" };
  }

  const signature = Buffer.from(sig.signature, "base64");
  const candidates: Buffer[] = [];
  if (opts.rawBody && opts.rawBody.length) candidates.push(opts.rawBody);
  if (opts.parsedBody !== undefined) candidates.push(Buffer.from(JSON.stringify(opts.parsedBody), "utf8"));
  for (const data of candidates) {
    try {
      if (cryptoVerify(digest, data, { key, dsaEncoding: "der" }, signature)) return { ok: true, kid: sig.kid };
    } catch {
      // malformed signature bytes: treat as a mismatch
    }
  }
  return { ok: false, reason: "bad_signature" };
}
