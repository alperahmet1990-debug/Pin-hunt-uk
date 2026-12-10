/**
 * Bulk Image Matcher — OpenAI's cheaper, slower processing lane (10 Dec 2026).
 *
 * The matcher works through a queue in the background: nobody waits on a
 * single photo, so its calls can use OpenAI's "flex" service tier, billed at
 * a lower rate in exchange for slower and occasionally unavailable answers.
 * Phone scans and board scans don't use this client and are unchanged.
 *
 * OPENAI_BULK_SERVICE_TIER on the server: "flex" (default) or "off"
 * (also "default" / "auto" / "") to send nothing.
 *
 * A photo never fails because of this setting:
 *   - the model or account refuses the tier (HTTP 400 naming it): switched
 *     off for this server process, and the call is repeated without it;
 *   - flex has no capacity right now (HTTP 429), the slower answer timed
 *     out, or the attempt hit a server (5xx) or connection error: that one
 *     call is repeated at the normal tier, which keeps the SDK's usual retry.
 */
import type { OpenAIClient } from "./match";

export type BulkServiceTier = "flex";

/** The configured tier, or null to send none. Unknown values fall back to "flex". */
export function bulkServiceTier(env: NodeJS.ProcessEnv = process.env): BulkServiceTier | null {
  const value = (env.OPENAI_BULK_SERVICE_TIER ?? "flex").trim().toLowerCase();
  if (value === "" || value === "off" || value === "default" || value === "auto") return null;
  return "flex";
}

/**
 * Flex answers are slower: the time limit for a flex attempt (one try, no SDK
 * retry). A fallback call at the normal tier gets NORMAL_TIMEOUT_MS, as
 * before. Worst case per call 60 + 2 × 45 s, so a photo's three calls stay
 * well inside the pipeline's 10-minute stale-claim limit.
 */
export const FLEX_TIMEOUT_MS = 60_000;
export const NORMAL_TIMEOUT_MS = 45_000;

type ApiError = { status?: number; message?: string; param?: string; name?: string; code?: string } | null;

/** The API refused the call because of the service_tier option itself. */
export function isServiceTierRejected(err: unknown): boolean {
  const e = err as ApiError;
  if (!e || e.status !== 400) return false;
  return e.param === "service_tier" || /service[_ ]tier|flex/i.test(String(e.message ?? ""));
}

/**
 * Worth one try at the normal tier: flex had no capacity (429, not quota),
 * was too slow, or hit a server or connection error. The flex attempt runs
 * without the SDK's own retry, so these must fall back rather than fail.
 */
export function isFlexUnavailable(err: unknown): boolean {
  const e = err as ApiError;
  if (!e) return false;
  if (e.status === 429) return !/quota|billing|credit/i.test(String(e.message ?? ""));
  if (typeof e.status === "number" && e.status >= 500) return true;
  if (e.name === "APIConnectionTimeoutError" || e.name === "APIConnectionError") return true;
  return e.status === undefined && /timed? ?out|connection|network|ECONNRESET|socket/i.test(String(e.message ?? ""));
}

let rejected = false;

/** For tests: forget that the tier was refused. */
export function resetBulkServiceTierForTests() {
  rejected = false;
}

/**
 * The same client, with chat.completions.create sending the configured tier
 * and falling back as described above. Everything else passes through.
 */
export function withBulkServiceTier(client: OpenAIClient, env: NodeJS.ProcessEnv = process.env): OpenAIClient {
  if (!bulkServiceTier(env)) return client;
  const create = client.chat.completions.create.bind(client.chat.completions) as (body: object, opts?: object) => Promise<unknown>;
  const tiered = async (body: object, opts?: object) => {
    const normal = { timeout: NORMAL_TIMEOUT_MS, ...(opts ?? {}) };
    const tier = rejected ? null : bulkServiceTier(env);
    if (!tier) return create(body, normal);
    try {
      return await create({ ...body, service_tier: tier }, { ...(opts ?? {}), timeout: FLEX_TIMEOUT_MS, maxRetries: 0 });
    } catch (err) {
      if (isServiceTierRejected(err)) {
        rejected = true;
        console.warn("[bulk-images] OpenAI refused the flex service tier; continuing at the normal tier");
        return create(body, normal);
      }
      if (isFlexUnavailable(err)) {
        console.warn("[bulk-images] flex tier unavailable or slow for this call; retrying at the normal tier");
        return create(body, normal);
      }
      throw err;
    }
  };
  // Proxies, not copies: the SDK's objects keep their methods on prototypes.
  const completions = new Proxy(client.chat.completions, {
    get: (target, prop, receiver) => (prop === "create" ? tiered : Reflect.get(target, prop, receiver)),
  });
  const chat = new Proxy(client.chat, {
    get: (target, prop, receiver) => (prop === "completions" ? completions : Reflect.get(target, prop, receiver)),
  });
  return new Proxy(client, {
    get: (target, prop, receiver) => (prop === "chat" ? chat : Reflect.get(target, prop, receiver)),
  });
}
