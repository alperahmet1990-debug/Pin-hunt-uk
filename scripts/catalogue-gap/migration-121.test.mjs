// Static checks of migration 121 (valuation provenance + Soldgraph eBay
// active sources). No database: reads the SQL files only.
//   node --test scripts/catalogue-gap/migration-121.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { SOURCES, OUT_DIR, productionCopy, STAGING_GUARD, PRODUCTION_GUARD } from "./build-production-migrations.mjs";

const NAME = "121_valuation_provenance_and_soldgraph_active.sql";
const root = new URL("../../", import.meta.url);
const sql = fs.readFileSync(new URL(`supabase/migrations/${NAME}`, root), "utf8");
// Statements only: comment lines (incl. the ROLLBACK block) removed.
const code = sql.split("\n").filter(l => !l.trim().startsWith("--")).join("\n");

test("121 is in the builder and its production copy is up to date", () => {
  assert.ok(SOURCES.includes(NAME));
  const committed = fs.readFileSync(new URL(OUT_DIR + NAME.replace(/\.sql$/, ".PRODUCTION.sql"), root), "utf8");
  assert.equal(committed, productionCopy(NAME, sql));
  assert.ok(committed.includes(PRODUCTION_GUARD) && !committed.includes(STAGING_GUARD));
});

test("121 is additive only: no drop, delete, update or truncate outside comments", () => {
  assert.doesNotMatch(code, /\b(drop|delete|truncate)\b/i);
  assert.doesNotMatch(code, /\bupdate\s+\w+\s+set\b/i);
  assert.doesNotMatch(code, /do update/i);
  assert.match(code, /on conflict \(id\) do nothing/);
});

test("121 adds the same six nullable columns to both tables", () => {
  for (const table of ["market_valuations", "market_valuation_history"]) {
    const block = code.slice(code.indexOf(`alter table ${table}\n`), code.indexOf(";", code.indexOf(`alter table ${table}\n`)));
    for (const col of ["basis", "n_supporting", "offer_discount", "discount_policy", "evidence_sources", "evidence_refreshed_at"]) {
      assert.match(block, new RegExp(`add column if not exists ${col} `), `${table}.${col}`);
    }
    assert.doesNotMatch(block, /not null/);
  }
});

test("121 seeds the Soldgraph eBay active sources disabled with 30-day retention", () => {
  for (const [id, market, currency] of [["gb", "UK", "GBP"], ["us", "US", "USD"], ["fr", "FR", "EUR"]]) {
    assert.match(code, new RegExp(`\\('soldgraph:ebay_${id}_active', 'soldgraph', 'ebay', '${market}', '${currency}', 'active', false, 30\\)`));
  }
  assert.doesNotMatch(code, /'active', true/);
});

test("121 evidence_sources CHECK allows exactly the keys the API writes", () => {
  const keys = ["source_id", "marketplace", "market", "evidence_type", "count", "newest_observed_at"];
  for (const k of keys) assert.ok(code.includes(`@.key != "${k}"`), k);
  assert.equal((code.match(/@\.key != "/g) ?? []).length, keys.length * 2);
});
