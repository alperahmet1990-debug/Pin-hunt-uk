/**
 * Which price features is the deployed API serving? (#706 / PRICE-03 #707)
 *
 * Read-only: it makes the same requests the app makes, without signing in
 * unless you give a token, so nothing is searched, paid for or written. It
 * never prints the token.
 *
 * Usage (from artifacts/api-server):
 *   node scripts/check-price-setup.mjs --api https://YOUR-API-HOST/api [--pin PHUK-00000001]
 *   PINHUNT_TOKEN=... node scripts/check-price-setup.mjs --api https://YOUR-API-HOST/api
 *
 * PINHUNT_TOKEN is optional: a signed-in user's access token. With it the
 * check also reports the published markets and whether Soldgraph is on.
 * Database-side items (migration 079, budget row) are printed as SQL to run
 * in the Supabase SQL editor.
 */
import { DATABASE_CHECK_SQL, interpretPriceSetup, probePriceSetup } from "./lib/price-setup-check.mjs";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const api = arg("--api") ?? process.env.PINHUNT_API_BASE_URL;
if (!api) {
  console.error("Give the API base URL: --api https://YOUR-API-HOST/api");
  process.exit(1);
}
const token = process.env.PINHUNT_TOKEN || null;

let probe;
try {
  probe = await probePriceSetup({ api, pinId: arg("--pin") ?? "PHUK-00000001", token });
} catch (err) {
  console.error(err instanceof Error ? err.message : "check failed");
  process.exit(1);
}

const MARK = { ok: "✓", off: "✗", warn: "!", unknown: "?" };
console.log(`Price features on ${api}\n`);
for (const [state, text] of interpretPriceSetup(probe)) {
  console.log(`  ${MARK[state]} ${text.split(token ?? "\u0000").join("[redacted]")}`);
}
console.log("\nAlso check in the database (sold prices need all three):\n");
console.log(DATABASE_CHECK_SQL);
console.log("\nSwitch-on order and the pilot: scripts/PRICE-REQUEST.md and docs/market-data/RIGHTS.md §3.");
