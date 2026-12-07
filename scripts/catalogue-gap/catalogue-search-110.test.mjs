// Migration 110 (forgiving Add from catalogue search, #982), run in an
// in-memory Postgres (PGlite + pg_trgm) on top of 077's coverage_where (the
// 106 rollback), 106, 107 and 109, with a stand-in pins table holding the
// columns the search and Browse Catalogue use (catalogue-search-fixture.mjs).
//   node --test scripts/catalogue-gap/catalogue-search-110.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import {
  root, read, R077, M106, M107, M109, M110, R110, WAVE, PINS, HIDDEN_PINS, num, words, sorted, setUp, browse,
} from "./catalogue-search-fixture.mjs";

let db;
before(async () => { db = await setUp(R077, M106, M107, M109, M110); });

test("the issue's searches find the expected pins", async () => {
  // The app moves a typed 4-digit year into the year filter (splitYear).
  assert.deepEqual(sorted(await browse(db, "wdw hidden disney", "release_year = 2026")), [1, 2, 3]);
  assert.deepEqual(sorted(await browse(db, "hiden mickey")), [5, 7, 9, 10, 11]);
  assert.deepEqual(await browse(db, "mickeys very merry"), [6]);
  assert.deepEqual(await browse(db, "dlp hidden mickey"), [5]);
  assert.deepEqual(sorted(await browse(db, "wdw hidden wave a")), [1, 2, 4]); // not Wave B
  assert.deepEqual(sorted(await browse(db, "wdw hiden wave-a", "release_year = 2026")), [1, 2]);
});

test("closest matches first; sets stay whole", async () => {
  // Sets whose best pin has "Hidden Mickey" in its title come first, then the
  // set matched only through its name ("Animal Kingdom..."), then
  // uncategorised. Inside a set, the closer pin first (Completer before Aladdin).
  assert.deepEqual(await browse(db, "hiden mickey", "collection <> ''"), [5, 7, 9, 10]);
  const { rows } = await db.query(
    "select pinhunt_id, match_rank, set_rank from public.catalogue_browse_search($1)", [words("hiden mickey")]);
  const rank = Object.fromEntries(rows.map((r) => [num(r.pinhunt_id), r]));
  assert.ok(rank[7].match_rank > rank[9].match_rank);
  assert.equal(rank[9].set_rank, rank[7].match_rank); // the set's best pin
  assert.ok(rank[5].set_rank > rank[10].set_rank);
  // Untyped: no rows (the app browses untyped from the table), so an anonymous
  // call can't make it score the whole catalogue.
  for (const t of [[], [""], ["   "], null]) {
    const none = await db.query("select count(*)::int as n from public.catalogue_browse_search($1)", [t]);
    assert.equal(none.rows[0].n, 0, JSON.stringify(t));
  }
});

test("searching a set's name puts that set first", async () => {
  // Pin 18 has both words in its title, but the set named "Disney Villains ..." comes first.
  assert.deepEqual(await browse(db, "disney villains"), [16, 17, 18]);
  assert.deepEqual(await browse(db, "Disney Villains"), [16, 17, 18]);
  // One word: no set bonus (a pin titled with the word still comes first), all found.
  assert.deepEqual(sorted(await browse(db, "villains")), [16, 17, 18]);
  assert.deepEqual(sorted(await browse(db, "disney vilains")), [16, 17, 18]); // close spelling
  // Words out of order still match every pin, without the set bonus.
  assert.deepEqual(sorted(await browse(db, "villains disney")), [16, 17, 18]);
});

test("pins Browse Catalogue never shows stay out", async () => {
  for (const q of ["hidden mickey", "hiden mickey", "hm", "mickey", "unverified", "a"]) {
    const found = await browse(db, q);
    for (const n of HIDDEN_PINS) assert.ok(!found.includes(n), `${q} → ${n}`);
  }
  assert.equal((await browse(db, "")).length, 0); // untyped: the app uses the table
});

