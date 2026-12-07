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

// 111 treats a word as spelled right when at least 100 verified pins hold it,
// so add 120 filler pins holding "Mickey", "Disney", "Hidden" and "Stitch",
// and 3 holding the typo "Hiden" itself (as staging does).
const FILLER = `
  insert into public.pins (pinhunt_id, title, collection, main_character, origin, release_year,
                           edition_type, verification_status)
  select 'PHUK-9' || lpad(g::text, 7, '0'), 'Disney Hidden Mickey Stitch Filler ' || g, 'Filler Set',
         'Mickey Mouse', 'Walt Disney World', 2022, 'Open Edition', 'verified'
    from generate_series(1, 120) g;
  insert into public.pins (pinhunt_id, title, collection, main_character, origin, release_year,
                           edition_type, verification_status)
  select 'PHUK-8' || lpad(g::text, 7, '0'), 'Hiden Typo ' || g, 'Typo Set', 'Goofy', 'Disney Store', 2021,
         'Open Edition', 'verified'
    from generate_series(1, 3) g;
  insert into public.pins (pinhunt_id, title, collection, main_character, origin, release_year,
                           edition_type, verification_status, is_searchable, catalogue_status)
  select 'PHUK-7' || lpad(g::text, 7, '0'), 'Zebra Hidden ' || g, 'Hidden Set', 'Goofy', 'Disney Store', 2021,
         'Open Edition', 'verified', g % 2 = 0, case when g % 2 = 0 then 'archived' else 'active' end
    from generate_series(1, 120) g;`;

let db;
before(async () => { db = await setUp(R077, M106, M107, M109, M110, FILLER, M111); });

test("a word 100+ pins hold skips close spelling; a typo or rare word keeps it", async () => {
  for (const q of ["mickey", "disney", "hidden", "Stitch"]) {
    const s = await sqlFor(db, q);
    assert.doesNotMatch(s.match_sql, FUZZY, q);
    assert.doesNotMatch(s.rank_sql, FUZZY, q);
  }
  // "hiden" is held as typed by 3 pins: still a typo. "villains": 3 pins, rare.
  for (const q of ["hiden", "vilains", "figmnt", "villains"]) {
    const s = await sqlFor(db, q);
    assert.match(s.match_sql, new RegExp(`'${q}' operator\\(extensions\\.<%\\) p\\.title`), q);
    assert.match(s.rank_sql, FUZZY, q);
  }
  // Mixed: only the typo gets close spelling.
  const s = await sqlFor(db, "hiden mickey");
  assert.match(s.match_sql, /'hiden' operator/);
  assert.doesNotMatch(s.match_sql, /'mickey' operator/);
  // 120 verified pins hold "zebra", and none is one Browse Catalogue shows
  // (odd rows: is_searchable false; even rows: catalogue_status 'archived'),
  // so "zebra" is still unknown and keeps close spelling.
  const zebra = await db.query(`select count(*) filter (where is_searchable and catalogue_status <> 'archived')::int as shown,
                                       count(*)::int as all_pins
                                  from public.pins where title like 'Zebra %'`);
  assert.deepEqual(zebra.rows[0], { shown: 0, all_pins: 120 });
  assert.deepEqual(await browse(db, "zebra"), []);
  assert.match((await sqlFor(db, "zebra")).match_sql, FUZZY);
  // A word with an apostrophe keeps close spelling, as 110 ("mickey's" finds Mickey).
  assert.match((await sqlFor(db, "mickey's")).match_sql, FUZZY);
  // A word only an unverified pin holds still counts as unknown (spelled close).
  assert.match((await sqlFor(db, "unverified")).match_sql, FUZZY);
});

test("the issue's searches find the same pins as 110", async () => {
  const d110 = await setUp(R077, M106, M107, M109, M110, FILLER);
  for (const q of ["wdw hidden disney", "hiden mickey", "mickeys very merry", "dlp hidden mickey",
                   "wdw hidden wave a", "wdw hiden wave-a", "disney villains", "disney vilains",
                   "villains", "mickey", "stitch", "wdw stitch", "hm goofy", "figmnt", "a", "mickey's"]) {
    assert.deepEqual(await browse(db, q), await browse(d110, q), q);
  }
  await d110.close();
  assert.deepEqual(await browse(db, "disney villains"), [16, 17, 18]); // set first, as 110
  // A typo a few pins hold still finds the right spelling (staging: 6 pins only, before the 100 rule).
  const found = await browse(db, "hiden mickey");
  for (const n of [5, 7, 9, 10, 11]) assert.ok(found.includes(n), `hiden mickey → ${n}`);
});

test("the agreed trade-off: a common word no longer finds a catalogue misspelling of it", async () => {
  // A pin whose title misspells "Mickey" as "Mickee" (accepted by the maintainer on #982/#996).
  const MICKY = `insert into public.pins (pinhunt_id, title, collection, main_character, origin, release_year,
                   edition_type, verification_status)
                 values ('PHUK-60000001', 'Mickee Ears', 'Ears Set', 'Goofy', 'Disney Store', 2020, 'Open Edition', 'verified')`;
  const d110 = await setUp(R077, M106, M107, M109, M110, FILLER, MICKY);
  const d111 = await setUp(R077, M106, M107, M109, M110, FILLER, MICKY, M111);
  const mickee = 60000001;
  assert.ok((await browse(d110, "mickey")).includes(mickee)); // 110: close spelling
  assert.ok(!(await browse(d111, "mickey")).includes(mickee)); // 111: "mickey" is common (120+ pins)
  assert.ok((await browse(d111, "mickee")).includes(mickee)); // typing the catalogue's spelling still finds it
  await d110.close();
  await d111.close();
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
  assert.equal((await db.query("select count(*)::int as n from public.pins")).rows[0].n, PINS.length + 243);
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
  const d = await setUp(R077, M106, M107, M109, M110, FILLER, M111, R111);
  assert.match((await sqlFor(d, "mickey")).match_sql, /'mickey' operator/);
  const { rows: [{ v }] } = await d.query("select provolatile as v from pg_proc where proname = 'catalogue_search_sql'");
  assert.equal(v, "i");
  await d.close();
});

test("the production copy differs only in its guard", () => {
  const prod = read("supabase/verify/production-rollout/111_catalogue_search_speed.PRODUCTION.sql");
  assert.ok(prod.includes(M111.split("do $$")[1].split("end $$;")[1]));
});
