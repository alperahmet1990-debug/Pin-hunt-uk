/**
 * The rules every contributed pin photo must pass before it is stored, in one
 * place (#923 security review): the per-account daily photo cap (#916, fails
 * closed), the pin must exist, and one pending photo per pin per collector.
 *
 * Used by POST /pin-images/contribute (routes/contribute-pin-image.ts) and by
 * a collector board's "Send this photo" (services/boardScan/collector.ts), so
 * the two paths can't drift. The rights tick is checked by each caller (its
 * request shapes differ), and the database enforces the recorded consent on
 * every pending row (migration 108).
 */
import { createSupabasePinRepository, createSupabaseUserRepository } from "@workspace/pin-repository";
import { dailyLimit, withinPhotoCap } from "./usage-caps";

export interface ContributionBlock {
  status: 404 | 409 | 429;
  error: string;
  code: "daily_photo_cap" | "pin_not_found" | "already_pending";
}

/**
 * Null when `userId` may contribute a photo of `pinId` (a pinhunt id) now,
 * otherwise why not. Needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.
 */
export async function contributionBlock(userId: string, pinId: string): Promise<ContributionBlock | null> {
  if (!(await withinPhotoCap(userId))) {
    return {
      status: 429,
      error: `You've sent ${dailyLimit("photo")} photos today, the most for one day. You can send more tomorrow.`,
      code: "daily_photo_cap",
    };
  }
  const url = process.env.SUPABASE_URL!;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  if (!(await createSupabasePinRepository(url, key).getPinByPinhuntId(pinId))) {
    return { status: 404, error: "We couldn't find that pin.", code: "pin_not_found" };
  }
  if (await createSupabaseUserRepository(url, key).hasPendingContributedImage(userId, pinId)) {
    return {
      status: 409,
      error: "You've already sent a photo of this pin — it's waiting for review.",
      code: "already_pending",
    };
  }
  return null;
}

/**
 * Runs `fn` for one key at a time in this server process: a second call with
 * the same key waits for the first to finish. Used so one collector's
 * parallel requests can't all pass a check-then-insert rule together.
 */
export function createKeyedLock() {
  const tails = new Map<string, Promise<unknown>>();
  return async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = tails.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    tails.set(key, tail);
    try {
      return await run;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}