test("matching is the same as Contribute pictures (107)", async () => {
  const visible = new Set(PINS.filter((p) => !HIDDEN_PINS.includes(p[0])).map((p) => p[0]));
  for (const q of ["wdw hidden wave a", "hiden mickey", "dlp hidden mickey", "mickeys very merry", "wdw stitch",
                   "hm goofy", "wave", "le", "figmnt", "2026 wave a", "wdw, hidden (wave a)", "mickey's"]) {
    const { rows: [{ w }] } = await db.query(
      "select pinhunt_private.coverage_where(null, $1, 'all', null, null, null, null) as w", [q]);
    const { rows } = await db.query(`select v.pinhunt_id from pinhunt_private.catalogue_coverage v where ${w}`);
    const coverage = rows.map((r) => num(r.pinhunt_id)).filter((n) => visible.has(n));
    assert.deepEqual(sorted(await browse(db, q)), sorted(coverage), q);
  }
});

test("filter counts agree with the list", async () => {
  // Typed searches (untyped, the app lists from the table and the counts cover everything).
  for (const q of ["hiden mickey", "wdw hidden wave a", "dlp hidden mickey", "mickey", "a", "zzzz"]) {
    const t = words(q);
    const { rows: [{ f }] } = await db.query("select public.catalogue_browse_facets($1) as f", [t]);
    const total = async (where) => (await db.query(
      `select count(*)::int as n from public.catalogue_browse_search($1) where ${where}`, [t])).rows[0].n;
    const sum = (list) => list.reduce((s, [, n]) => s + n, 0);
    assert.equal(sum(f.sets), await total("collection <> ''"), `${q}: sets`);
    assert.equal(sum(f.years), await total("release_year is not null"), `${q}: years`);
    assert.equal(sum(f.editions), await total("edition_type is not null"), `${q}: editions`);
    // And each choice's count matches the list with that filter on.
    for (const [set, n] of f.sets) {
      assert.equal(n, await total(`collection = '${set.replace(/'/g, "''")}'`), `${q}: ${set}`);
    }
  }
  // Each list still ignores its own filter (as 109).
  const { rows: [{ f }] } = await db.query(
    "select public.catalogue_browse_facets($1, $2, 2026, null) as f", [words("hiden mickey wave"), `${WAVE} 2026 Wave A: Cupcakes`]);
  assert.deepEqual(f.sets, []);
});

test("a search with no word left matches literally, as 076", async () => {
  const { rows: [{ n }] } = await db.query(
    `select count(*)::int as n from public.pins p where verification_status = 'verified' and is_searchable
       and archived_at is null and catalogue_status <> 'archived'
       and (title ilike '%a%' or brand ilike '%a%' or collection ilike '%a%' or main_character ilike '%a%')`);
  assert.equal((await browse(db, "a")).length, n);
  assert.deepEqual(await browse(db, "-"), []);
});

test("odd input is quoted safely and bounded", async () => {
  for (const q of [`"; drop table pins; --`, "\\", "%", "_", "zzzz qx", "it's", "100%"]) {
    await browse(db, q); // no error
  }
  assert.deepEqual(await browse(db, "%"), []);
  assert.equal((await db.query("select count(*)::int as n from public.pins")).rows[0].n, PINS.length);
  const sqlFor = async (t) => (await db.query(
    "select match_sql from pinhunt_private.catalogue_search_sql($1)", [t])).rows[0].match_sql;
  const groups = (s) => s.split(" and (").length - 1;
  assert.equal(groups(await sqlFor(words("alpha bravo charlie delta echo foxtrot golf hotel india juliet"))), 8);
  assert.ok(!(await sqlFor(["stitch", "x".repeat(300)])).includes("x".repeat(101)));
  assert.equal(groups(await sqlFor(Array(500).fill("ab"))), 8); // literal fallback is bounded too
  // A huge array sent straight to the RPC: only its first items are read.
  assert.equal(groups(await sqlFor(Array(100000).fill("a"))), 8);
});

