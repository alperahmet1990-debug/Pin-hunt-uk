/**
 * Retrying temporary Storage / database failures in the bulk matcher.
 *
 * Staging's first live seller batch failed clean-ups and publishes with
 * "Too many connections issued to the database" (Supabase Storage's
 * connection pool) — temporary, and gone a moment later. Only the
 * Storage/PostgREST operations around a step are retried, never a paid call
 * (Pixian, OpenAI), so a retry costs nothing.
 */

/** Errors that go away by themselves: connection pools, timeouts, gateways, rate limits. */
const TRANSIENT = /too many connections|remaining connection slots|connection (?:terminated|reset|refused)|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang ?up|fetch failed|network ?error|timed? ?out|timeout|statement timeout|\b(?:429|502|503|504)\b|bad gateway|service unavailable|gateway time-?out|temporarily unavailable/i;

export function isTransientError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : typeof err === "object" && err ? JSON.stringify(err) : String(err);
  return TRANSIENT.test(msg);
}

export interface RetryOptions {
  /** Retries after the first try (default 3, so up to 4 tries). */
  retries?: number;
  /** First wait in ms; doubles each time, with jitter (default 600). */
  baseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  /** Called before each retry (for logs). */
  onRetry?: (err: unknown, attempt: number) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.());

/** Run `fn`; on a temporary error, wait and try again. Other errors are thrown at once. */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const retries = opts.retries ?? 3;
  const base = opts.baseMs ?? 600;
  const sleep = opts.sleep ?? defaultSleep;
  const random = opts.random ?? Math.random;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retries || !isTransientError(err)) throw err;
      opts.onRetry?.(err, attempt + 1);
      await sleep(Math.round(base * 2 ** attempt * (0.75 + random() * 0.5)));
    }
  }
}

/** Unwrap a supabase-js `{ data, error }` result, throwing its error (so withRetry can see it). */
export function unwrap<T>(res: { data: T; error: { message?: string } | null }, what: string): T {
  if (res.error) throw new Error(`${what}: ${res.error.message ?? "error"}`);
  return res.data;
}

export const logRetry = (where: string) => (err: unknown, attempt: number) =>
  console.warn(`[bulk-images] ${where}: temporary error, retry ${attempt} (${err instanceof Error ? err.message.slice(0, 160) : String(err)})`);
