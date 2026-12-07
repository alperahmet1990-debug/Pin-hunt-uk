// Migration 111 (close spelling only for words the catalogue doesn't hold as
// typed, #982), run on 110 in the shared in-memory Postgres fixture.
//   node --test scripts/catalogue-gap/catalogue-search-111.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import {
  read, R077, M106, M107, M109, M110, PINS, HIDDEN_PINS, num, words, sorted, setUp, browse,
} from "./catalogue-search-fixture.mjs";

const M111 = read("supabase/migrations/111_catalogue_search_speed.sql");
const R111 = read("supabase/verify/111_rollback.sql");
const helper = (text) => {
  const start = text.indexOf("create or replace function pinhunt_private.catalogue_search_sql(");
  const end = text.indexOf("\n", text.indexOf("revoke all on function pinhunt_private.catalogue_search_sql(text[])", start));
  assert.ok(start >= 0 && end > start);
  return text.slice(start, end);
};
const sqlFor = async (d, q) => (await d.query(
  "select match_sql, rank_sql from pinhunt_private.catalogue_search_sql($1)", [words(q)])).rows[0];
const FUZZY = /operator\(extensions\.<%\)/;

let db;
before(async () => { db = await setUp(R077, M106, M107, M109, M110, M111); });

test("a word spelled as in the catalogue skips close spelling; a typo keeps it", async () => {
  for (const q of ["mickey", "disney", "hidden", "villains", "Stitch"]) {
    const s = await sqlFor(db, q);
    assert.doesNotMatch(s.match_sql, FUZZY, q);
    assert.doesNotMatch(s.rank_sql, FUZZY, q);
  }
  for (const q of ["hiden", "vilains", "figmnt"]) {
    const s = await sqlFor(db, q);
    assert.match(s.match_sql, new RegExp(`'${q}' operator\\(extensions\\.<%\\) p\\.title`), q);
    assert.match(s.rank_sql, FUZZY, q);
  }
  // Mixed: only the typo gets close spelling.
  const s = await sqlFor(db, "hiden mickey");
  assert.match(s.match_sql, /'hiden' operator/);
  assert.doesNotMatch(s.match_sql, /'mickey' operator/);
  // A word with an apostrophe keeps close spelling, as 110 ("mickey's" finds Mickey).
  assert.match((await sqlFor(db, "mickey's")).match_sql, FUZZY);
  // A word only an unverified pin holds still counts as unknown (spelled close).
  assert.match((await sqlFor(db, "unverified")).match_sql, FUZZY);
});

test("the issue's searches find the same pins as 110", async () => {
  const d110 = await setUp(R077, M106, M107, M109, M110);
  for (const q of ["wdw hidden disney", "hiden mickey", "mickeys very merry", "dlp hidden mickey",
                   "wdw hidden wave a", "wdw hiden wave-a", "disney villains", "disney vilains",
                   "villains", "mickey", "stitch", "wdw stitch", "hm goofy", "figmnt", "a", "mickey's"]) {
    assert.deepEqual(await browse(db, q), await browse(d110, q), q);
  }
  await d110.close();
  assert.deepEqual(await browse(db, "disney villains"), [16, 17, 18]); // set first, as 110
});

test("pins Browse Catalogue never shows stay out", async () => {
  for (const q of ["hidden mickey", "hiden mickey", "mickey", "unverified", "a"]) {
    const found = await browse(db, q);
    for (const n of HIDDEN_PINS) assert.ok(!found.includes(n), `${q} → ${n}`);
  }
});

test("filter counts still agree with the list", async () => {
  for (const q of ["hiden mickey", "mickey", "disney", "wdw hidden wave a", "zzzz"]) {
    const t = words(q);
    const { rows: [{ f }] } = await db.query("select public.catalogue_browse_facets($1) as f", [t]);
    const { rows: [{ n }] } = await db.query(
      "select count(*)::int as n from public.catalogue_browse_search($1) where collection <> ''", [t]);
    assert.equal(f.sets.reduce((s, [, c]) => s + c, 0), n, q);
  }
});

test("odd input is still quoted safely", async () => {
  for (const q of [`"; drop table pins; --`, "\\", "%", "_", "it's", "100%", "o'brien", "a%b_c\\d"]) {
    await browse(db, q);
  }
  assert.equal((await db.query("select count(*)::int as n from public.pins")).rows[0].n, PINS.length);
});

test("the helper stays private and is now stable", async () => {
  for (const role of ["anon", "authenticated"]) {
    const { rows: [{ ok }] } = await db.query(
      "select has_function_privilege($1, 'pinhunt_private.catalogue_search_sql(text[])', 'execute') as ok", [role]);
    assert.equal(ok, false, role);
  }
  const { rows: [{ v }] } = await db.query(
    "select provolatile as v from pg_proc where proname = 'catalogue_search_sql'");
  assert.equal(v, "s");
});

test("111 changes only the helper; the guard needs 110", async () => {
  assert.doesNotMatch(M111, /function public\./);
  const d = await setUp(R077, M106, M107, M109); // no 110
  await assert.rejects(d.exec(M111), /apply 110 first/);
  await d.close();
});

test("the rollback restores 110's helper exactly", async () => {
  assert.equal(helper(R111), helper(M110));
  const d = await setUp(R077, M106, M107, M109, M110, M111, R111);
  assert.match((await sqlFor(d, "mickey")).match_sql, /'mickey' operator/);
  const { rows: [{ v }] } = await d.query("select provolatile as v from pg_proc where proname = 'catalogue_search_sql'");
  assert.equal(v, "i");
  await d.close();
});

test("the production copy differs only in its guard", () => {
  const prod = read("supabase/verify/production-rollout/111_catalogue_search_speed.PRODUCTION.sql");
  assert.ok(prod.includes(M111.split("do $$")[1].split("end $$;")[1]));
});
