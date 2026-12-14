/**
 * Retention purge (#1158, #1159, #1160): applies the periods decided in the
 * launch legal review, through run_retention_purge() (migration 128):
 *
 *   - messages from deleted accounts read "Message deleted" after 90 days;
 *   - minimal trade records kept for the other collector go after 12 months;
 *   - reports involving a deleted account go after 12 months;
 *   - moderation holds go when they expire (12 months);
 *   - scan and photo clean-up records go after 90 days (#1161, migration 129);
 *   - account deletion records go after 24 months (#1161, migration 129);
 *   - closed reports go 12 months after closure (migration 130).
 *
 * Server logs (30 days) and support email (24 months) are set outside the
 * database: docs/release/DATA-RETENTION.md.
 *
 * Off unless RETENTION_PURGE_ENABLED=true: turning it on deletes data, so it
 * is a separate decision from applying 128. It can also be run by hand in
 * the SQL editor: select public.run_retention_purge();
 *
 * Runs once at start-up, then daily. Each call works through at most 5000
 * rows of each kind, and the next run carries on, so a backlog can't cause a
 * burst of writes. Idempotent, so overlapping instances are harmless. Logs
 * counts only.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export const RETENTION_PURGE_INTERVAL_MS = 24 * 60 * 60 * 1000;

export interface RetentionPurgeCounts {
  messages_cleared: number;
  /** Moderator-removed messages from deleted accounts, 12 months on. */
  removed_messages_cleared: number;
  moderation_events_removed: number;
  trades_removed: number;
  reports_removed: number;
  holds_removed: number;
  /** 0 until migration 129 is applied. */
  scan_records_removed: number;
  /** 0 until migration 129 is applied. */
  deletion_records_removed: number;
  /** 0 until migration 130 is applied. */
  closed_reports_removed: number;
  /** Reports the archive couldn't keep since the last run (130). Should be 0. */
  archive_failures: number;
}

export function retentionPurgeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.RETENTION_PURGE_ENABLED === "true";
}

const KEYS: (keyof RetentionPurgeCounts)[] = [
  "messages_cleared", "removed_messages_cleared", "moderation_events_removed",
  "trades_removed", "reports_removed", "holds_removed",
  "scan_records_removed", "deletion_records_removed", "closed_reports_removed", "archive_failures",
];

/** A run longer than this is abandoned (the database finishes or rolls back on its own). */
export const RETENTION_PURGE_TIMEOUT_MS = 10 * 60 * 1000;

/** One purge call. Returns null when the function isn't there yet (128 not applied). */
export async function runRetentionPurge(db: SupabaseClient, timeoutMs: number = RETENTION_PURGE_TIMEOUT_MS): Promise<RetentionPurgeCounts | null> {
  // Give up after RETENTION_PURGE_TIMEOUT_MS so a slow run can't hold the
  // daily lock; it runs again tomorrow and picks up where it stopped.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("run_retention_purge failed (timeout)")), timeoutMs);
  });
  const { data, error } = await Promise.race([db.rpc("run_retention_purge"), timeout]).finally(() => clearTimeout(timer));
  if (error) {
    if ((error as { code?: string }).code === "PGRST202") return null;
    throw new Error(`run_retention_purge failed (${(error as { code?: string }).code ?? "unknown"})`);
  }
  const row = (data ?? {}) as Record<string, unknown>;
  const counts = {} as RetentionPurgeCounts;
  for (const k of KEYS) counts[k] = Number(row[k] ?? 0) || 0;
  return counts;
}

export function startRetentionPurge(
  log: { info: (obj: object, msg: string) => void; error: (obj: object, msg: string) => void },
  intervalMs: number = RETENTION_PURGE_INTERVAL_MS,
  env: NodeJS.ProcessEnv = process.env,
  makeClient: (url: string, key: string) => SupabaseClient = createClient,
): () => void {
  if (!retentionPurgeEnabled(env)) return () => {};
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return () => {};
  const db = makeClient(url, key);
  let running = false;
  let missingLogged = false;
  const run = async () => {
    if (running) return; // never overlap within this process
    running = true;
    try {
      const counts = await runRetentionPurge(db);
      if (counts === null) {
        if (!missingLogged) log.info({}, "Retention purge: run_retention_purge is not available yet (migration 128)");
        missingLogged = true;
      } else if (KEYS.some(k => counts[k] > 0)) {
        log.info(counts, "Retention purge");
      }
    } catch (err) {
      // Never let the purge take the server down; it runs again tomorrow.
      // Only the Postgres error code: never row contents.
      const code = err instanceof Error ? (/\(([^)]*)\)$/.exec(err.message)?.[1] ?? "unknown") : "unknown";
      log.error({ code }, "Retention purge failed");
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
