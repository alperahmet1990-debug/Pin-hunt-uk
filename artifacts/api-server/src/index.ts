import app from "./app";
import { logger } from "./lib/logger";
import { recoverOrphanedImportBatches } from "./routes/catalogue-import";
import { startDraftCleanup } from "./services/contributed-drafts-cleanup";
import { startCollectorRetention } from "./services/boardScan/collector";
import { startRetentionPurge } from "./services/retention-purge";
import { startPushWorker, supabasePushStore } from "./services/push/outbox";
import { startAdminAlerts, supabaseAdminAlertStore } from "./services/push/adminAlerts";
import { onBoardFinished } from "./services/boardScan/pipeline";
import { createClient } from "@supabase/supabase-js";
import { startAutoResume } from "./services/pictureIndex/indexer";
import { pictureIndexConfigured } from "./services/pictureIndex/vertex";
import { limitSharpMemory } from "./lib/sharp-memory";

limitSharpMemory();

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");

  // Recover import batches orphaned by a previous restart/crash
  void recoverOrphanedImportBatches().catch((err) => {
    logger.error({ err }, "Import batch recovery failed");
  });

  // Delete contribution previews nobody submitted, after 24 hours.
  startDraftCleanup(logger);

  // Delete collectors' board scans after 30 days (#923); sent-in crops are kept.
  startCollectorRetention(logger);

  // Retention periods after account deletion (#1158–#1160, migration 125).
  // Off unless RETENTION_PURGE_ENABLED=true.
  startRetentionPurge(logger);

  // Push notifications (#34): send what migration 114 queues. Off unless
  // PUSH_NOTIFICATIONS_ENABLED=true (and needs the service role).
  if (process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    startPushWorker(logger, () => supabasePushStore(createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)));
    // Admin pushes (#930): a dropped batch of boards matched; the review queue over 25.
    const alerts = startAdminAlerts(logger, () => supabaseAdminAlertStore(createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)));
    onBoardFinished(alerts.onBoardFinished);
  }

  // Picture index: carry on an unfinished build after a restart, and top up daily
  // (only with PICTURE_INDEX_AUTO_RESUME=true).
  startAutoResume(logger, { configured: () => pictureIndexConfigured() });
});
