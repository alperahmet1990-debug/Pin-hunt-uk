// Migration 118 (minimum supported app version, #1099) checked in a throwaway
// Postgres (PGlite). Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/118_verify.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "scripts/package.json"));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));
const migration = fs.readFileSync(path.join(root, "supabase/migrations/118_client_requirements.sql"), "utf8");
const U = "a1111111-1111-4111-8111-111111111111";

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated;
create schema storage; create table storage.buckets (id text primary key);
grant usage on schema public to anon, authenticated;
`);

let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok || detail === undefined ? "" : JSON.stringify(detail)); };
const as = async (who, sql, headers) => {
  await db.exec("begin");
  try {
    if (who === "anon") await db.exec("set local role anon");
    if (who === "user") await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${U}"}', true)`);
    if (headers !== undefined) await db.query("select set_config('request.headers', $1, true)", [headers]);
    return (await db.query(sql)).rows;
  } finally { await db.exec("rollback"); }
};
const refused = async (who, sql) => { try { await as(who, sql); return false; } catch { return true; } };

// ── Guard ─────────────────────────────────────────────────────────────────────
try { await db.exec(migration); check("stops off staging (no marker bucket)", false); }
catch (e) { check("stops off staging (no marker bucket)", /Not the staging project/.test(e.message), e.message); await db.exec("rollback"); }
check("nothing created when stopped", (await db.query("select to_regclass('public.client_requirements') as t")).rows[0].t === null);

await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
await db.exec(migration);
await db.exec(migration); // re-run is safe
check("re-run keeps one seeded row", (await db.query("select count(*)::int as n from public.client_requirements")).rows[0].n === 1);

// ── Defaults gate nothing ─────────────────────────────────────────────────────
let r = await as("anon", "select * from public.get_client_requirements('ios')");
check("anon reads the default (level 1)", r.length === 1 && r[0].min_api_level === 1 && r[0].message === null, r);
r = await as("user", "select * from public.get_client_requirements(null)");
check("signed-in, no platform, still gets the 'all' row", r.length === 1 && r[0].min_api_level === 1, r);

// ── Table is not reachable by clients ─────────────────────────────────────────
check("anon cannot select the table", await refused("anon", "select * from public.client_requirements"));
check("user cannot select the table", await refused("user", "select * from public.client_requirements"));
check("user cannot raise the minimum", await refused("user", "update public.client_requirements set min_api_level = 99"));
check("user cannot insert a row", await refused("user", "insert into public.client_requirements (platform, min_api_level) values ('ios', 99)"));
check("anon cannot delete", await refused("anon", "delete from public.client_requirements"));
check("anon cannot read the API level helper", await refused("anon", "select pinhunt_private.client_api_level()"));

// ── The stricter row wins ─────────────────────────────────────────────────────
await db.exec(`insert into public.client_requirements (platform, min_api_level, message, store_url)
  values ('ios', 3, 'Please update', 'https://apps.apple.com/app/id0')`);
r = await as("anon", "select * from public.get_client_requirements('ios')");
check("platform row stricter than 'all' wins", r[0].min_api_level === 3 && r[0].store_url === "https://apps.apple.com/app/id0", r);
r = await as("anon", "select * from public.get_client_requirements('IOS')");
check("platform match ignores case", r[0].min_api_level === 3, r);
r = await as("anon", "select * from public.get_client_requirements('android')");
check("other platform falls back to 'all'", r[0].min_api_level === 1, r);
await db.exec("update public.client_requirements set min_api_level = 5 where platform = 'all'");
r = await as("anon", "select * from public.get_client_requirements('ios')");
check("'all' stricter than platform wins", r[0].min_api_level === 5, r);
await db.exec("update public.client_requirements set min_api_level = 3 where platform = 'all'");
r = await as("anon", "select * from public.get_client_requirements('ios')");
check("tie: platform row's message wins", r[0].min_api_level === 3 && r[0].message === "Please update", r);
r = await as("anon", `select * from public.get_client_requirements('${"x".repeat(40)}')`);
check("overlong platform ignored", r.length === 1 && r[0].min_api_level === 3, r);

// ── CHECK constraints ─────────────────────────────────────────────────────────
for (const [name, sql] of [
  ["unknown platform refused", "insert into public.client_requirements (platform) values ('desktop')"],
  ["level 0 refused", "update public.client_requirements set min_api_level = 0 where platform = 'all'"],
  ["http store link refused", "update public.client_requirements set store_url = 'http://x' where platform = 'all'"],
]) {
  try { await db.exec(sql); check(name, false); } catch { check(name, true); }
}

// ── API level from the request header ─────────────────────────────────────────
const level = async (headers) => (await as(null, "select pinhunt_private.client_api_level() as l", headers))[0].l;
check("no headers → 1", (await level(undefined)) === 1);
check("header '2' → 2", (await level('{"x-pinhunt-api-level":"2"}')) === 2);
check("other headers only → 1", (await level('{"user-agent":"x"}')) === 1);
check("garbage → 1", (await level('{"x-pinhunt-api-level":"2; drop"}')) === 1);
check("zero → 1", (await level('{"x-pinhunt-api-level":"0"}')) === 1);
check("malformed JSON → 1", (await level("not json")) === 1);

console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
