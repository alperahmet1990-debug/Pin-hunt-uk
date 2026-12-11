/**
 * Every script that can write to a Supabase database must call the staging
 * guard before connecting. This fails when a new or edited script doesn't.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const DIRS = ["artifacts/api-server/scripts", "scripts"];
// Read-only with the service role (reports only, no writes).
const READ_ONLY = new Set(["artifacts/api-server/scripts/dryrun-collectible-pintrader.mjs"]);
// The staging-db tool runs its own guard (assertStagingTarget + per-project connections).
const OWN_GUARD = new Set(["artifacts/api-server/scripts/staging-db.mjs"]);
// Their database access lives in bundled service code (src/services/market/refresh
// and market/leads), so the pattern check can't see it: always require the guard
// (#409, #415; the leads set probe records provider usage through the Soldgraph client).
const ALWAYS_GUARDED = new Set([
  "artifacts/api-server/scripts/market-refresh.mjs",
  // Demand-led asking refresh: --apply runs market-refresh's runRefresh (same blockers).
  "artifacts/api-server/scripts/market-demand-refresh.mjs",
  "artifacts/api-server/scripts/market-usage.mjs",
  "artifacts/api-server/scripts/marketplace-leads.mjs",
  "artifacts/api-server/scripts/market-price-batch.mjs",
  "artifacts/api-server/scripts/bulk-images-process.mjs",
  // Re-match stored listings after a matcher change (#851); --apply also needs a typed confirmation.
  "artifacts/api-server/scripts/market-rematch.mjs",
  // Clean and publish matcher photos without the API; --apply in production also needs a typed confirmation.
  "artifacts/api-server/scripts/bulk-images-publish.mjs",
  // Replaces promoted matcher photos with re-cleaned, cropped ones; --apply needs a typed confirmation.
  "artifacts/api-server/scripts/bulk-images-recrop.mjs",
]);
// The only scripts allowed to write to production, each behind
// lib/production-guard.mjs and only on an explicit --production flag.
const PRODUCTION_ALLOWED = new Set([
  "artifacts/api-server/scripts/market-price-batch.mjs",
  // eBay live listings and Soldgraph refresh (#856); --apply in production also needs a typed confirmation.
  "artifacts/api-server/scripts/market-refresh.mjs",
  // Demand-led asking refresh (off by default): the same refresh, MARKET_DEMAND_REFRESH_ENABLED, and a typed confirmation for --apply in production.
  "artifacts/api-server/scripts/market-demand-refresh.mjs",
  // Re-match stored listings after a matcher change (#851); --apply also needs a typed confirmation.
  "artifacts/api-server/scripts/market-rematch.mjs",
  // Collectible PinTrader photos exist only in production; publish/revert also need a typed confirmation.
  "artifacts/api-server/scripts/clean-catalogue-images.mjs",
  // Promoted seller photos wait in production's matcher with no API to publish them; --apply needs a typed confirmation.
  "artifacts/api-server/scripts/bulk-images-publish.mjs",  // Promoted photos published before the pin box was carried across: replaced with cropped ones; --apply needs a typed confirmation.
  "artifacts/api-server/scripts/bulk-images-recrop.mjs",
]);
// Production-only entry points (no staging mode): they identify the target and
// check the database's own production marker before any write, and confirm each
// write (docs/catalogue-sync/PRODUCTION-CATALOGUE-RESET.md, PINANDPOP.md).
const PRODUCTION_ONLY = new Set(["artifacts/api-server/scripts/import-pinandpop-production.mjs"]);
// Staging → production promotion (#823): reads staging only after requireStaging
// (export), and writes production only after the production target, the
// database marker and a typed confirmation (import), never with supabase-js.
const PROMOTE = new Set(["artifacts/api-server/scripts/promote-seller-matches.mjs"]);
// Guarded production SQL files, applied by the maintainer (MAINTAINER-AUTOMATION.md):
// settings checked before any request, the database's own marker read before
// anything is applied, and one typed confirmation before the first file.
const PRODUCTION_SQL = new Set(["artifacts/api-server/scripts/apply-production-sql.mjs"]);

const WRITES = /\.(insert|upsert|update|delete|upload|remove|rpc)\(|auth\.admin\.|\b(INSERT|UPDATE|DELETE)\b|\\copy/;
// Connects itself: a Supabase client or a spawned psql (comments don't count).
const CONNECTS = /createClient\(|spawn(Sync)?\(\s*["']psql/;

function scripts() {
  return DIRS.flatMap((dir) =>
    fs.readdirSync(path.join(ROOT, dir))
      .filter((f) => /\.(mjs|ts|sql)$/.test(f) && !f.includes(".test.") && !f.endsWith(".d.mts"))
      .map((f) => `${dir}/${f}`));
}

describe("staging guard coverage", () => {
  const files = scripts();

  it("finds the scripts", () => {
    expect(files).toContain("artifacts/api-server/scripts/import-collectible-pintrader.mjs");
    expect(files).toContain("scripts/bulk-import.sql");
  });

  for (const file of files) {
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    const writes = file.endsWith(".sql") ? /\b(insert|update|delete)\b/i.test(src) : WRITES.test(src) && CONNECTS.test(src);
    if ((!writes && !ALWAYS_GUARDED.has(file)) || READ_ONLY.has(file) || OWN_GUARD.has(file)) continue;

    it(`${file} checks it's on staging before writing`, () => {
      if (file.endsWith(".sql")) {
        expect(src.indexOf("pinhunt-staging-marker")).toBeGreaterThan(-1);
        // psql must stop on the guard's exception rather than carry on.
        expect(src.indexOf("\\set ON_ERROR_STOP on")).toBe(0);
        expect(src.indexOf("pinhunt-staging-marker")).toBeLessThan(src.search(/^\s*(insert|update|delete|\\copy)/im));
        return;
      }
      const guard = src.search(/await requireStaging\(/);
      const client = src.search(/createClient\(/);
      expect(guard).toBeGreaterThan(-1);
      expect(client === -1 || guard < client).toBe(true);
    });
  }

  it("finds the market refresh, leads and price batch scripts (#409, #415, #620)", () => {
    for (const file of ALWAYS_GUARDED) expect(files).toContain(file);
  });

  it("only allow-listed scripts use the production guard, and they check it before connecting", () => {
    for (const file of files) {
      const src = fs.readFileSync(path.join(ROOT, file), "utf8");
      const usesProd = /production-guard\.mjs|requireProduction\(/.test(src);
      if (PROMOTE.has(file)) {
        const staging = src.search(/await requireStaging\(/);
        const stagingClient = src.search(/createClient\(target\.url/);
        const target = src.search(/assertProductionTarget\(env, /);
        const client = src.search(/createRestClient\(env\./);
        const marker = src.search(/await assertProductionMarker\(db\)/);
        const firstWrite = src.search(/await confirm\(ref, /);
        const prodWrite = src.search(/await runImport\(/);
        expect(staging).toBeGreaterThan(-1);
        expect(staging).toBeLessThan(stagingClient);
        expect(src.match(/createClient\(/g)).toHaveLength(1); // the staging export's client only
        expect(target).toBeGreaterThan(-1);
        expect(target).toBeLessThan(client);
        expect(marker).toBeGreaterThan(client);
        expect(marker).toBeLessThan(firstWrite);
        expect(firstWrite).toBeLessThan(prodWrite);
        continue;
      }
      if (PRODUCTION_SQL.has(file)) {
        const target = src.search(/assertProductionTarget\(env, opts\.production\)/);
        const check = src.search(/await checkTarget\(deps\)/);
        const confirm = src.search(/await confirm\(ref, /);
        const apply = src.search(/await applyAll\(/);
        expect(target).toBeGreaterThan(-1);
        expect(target).toBeLessThan(check);
        expect(check).toBeLessThan(confirm);
        expect(confirm).toBeLessThan(apply);
        expect(src).not.toMatch(/createClient\(/);
        continue;
      }
      if (PRODUCTION_ONLY.has(file)) {
        const target = src.search(/assertProductionTarget\(env, /);
        const client = src.search(/createRestClient\(env\./);
        const marker = src.search(/await assertProductionMarker\(db\)/);
        const firstWrite = src.search(/await confirm\(ref, /);
        expect(target).toBeGreaterThan(-1);
        expect(target).toBeLessThan(client);
        expect(marker).toBeGreaterThan(client);
        expect(marker).toBeLessThan(firstWrite);
        expect(src).not.toMatch(/createClient\(/);
        continue;
      }
      if (!PRODUCTION_ALLOWED.has(file)) {
        expect(usesProd, `${file} must not use the production guard`).toBe(false);
        continue;
      }
      const prodGuard = src.search(/await requireProduction\(/);
      const stagingGuard = src.search(/await requireStaging\(/);
      const client = src.search(/createClient\(/);
      // Production only behind the flag; staging otherwise; both before any client.
      expect(src).toMatch(/opts\.production \? await requireProduction\(process\.env, opts\.production\) : await requireStaging\(\)/);
      expect(prodGuard).toBeGreaterThan(-1);
      expect(stagingGuard).toBeGreaterThan(-1);
      expect(prodGuard).toBeLessThan(client);
      expect(stagingGuard).toBeLessThan(client);
    }
  });

  it("read-only exceptions really don't write", () => {
    for (const file of READ_ONLY) {
      expect(fs.readFileSync(path.join(ROOT, file), "utf8")).not.toMatch(/\.(insert|upsert|delete|upload|remove|rpc)\(|\.from\([^)]*\)\s*\.update\(/);
    }
  });
});
