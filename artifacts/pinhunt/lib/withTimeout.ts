/**
 * Start-up checks (the stored session, the profile) wait on Supabase. When
 * it doesn't answer, the app must not sit on an empty screen forever (#892),
 * so each check gets this long before the app says it can't reach PinHunt.
 */
export const STARTUP_TIMEOUT_MS = 10_000;

export class TimeoutError extends Error {
  constructor(ms: number) {
    super(`No answer after ${ms} ms`);
    this.name = 'TimeoutError';
  }
}

/**
 * Settles like `promise`, or rejects with a TimeoutError after `ms`. The
 * original request is not cancelled: a caller that still wants a late answer
 * can keep listening to `promise` itself.
 */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimeoutError(ms)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
