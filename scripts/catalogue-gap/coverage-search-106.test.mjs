// Migration 106 (forgiving Contribute pictures search), run in an in-memory
// Postgres (PGlite + pg_trgm) on top of 077's coverage_where, which the
// rollback file restores. A stand-in pins table and coverage view hold only
// the columns the search uses.
//   node --test scripts/catalogue-gap/coverage-search-106.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");
const MIGRATION = read("supabase/migrations/106_coverage_forgiving_search.sql");
const ROLLBACK = read("supabase/verify/106_rollback.sql");

const PINS = [
  ["PHUK-00000001", "Chip", "WDW Hidden Disney Series 2026 Wave A: Cupcakes", "Chip"],
  ["PHUK-00000002", "Figment (CHASER)", "WDW Hidden Disney Series 2026 Wave A: Cupcakes", "Figment"],
  ["PHUK-00000003", "Stitch", "Walt Disney World 50th Anniversary", "Stitch"],
  ["PHUK-00000004", "Hidden Mickey Goofy", "Disneyland Paris Hidden Mickey 2020", "Goofy"],
  ["PHUK-00000005", "Mickey's Ears", "Disneyland Paris Wave B", "Mickey Mouse"],
  ["PHUK-00000006", "Wade the Duck", "Other set", "Wade"],
  ["PHUK-00000007", "Minnie", "Limited Edition 500", "Minnie Mouse"],
];

let db;

async function setUp(sql) {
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
      main_subject text, release_scope text);
    create view pinhunt_private.catalogue_coverage as
      select id as pin_uuid, pinhunt_id, title, collection as set_name, null::text as image_source,
             0 as pending_count, null::text as my_status, '{}'::text[] as missing_fields,
             false as needs_back_image, null::int as release_year, null::text as origin,
             main_character, all_characters
        from public.pins;
  `);
  for (const [id, title, collection, character] of PINS) {
    await d.query(
      "insert into public.pins (pinhunt_id, title, collection, main_character) values ($1, $2, $3, $4)",
      [id, title, collection, character],
    );
  }
  await d.exec(ROLLBACK); // 077's coverage_where
  if (sql) await d.exec(sql);
  return d;
}

/** Pin numbers (last digit) a search finds, run the way catalogue_coverage_page runs it (091's path). */
async function search(d, q) {
  const { rows: [{ w }] } = await d.query(
    "select pinhunt_private.coverage_where(null, $1, 'all', null, null, null, null) as w", [q]);
  await d.exec("set search_path = pg_catalog, pinhunt_private, pg_temp");
  try {
    const { rows } = await d.query(`select v.pinhunt_id from pinhunt_private.catalogue_coverage v where ${w} order by 1`);
    return rows.map((r) => Number(r.pinhunt_id.slice(-1)));
  } finally {
    await d.exec("set search_path = public, pg_temp");
  }
}

const whereText = async (d, q) =>
  (await d.query("select pinhunt_private.coverage_where(null, $1, 'all', null, null, null, null) as w", [q])).rows[0].w;

before(async () => { db = await setUp(MIGRATION); });

test("the example search and its variants find the Wave A pins", async () => {
  for (const q of ["wdw hidden wave a", "WDW Hidden Disney…", "wdw hiden wave-a", "wdw, hidden (wave a)"]) {
    assert.deepEqual(await search(db, q), [1, 2], q);
  }
});

test("close spellings match (4+ letters); far ones and short ones don't", async () => {
  assert.deepEqual(await search(db, "hiden mickey"), [4]);
  assert.deepEqual(await search(db, "figmnt"), []);
  assert.deepEqual(await search(db, "wave"), [1, 2, 5]); // not "Wade"
});

test("abbreviations match their spelled-out names", async () => {
  assert.deepEqual(await search(db, "wdw stitch"), [3]);
  assert.deepEqual(await search(db, "dlp hidden mickey"), [4]);
  assert.deepEqual(await search(db, "le minnie"), [7]); // 2 letters: only "limited edition"
});

test("PHUK id prefix still matches", async () => {
  assert.deepEqual(await search(db, "PHUK-0000000"), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(await search(db, "phuk-00000003"), [3]);
  assert.deepEqual(await search(db, "PHUK\\"), []); // trailing backslash: no rows, no error
});

test("odd input is quoted safely and finds nothing unexpected", async () => {
  assert.deepEqual(await search(db, `"; drop table pins; --`), []);
  assert.deepEqual(await search(db, "---"), []);
  assert.deepEqual(await search(db, "zzzz qx"), []);
  assert.deepEqual(await search(db, "mickey's"), [4, 5]);
  assert.equal((await db.query("select count(*)::int as n from public.pins")).rows[0].n, PINS.length);
});

test("input is bounded: 100 characters, 8 words, short words skipped", async () => {
  const words = (w) => (w.match(/ilike '%[^%']*%'/g) ?? []).length;
  // 12 distinct words → only 8 are used (9 field clauses each, 4+ letters adds fuzzy).
  const many = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima";
  assert.equal(words(await whereText(db, many)), 8 * 9);
  // Text past 100 characters is ignored.
  const long = "stitch " + "x".repeat(200);
  assert.ok(!(await whereText(db, long)).includes("x".repeat(101)));
  // "a" alone adds no word clause (would match nearly every pin).
  assert.ok(!(await whereText(db, "a")).includes("ilike '%a%'"));
  assert.deepEqual(await search(db, "wdw hidden wave a b"), [1, 2]);
});

test("the rollback restores 077's coverage_where exactly", async () => {
  // 077 is the only migration before 106 that defines coverage_where (088/089/091/097 only call it).
  const define = (text) => {
    const start = text.indexOf("create or replace function pinhunt_private.coverage_where(");
    const end = text.indexOf("\n", text.indexOf("revoke all on function pinhunt_private.coverage_where(", start));
    assert.ok(start >= 0 && end > start);
    return text.slice(start, end);
  };
  assert.equal(define(ROLLBACK), define(read("supabase/migrations/077_catalogue_coverage_paged.sql")));
  const others = readdirSync(root + "supabase/migrations")
    // Migrations before 106 (later ones, such as 107, build on 106 and have their own rollback).
    .filter((f) => f.endsWith(".sql") && parseInt(f, 10) < 106 && !f.startsWith("077_"))
    .filter((f) => read("supabase/migrations/" + f).includes("function pinhunt_private.coverage_where("));
  assert.deepEqual(others, []);

  const d = await setUp(null); // the rollback alone
  assert.match(await whereText(d, "wdw hiden"), /search_catalogue_pins/);
  await d.close();
});

test("the production copy differs only in its guard", () => {
  const prod = read("supabase/verify/production-rollout/106_coverage_forgiving_search.PRODUCTION.sql");
  assert.ok(prod.includes(MIGRATION.split("do $$")[1].split("end $$;")[1]));
});
