/**
 * Re-match stored listings after a matcher change (#851). Runs today's
 * matchListing v2 on every accepted market_listings row (or those of the given
 * pins), prints which rows it now rejects and each affected pin's Fair value
 * before and after. Makes no provider calls and spends no credits.
 *
 * A dry run without --apply. --apply marks those rows rejected and
 * recalculates the affected pins' valuations. It never accepts a row that
 * was rejected. Staging by default (staging guard); --production <ref>
 * targets production through lib/production-guard.mjs, and --apply there
 * also asks for the production ref to be typed. Agents may run the dry run;
 * --apply against production is the maintainer's.
 *
 * Usage (from artifacts/api-server, Node 22.18+):
 *   node --env-file=.env.staging scripts/market-rematch.mjs
 *   node --env-file=.env.staging scripts/market-rematch.mjs --pinhunt-ids PHUK-10005856,PHUK-10002456
 *   node --env-file=.env.production scripts/market-rematch.mjs --production <production-ref>
 *   MARKET_VALUATION_V2_ENABLED=true node --env-file=.env.production scripts/market-rematch.mjs --production <production-ref> --apply
 *
 * Output: counts, reasons, pin ids, pin names and values. Never listing
 * titles, links or seller data.
 */
import fs from "node:fs";
import { requireStaging } from "./lib/staging-guard.mjs";
import { confirmWrite, requireProduction } from "./lib/production-guard.mjs";
import { REMATCH_ENTRY, loadMarketRefresh } from "./lib/market-refresh-loader.mjs";

const SECRETS = [process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.SOLDGRAPH_API_KEY].filter(Boolean);
const redact = (text) => SECRETS.reduce((t, s) => t.split(s).join("[redacted]"), String(text));
const print = (line) => console.log(redact(line));
const fail = (msg) => {
  console.error(redact(msg));
  process.exit(1);
};

const core = await loadMarketRefresh(REMATCH_ENTRY);

// Arguments are checked before anything connects.
let opts;
try {
  opts = core.parseRematchArgs(process.argv.slice(2), (p) => fs.readFileSync(p, "utf8"));
} catch (err) {
  fail(`${err.message}\nUsage: see the header of scripts/market-rematch.mjs.`);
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
    // Show the dry run first, then ask before writing.
    await core.executeRematchCli({ ...opts, apply: false }, { db, env: process.env, print });
    await confirmWrite(target.ref, "mark the listings above rejected and recalculate those pins' values");
  }
  process.exitCode = await core.executeRematchCli(opts, { db, env: process.env, print });
} catch (err) {
  fail(`rematch failed: ${err instanceof Error ? err.message : "unknown error"}`);
}
