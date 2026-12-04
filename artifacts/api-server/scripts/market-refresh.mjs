/**
 * Market refresh (#409): Soldgraph sold listings and, since #856, eBay live
 * listings (ebay_browse:ebay_gb_active / ebay_us_active, free). Run by the
 * maintainer on their own machine. Staging by default; --production <ref>
 * targets production through lib/production-guard.mjs, and --apply there
 * also asks for the ref to be typed. Agents may run dry runs; --apply against
 * production is the maintainer's.
 *
 *   refresh (default)  plan, then (with --apply) search, store and revalue
 *   probe              exactly one search; prints field names only
 *   purge              delete expired market_listings rows of sources with an
 *                      age limit (never Soldgraph rows: no age-based expiry)
 *
 * Every command is a dry run without --apply. --apply on refresh and probe
 * also needs --confirm-credits equal to the worst case the dry run printed.
 *
 * Usage (from artifacts/api-server, Node 22.18+):
 *   node --env-file=.env.staging scripts/market-refresh.mjs --pinhunt-ids PHUK-00000001,PHUK-00000002 --sources soldgraph:ebay_gb_sold
 *   node --env-file=.env.staging scripts/market-refresh.mjs --ids-file pilot-pins.txt --sources soldgraph:ebay_gb_sold,soldgraph:ebay_fr_sold
 *   SOLDGRAPH_ENABLED=true MARKET_VALUATION_V2_ENABLED=true node --env-file=.env.staging scripts/market-refresh.mjs ... --apply --confirm-credits N
 *   node --env-file=.env.staging scripts/market-refresh.mjs probe --pinhunt-id PHUK-00000001 --source soldgraph:ebay_gb_sold
 *   node --env-file=.env.staging scripts/market-refresh.mjs purge [--source soldgraph:ebay_gb_sold] [--apply]
 *
 * eBay live listings (no credits; up to 500 pins per run when only eBay sources are given):
 *   MARKET_VALUATION_V2_ENABLED=true node --env-file=.env.production scripts/market-refresh.mjs \
 *     --production <ref> --ids-file pins.txt --sources ebay_browse:ebay_gb_active,ebay_browse:ebay_us_active --apply --confirm-credits 0
 *
 * See scripts/MARKET-REFRESH.md for the full walkthrough.
 */
import { requireStaging } from "./lib/staging-guard.mjs";
import { confirmWrite, requireProduction } from "./lib/production-guard.mjs";
import { loadMarketRefresh } from "./lib/market-refresh-loader.mjs";

const SECRETS = [process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.SOLDGRAPH_API_KEY].filter(Boolean);
const redact = (text) => SECRETS.reduce((t, s) => t.split(s).join("[redacted]"), String(text));
const print = (line) => console.log(redact(line));
const fail = (msg) => {
  console.error(redact(msg));
  process.exit(1);
};

const core = await loadMarketRefresh();

// Arguments are checked before anything connects.
let opts;
try {
  opts = core.parseCliArgs(process.argv.slice(2));
} catch (err) {
  fail(`${err.message}\nSee scripts/MARKET-REFRESH.md for usage.`);
}

// A guard always runs before any client exists: staging by default, or
// production only when --production names the production project ref.
const target = opts.production ? await requireProduction(process.env, opts.production) : await requireStaging();
const { createClient } = await import("@supabase/supabase-js");
const db = createClient(target.url, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

try {
  if (opts.production && opts.apply) {
    // Show the plan first, then ask before anything is searched or written.
    await core.executeRefreshCli({ ...opts, apply: false, confirmCredits: null }, { db, env: process.env, print });
    await confirmWrite(target.ref, `run ${opts.command} with --apply`);
  }
  process.exitCode = await core.executeRefreshCli(opts, { db, env: process.env, print });
} catch (err) {
  fail(`${opts.command} failed: ${err instanceof Error ? err.message : "unknown error"}`);
}
