/**
 * Bulk Image Matcher — the pause on bulk confirming and publishing.
 *
 * On 9 Dec 2026 the maintainer paused the automatic paths that put seller
 * photos on pin pages without a person looking at each one:
 *   - Auto-confirm (POST /batches/:id/auto-confirm with apply)
 *   - Confirm all confident (POST /batches/:id/confirm-confident)
 *   - Publish all (POST /batches/:id/publish-all)
 *   - scripts/bulk-images-publish.mjs --apply and
 *     scripts/promote-seller-matches.mjs import --apply
 * Paused is the default: they only work again when BULK_AUTOMATION_ENABLED=true.
 * Confirming and publishing one photo at a time is never paused.
 */

export const AUTOMATION_PAUSED_CODE = "automation_paused";

export const AUTOMATION_PAUSED_MESSAGE =
  "Bulk confirming and publishing are paused while seller additions are reviewed. " +
  "Confirm and publish photos one at a time instead.";

/** True unless BULK_AUTOMATION_ENABLED is exactly "true". */
export function bulkAutomationPaused(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.BULK_AUTOMATION_ENABLED !== "true";
}
