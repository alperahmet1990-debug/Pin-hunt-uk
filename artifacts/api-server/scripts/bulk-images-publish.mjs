/**
 * Clean and publish confirmed Bulk Image Matcher photos without the admin
 * API: what "open the batch, then Publish" does in Admin, for a project with
 * no API server running (production today). Built for the batches
 * promote-seller-matches.mjs makes ("<seller> · promoted from staging ...").
 *
 *   clean    confirmed → cleaned with live Pixian (daily cap BULK_CLEAN_DAILY_LIMIT)
 *   publish  cleaned → published: PinHunt watermark, the pin's catalogue photo,
 *            a pin_images row with the seller credit
 * Never matches, never confirms a match, never replaces a pin's existing photo.
 *
 * --apply is refused while bulk publishing is paused (the default since
 * 9 Dec 2026): it needs BULK_AUTOMATION_ENABLED=true in the settings file.
 *
 * Dry run without --apply (reads only; agents may run it). Staging by default
 * (staging guard); --production <ref> targets production through
 * lib/production-guard.mjs, and --apply there also asks for the ref to be
 * typed. --apply against production is the maintainer's.
 *
 * Usage (from artifacts/api-server, Node 22.18+):
 *   node --env-file=.env.production scripts/bulk-images-publish.mjs --production <ref>
 *   node --env-file=.env.production scripts/bulk-images-publish.mjs --production <ref> --apply --published-by <admin profile id>
 *   ... --batch <id>[,<id>]   only these batches (default: every "promoted from staging" batch)
 *   ... --no-clean            publish photos already cleaned; no Pixian calls
 *
 * Output: batch titles, counts and PinHunt ids only.
 */
import { requireStaging } from "./lib/staging-guard.mjs";
import { confirmWrite, requireProduction } from "./lib/production-guard.mjs";
import { BULK_PUBLISH_ENTRY, loadMarketRefresh } from "./lib/market-refresh-loader.mjs";

const SECRETS = [process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.PIXIAN_API_SECRET].filter(Boolean);
const redact = (text) => SECRETS.reduce((t, s) => t.split(s).join("[redacted]"), String(text));
const print = (line) => console.log(redact(line));
const fail = (msg) => {
  console.error(redact(msg));
  process.exit(1);
};

const core = await loadMarketRefresh(BULK_PUBLISH_ENTRY);

// Arguments are checked before anything connects.
let opts;
try {
  opts = core.parsePublishArgs(process.argv.slice(2));
} catch (err) {
  fail(`${err.message}\nUsage: see the header of scripts/bulk-images-publish.mjs.`);
}
// Paused with the matcher's Publish all (services/bulkImages/automation.ts): dry runs still work.
if (opts.apply && process.env.BULK_AUTOMATION_ENABLED !== "true") {
  fail("Bulk publishing is paused while seller additions are reviewed (9 Dec 2026). Publish photos one at a time in Admin, or set BULK_AUTOMATION_ENABLED=true in the settings file to lift the pause.");
}

// A guard always runs before any client exists: staging by default, or
// production only when --production names the production project ref.
const target = opts.production ? await requireProduction(process.env, opts.production) : await requireStaging();
const { createClient } = await import("@supabase/supabase-js");
const db = createClient(target.url, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const pinRepo = core.createSupabasePinRepository(target.url, process.env.SUPABASE_SERVICE_ROLE_KEY);

try {
  if (opts.production && opts.apply) {
    // Show the plan first, then ask before writing.
    await core.executePublishCli({ ...opts, apply: false }, { db, pinRepo, env: process.env, print });
    await confirmWrite(target.ref, "clean (Pixian, paid) and publish the photos above");
  }
  process.exitCode = await core.executePublishCli(opts, { db, pinRepo, env: process.env, print });
} catch (err) {
  fail(`publish failed: ${err instanceof Error ? err.message : "unknown error"}`);
}
