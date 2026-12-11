// The tester location clear-out (#1163) in a throwaway Postgres (PGlite).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const SQL = fs.readFileSync(new URL("./clear-tester-locations.sql", import.meta.url), "utf8");
const asProduction = SQL.replace("target text := 'staging';", "target text := 'production';");

async function project({ staging, env } = {}) {
  const db = new PGlite();
  await db.exec(`
    create schema storage; create table storage.buckets (id text primary key);
    create table public.profiles (id int primary key, username text, town text, county text,
      country text default 'United Kingdom', approx_lat float8, approx_lng float8, postcode text,
      has_location_set boolean not null default false);
    create function sync_has_location_set() returns trigger language plpgsql as $$
      begin new.has_location_set := (new.approx_lat is not null); return new; end $$;
    create trigger trg_sync_has_location_set before insert or update on public.profiles
      for each row execute function sync_has_location_set();
    insert into public.profiles (id, username, town, county, approx_lat, approx_lng, postcode) values
      (1, 'ana', 'Leeds', 'West Yorkshire', 53.8, -1.55, 'LS1 4AP'),
      (2, 'ben', 'Bath', null, 51.38, -2.36, null),
      (3, 'cat', null, null, null, null, 'BS1 5TR'),
      (4, 'dan', 'York', 'North Yorkshire', null, null, null);`);
  if (staging) await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
  if (env) await db.exec(`create function public.pinhunt_environment() returns text language sql as $$ select '${env}' $$`);
  return db;
}
const run = async (db, sql = SQL) => (await db.exec(sql)).at(-2).rows;
const snapshot = async (db) => (await db.query("select id, town, county, country, postcode, approx_lat, approx_lng, has_location_set from public.profiles order by id")).rows;

test("staging: clears postcodes and coordinates, keeps town, county and country, and reports counts", async () => {
  const db = await project({ staging: true, env: "staging" });
  const counts = await run(db);
  assert.deepEqual(counts, [
    { step: "1 before", postcode: 2, coordinates: 2, town: 3, county: 2, country: 4 },
    { step: "2 after", postcode: 0, coordinates: 0, town: 3, county: 2, country: 4 },
  ]);
  const rows = await snapshot(db);
  assert.ok(rows.every((r) => r.postcode === null && r.approx_lat === null && r.approx_lng === null && r.has_location_set === false));
  assert.deepEqual(rows.map((r) => r.town), ["Leeds", "Bath", null, "York"]);
  assert.deepEqual(rows.map((r) => r.county), ["West Yorkshire", null, null, "North Yorkshire"]);
});

test("safe to re-run: the second run changes nothing and shows 0s", async () => {
  const db = await project({ staging: true });
  await run(db);
  const before = await snapshot(db);
  const counts = await run(db);
  assert.equal(counts[0].postcode, 0);
  assert.equal(counts[0].coordinates, 0);
  assert.deepEqual(await snapshot(db), before);
});

test("the guard stops on the wrong project and nothing changes", async () => {
  for (const [opts, sql, why] of [
    [{ staging: false, env: "production" }, SQL, /not the staging project/],
    [{ staging: true, env: "production" }, SQL, /this is production, not staging/],
    [{ staging: true, env: "staging" }, asProduction, /not the production project/],
    [{ staging: false }, asProduction, /pinhunt_environment\(\) is missing/],
  ]) {
    const db = await project(opts);
    const before = await snapshot(db);
    await assert.rejects(db.exec(sql), why);
    await db.exec("rollback");
    assert.deepEqual(await snapshot(db), before);
  }
});

test("production with the target changed and the markers agreeing", async () => {
  const db = await project({ staging: false, env: "production" });
  const counts = await run(db, asProduction);
  assert.equal(counts[1].postcode, 0);
  assert.equal(counts[1].town, 3);
});