test("the search uses the trigram indexes", async () => {
  const { rows: [{ match_sql }] } = await db.query(
    "select match_sql from pinhunt_private.catalogue_search_sql($1)", [words("wdw hiden wave a")]);
  assert.match(match_sql, /'%walt disney world%'/);
  assert.match(match_sql, /'%wave a%'/);
  assert.match(match_sql, /'hiden' operator\(extensions\.<%\) p\.title/);
  await db.exec("set enable_seqscan = off");
  try {
    const { rows } = await db.query(`explain select p.id from public.pins p where true${match_sql}`);
    const plan = rows.map((r) => r["QUERY PLAN"]).join("\n");
    assert.match(plan, /Bitmap Index Scan on pins_title_trgm_idx/);
    assert.match(plan, /pins_origin_trgm_idx/);
    assert.doesNotMatch(plan, /Seq Scan/);
  } finally {
    await db.exec("reset enable_seqscan");
  }
});

test("grants: collectors can search; the helper is private", async () => {
  const can = async (role, fn) => (await db.query(
    "select has_function_privilege($1, $2, 'execute') as ok", [role, fn])).rows[0].ok;
  for (const role of ["anon", "authenticated", "service_role"]) {
    assert.equal(await can(role, "public.catalogue_browse_search(text[])"), true, role);
    assert.equal(await can(role, "public.catalogue_browse_facets(text[], text, integer, text[])"), true, role);
  }
  for (const role of ["anon", "authenticated"]) {
    assert.equal(await can(role, "pinhunt_private.catalogue_search_sql(text[])"), false, role);
  }
  const security = await db.query(
    "select proname, prosecdef from pg_proc where proname in ('catalogue_browse_search', 'catalogue_browse_facets') order by 1");
  assert.deepEqual(security.rows.map((r) => r.prosecdef), [true, true]);
});

test("076 is not changed; the guard needs 107 and 109", async () => {
  assert.doesNotMatch(M110, /function public\.search_catalogue_pins/);
  const d = await setUp(R077, M109); // no 107
  await assert.rejects(d.exec(M110), /apply 107 first/);
  await d.close();
});

test("the rollback restores 109 exactly and removes 110's functions", async () => {
  const block = (text) => {
    const start = text.indexOf("create or replace function public.catalogue_browse_facets(");
    const end = text.indexOf("\n", text.indexOf("grant execute on function public.catalogue_browse_facets(", start));
    assert.ok(start >= 0 && end > start);
    return text.slice(start, end);
  };
  assert.equal(block(R110), block(M109));
  // 109 is the only migration before 110 that defines catalogue_browse_facets.
  const others = readdirSync(root + "supabase/migrations")
    .filter((f) => f.endsWith(".sql") && parseInt(f, 10) < 110 && !f.startsWith("109_"))
    .filter((f) => read("supabase/migrations/" + f).includes("function public.catalogue_browse_facets("));
  assert.deepEqual(others, []);

  const d = await setUp(R077, M106, M107, M109, M110, R110);
  const fns = await d.query(
    "select proname from pg_proc where proname in ('catalogue_browse_search', 'catalogue_search_sql')");
  assert.deepEqual(fns.rows, []);
  // 109's literal matching again: a typo finds nothing.
  const { rows: [{ f }] } = await d.query("select public.catalogue_browse_facets($1) as f", [["hiden", "mickey"]]);
  assert.deepEqual(f.sets, []);
  const ok = (await d.query(
    "select has_function_privilege('anon', 'public.catalogue_browse_facets(text[], text, integer, text[])', 'execute') as ok")).rows[0].ok;
  assert.equal(ok, true);
  await d.close();
});

test("the production copy differs only in its guard", () => {
  const prod = read("supabase/verify/production-rollout/110_catalogue_forgiving_search.PRODUCTION.sql");
  assert.ok(prod.includes(M110.split("do $$")[1].split("end $$;")[1]));
});
