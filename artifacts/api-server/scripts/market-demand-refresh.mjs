/**
 * Demand-led asking refresh (planner: src/services/market/refresh/demand.ts).
 * OFF by default. Run by the maintainer; agents may run dry runs.
 *
 *   dry run (default)  reads demand signals (user_pins statuses, collector
 *                      price requests, stored asking rows, sold bands), plans
 *                      the asking searches and prices them through the market
 *                      refresh's own dry run: prints the plan and the
 *                      worst-case credits. No provider call, nothing written.
 *   --apply            needs MARKET_DEMAND_REFRESH_ENABLED=true and passes the
 *                      market refresh's --apply checks for the whole plan
 *                      (SOLDGRAPH_ENABLED kill switch and key, monthly budget,
 *                      --confirm-credits = total worst case, market_sources
 *                      enabled, MARKET_SOURCES_ENABLED_ACTIVE, ingest controls).
 *
 * Usage (from artifacts/api-server, Node 22.18+):
 *   node --env-file=.env.staging scripts/market-demand-refresh.mjs --dry-run --sources soldgraph:ebay_gb_active,soldgraph:vinted_gb_active
 *   MARKET_DEMAND_REFRESH_ENABLED=true SOLDGRAPH_ENABLED=true MARKET_SOURCES_ENABLED_ACTIVE=… \
 *     node --env-file=.env.staging scripts/market-demand-refresh.mjs --sources … --apply --confirm-credits N
 *   Flags: --sources a,b (else MARKET_DEMAND_REFRESH_SOURCES), --max N (searches, default 50),
 *          --production <ref> (production guard; --apply there also asks for the ref).
 *
 * See scripts/MARKET-REFRESH.md.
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
  opts = core.parseDemandArgs(process.argv.slice(2));
} catch (err) {
  fail(`${err.message}\nSee scripts/market-demand-refresh.mjs for usage.`);
}

const target = opts.production ? await requireProduction(process.env, opts.production) : await requireStaging();
const { createClient } = await import("@supabase/supabase-js");
const db = createClient(target.url, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

try {
  if (opts.production && opts.apply) {
    await core.executeDemandCli({ ...opts, apply: false, confirmCredits: null }, { db, env: process.env, print });
    await confirmWrite(target.ref, "run the demand-led asking refresh with --apply");
  }
  process.exitCode = await core.executeDemandCli(opts, { db, env: process.env, print });
} catch (err) {
  fail(`demand refresh failed: ${err instanceof Error ? err.message : "unknown error"}`);
}
