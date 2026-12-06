// Migration 107 (Contribute pictures search: park, short letters, numbers),
// run in an in-memory Postgres (PGlite + pg_trgm) on top of 077 and 106,
// with a stand-in pins table and coverage view holding the searched columns.
//   node --test scripts/catalogue-gap/coverage-search-107.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");
const R077 = read("supabase/verify/106_rollback.sql");
const M106 = read("supabase/migrations/106_coverage_forgiving_search.sql");
const M107 = read("supabase/migrations/107_coverage_search_park_phrases.sql");
const R107 = read("supabase/verify/107_rollback.sql");

const WAVE = "WDW Hidden Disney Series";
// [number, title, collection, character, park]
const PINS = [
  [1, "Chip", `${WAVE} 2026 Wave A: Cupcakes`, "Chip", "Walt Disney World"],
  [2, "Figment (CHASER)", `${WAVE} 2026 Wave A: Cupcakes`, "Figment", "Walt Disney World"],
  [3, "Dale", `${WAVE} 2026 Wave B: Cupcakes`, "Dale", "Walt Disney World"],
  [4, "Pluto", `${WAVE} 2025 Wave A: Donuts`, "Pluto", "Walt Disney World"],
  [5, "Hidden Mickey Goofy", "Hidden Mickey 2020", "Goofy", "Disneyland Paris"],
  [6, "Stitch", "Paris Cast Lanyard 2019", "Stitch", "Disneyland Paris"],
  [7, "Minnie", "Limited Edition 500", "Minnie Mouse", "Disneyland Resort"],
  [8, "Stitch", "Walt Disney World 50th Anniversary", "Stitch", "Walt Disney World"],
];

async function setUp(...sql) {
  const d = new PGlite({ extensions: { pg_trgm } });
  await d.exec(`
    create role anon; create role authenticated;
    create schema extensions; create schema pinhunt_private; create schema storage;
    create extension pg_trgm with schema extensions;
    create table storage.buckets (id text);
    insert into storage.buckets values ('pinhunt-staging-marker');
    create table public.pins (
      id uuid primary key default gen_random_uuid(), pinhunt_id text, title text, brand text, collection text,
      main_character text, all_characters text, search_aliases text, normalised_series text,
      main_subject text, release_scope text, origin text);
    create view pinhunt_private.catalogue_coverage as
      select id as pin_uuid, pinhunt_id, title, collection as set_name, null::text as image_source,
             0 as pending_count, null::text as my_status, '{}'::text[] as missing_fields,
             false as needs_back_image, null::int as release_year, origin, main_character, all_characters
        from public.pins;
  `);
  for (const [n, title, collection, character, origin] of PINS) {
    await d.query(
      "insert into public.pins (pinhunt_id, title, collection, main_character, origin) values ($1, $2, $3, $4, $5)",
      [`PHUK-0000000${n}`, title, collection, character, origin],
    );
  }
  for (const s of sql) await d.exec(s);
  return d;
}

const whereText = async (d, q) =>
  (await d.query("select pinhunt_private.coverage_where(null, $1, 'all', null, null, null, null) as w", [q])).rows[0].w;

/** Pin numbers a search finds, run under catalogue_coverage_page's search_path (091). */
async function search(d, q) {
  const w = await whereText(d, q);
  await d.exec("set search_path = pg_catalog, pinhunt_private, pg_temp");
  try {
    const { rows } = await d.query(`select v.pinhunt_id from pinhunt_private.catalogue_coverage v where ${w} order by 1`);
    return rows.map((r) => Number(r.pinhunt_id.slice(-1)));
  } finally {
    await d.exec("set search_path = public, pg_temp");
  }
}

let db;
before(async () => { db = await setUp(R077, M106, M107); });

test("a short letter stays with the word before it: \"wave a\" is a phrase", async () => {
  assert.deepEqual(await search(db, "wdw hidden wave a"), [1, 2, 4]); // not Wave B
  assert.deepEqual(await search(db, "wdw hidden 2026 wave a"), [1, 2]);
  assert.deepEqual(await search(db, "wave b"), [3]);
  assert.deepEqual(await search(db, "a wave"), [1, 2, 3, 4]); // a leading short letter is skipped
});

test("years match exactly, not by close spelling", async () => {
  assert.deepEqual(await search(db, "hidden 2025"), [4]);
  assert.ok(!(await whereText(db, "2026")).includes("operator(extensions.<%)"));
});

test("the park is searched, with abbreviations", async () => {
  assert.deepEqual(await search(db, "dlp hidden mickey"), [5]);
  assert.deepEqual(await search(db, "paris stitch"), [6]);
  assert.deepEqual(await search(db, "dlp"), [5, 6]);
  assert.deepEqual(await search(db, "dlr"), [7]);
  assert.deepEqual(await search(db, "wdw pluto"), [4]);
});

test("what 106 did still works", async () => {
  assert.deepEqual(await search(db, "hiden mickey"), [5]); // close spelling
  // The issue's example searches, as 107 runs them.
  assert.deepEqual(await search(db, "wdw hiden wave-a"), [1, 2, 4]); // "wave a" as a phrase; not Wave B
  assert.deepEqual(await search(db, "WDW Hidden Disney…"), [1, 2, 3, 4]);
  assert.deepEqual(await search(db, "wdw stitch"), [8]);
  assert.deepEqual(await search(db, "dlp stitch"), [6]);
  assert.deepEqual(await search(db, "le minnie"), [7]); // short abbreviation stays a word
  assert.deepEqual(await search(db, "PHUK-0000000"), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(await search(db, "PHUK\\"), []);
  assert.deepEqual(await search(db, `"; drop table pins; --`), []);
  const words = (w) => (w.match(/ilike '%[^%']*%'/g) ?? []).length;
  const many = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima";
  assert.equal(words(await whereText(db, many)), 8 * 10); // 8 words, 10 fields each
});

test("107 refuses to run before 106, and its rollback restores 106 exactly", async () => {
  const bare = await setUp(R077);
  await assert.rejects(bare.exec(M107), /apply 106 first/);
  await bare.close();

  const rolled = await setUp(R077, M106, M107, R107);
  const only106 = await setUp(R077, M106);
  for (const q of ["wdw hidden wave a", "dlp hidden mickey", "PHUK-1"]) {
    assert.equal(await whereText(rolled, q), await whereText(only106, q), q);
  }
  await rolled.close();
  await only106.close();
});

test("the production copy differs only in its guard", () => {
  const prod = read("supabase/verify/production-rollout/107_coverage_search_park_phrases.PRODUCTION.sql");
  assert.ok(prod.includes(M107.slice(M107.indexOf("create index if not exists pins_origin_trgm_idx"))));
});
