// Migration 120 (per-copy inventory, readers) checked in a throwaway Postgres
// (PGlite). Builds the user_pins chain from the real files (036, 044, 067,
// 119) on small stand-ins, loads the OLD reader functions from 007, 020 and
// 104, records their results, applies 120, and checks:
//   - parity: identical results while no Owned + ISO row exists;
//   - Owned + ISO now counts as ISO in matching, Nearby and the shared list;
//   - For Trade still means for_trade_qty > 0; privacy checks unchanged;
//   - the guards, a re-run, and the "no get_shared_list" path.
// Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/120_verify.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "scripts/package.json"));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));
const read = (p) => fs.readFileSync(path.join(root, "supabase/migrations", p), "utf8");
const fn = (file, startText) => {
  const s = read(file);
  const start = s.indexOf(startText);
  if (start < 0) throw new Error(`${startText} not in ${file}`);
  const open = s.indexOf("$$", start);
  const end = s.indexOf("$$;", open + 2);
  return s.slice(start, end + 3);
};
const migration = read("120_per_copy_inventory_readers.sql");

const V = "a1111111-1111-4111-8111-111111111111"; // viewer
const C = "b2222222-2222-4222-8222-222222222222"; // collector nearby, public, shares lists
const D = "c3333333-3333-4333-8333-333333333333"; // second collector nearby
const pin = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
create schema storage; create table storage.buckets (id text primary key);
insert into storage.buckets values ('pinhunt-staging-marker');
create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create table public.profiles (
  id uuid primary key, username text, avatar_url text, bio text, town text, county text,
  approx_lat float8, approx_lng float8, nearby_discovery_enabled boolean default true,
  profile_visibility text default 'public', allow_messages boolean default true,
  open_to_local_trades boolean default true, open_to_postal_trades boolean default true,
  happy_to_travel boolean default false, updated_at timestamptz default now(),
  share_iso_list boolean default true, share_trade_list boolean default true, age_declined_at timestamptz);
create table public.user_suspensions (user_id uuid primary key);
create table public.trade_ratings (id serial primary key, ratee_id uuid, is_positive boolean);
create table public.pins (id uuid primary key, pinhunt_id text unique, title text, image_url text, collection text,
  verification_status text not null default 'verified', is_searchable boolean not null default true);
create table public.user_pins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pin_id uuid not null references public.pins(id),
  status text not null check (status in ('owned','wanted','for_trade','traded')),
  notes text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (user_id, pin_id));
create trigger user_pins_updated_at before update on public.user_pins for each row execute function public.set_updated_at();
alter table public.user_pins enable row level security;
create policy "own" on public.user_pins for all using (user_id = auth.uid()) with check (user_id = auth.uid());
grant usage on schema public, auth to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant execute on function auth.uid() to anon, authenticated;
insert into auth.users values ('${V}'), ('${C}'), ('${D}');
insert into public.profiles (id, username, approx_lat, approx_lng) values
  ('${V}', 'viv', 51.50, -0.12), ('${C}', 'cal', 51.52, -0.10), ('${D}', 'dee', 51.48, -0.15);
insert into public.trade_ratings (ratee_id, is_positive) values ('${C}', true), ('${C}', false);
`);
await db.exec(read("036_user_pin_quantity.sql"));
await db.exec(read("044_bulk_user_pin_status.sql"));
await db.exec(read("067_pin_locations.sql"));
await db.exec(read("119_per_copy_inventory_expand.sql"));
for (let n = 1; n <= 12; n++) await db.exec(`insert into public.pins values ('${pin(n)}', 'PH-${n}', 'Pin ${n}', null, 'Set ${n % 3}')`);
// Old reader functions (helpers from 007, then the latest old definitions).
for (const name of ["haversine_miles", "distance_band_label", "distance_band_sort_key"])
  await db.exec(fn("007_collectors_nearby.sql", `CREATE OR REPLACE FUNCTION ${name}`));
await db.exec(fn("007_collectors_nearby.sql", "CREATE OR REPLACE FUNCTION get_potential_trades"));
await db.exec(fn("020_fix_nearby_ambiguous_id.sql", "CREATE OR REPLACE FUNCTION get_collectors_nearby"));
await db.exec(fn("104_shared_list_fixes.sql", "create or replace function public.get_shared_list"));
await db.exec(`grant execute on all functions in schema public to authenticated, service_role`);

let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok || detail === undefined ? "" : JSON.stringify(detail)); };
const as = async (uid, sql) => {
  await db.exec("begin");
  try {
    await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${uid}"}', true)`);
    const r = (await db.query(sql)).rows;
    await db.exec("commit");
    return r;
  } catch (e) { await db.exec("rollback"); throw e; }
};
const legacy = (uid, n, status, q = 1) => as(uid, `select public.set_user_pin_status('PH-${n}', '${status}', ${q})`);
const holding = (uid, n, t, f, i) => as(uid, `select public.set_user_pin_holding('PH-${n}', ${t}, ${f}, ${i}, null)`);

// Seed through the old RPC, as today's app does.
await legacy(V, 1, "wanted"); await legacy(V, 2, "wanted"); await legacy(V, 3, "for_trade", 2); await legacy(V, 4, "owned", 3);
await legacy(C, 1, "for_trade", 2); await legacy(C, 2, "owned"); await legacy(C, 3, "wanted"); await legacy(C, 5, "for_trade");
await legacy(C, 6, "wanted");
await legacy(D, 2, "for_trade"); await legacy(D, 3, "wanted"); await legacy(D, 4, "for_trade");

const sorted = (rows) => JSON.stringify(rows.map((r) => JSON.stringify(r)).sort());
const snapshot = async () => ({
  trades: sorted(await as(V, `select * from public.get_potential_trades('${V}', '${C}')`)),
  tradesD: sorted(await as(V, `select * from public.get_potential_trades('${V}', '${D}')`)),
  nearby: sorted(await as(V, `select id, for_trade_count, wanted_count, pins_they_have_i_want, pins_i_have_they_want, positive_ratings, total_ratings from public.get_collectors_nearby('${V}', 25)`)),
  iso: sorted((await db.query(`select pinhunt_id from public.get_shared_list('cal', 'iso')`)).rows),
  trade: sorted((await db.query(`select pinhunt_id from public.get_shared_list('cal', 'trade')`)).rows),
});
const before = await snapshot();
// Real grants from 104 on the shared list, then record every reader's ACL.
await db.exec(`revoke all on function public.get_shared_list(text, text) from public, anon, authenticated;
  grant execute on function public.get_shared_list(text, text) to service_role`);
const acls = async () => JSON.stringify((await db.query(`select proname, proacl::text from pg_proc
  where proname in ('get_potential_trades','get_collectors_nearby','get_shared_list') order by 1`)).rows);
const aclBefore = await acls();
check("old functions return data to compare", JSON.parse(before.trades).length > 0 && JSON.parse(before.nearby).length === 2, before);

// ── Guards ────────────────────────────────────────────────────────────────────
await db.exec("delete from storage.buckets");
try { await db.exec(migration); check("stops off staging", false); }
catch (e) { check("stops off staging", /Not the staging project/.test(e.message), e.message); await db.exec("rollback"); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");

// ── Apply and compare ─────────────────────────────────────────────────────────
await db.exec(migration);
const after = await snapshot();
for (const k of Object.keys(before)) check(`parity without Owned + ISO: ${k}`, before[k] === after[k], { before: before[k], after: after[k] });
await db.exec(migration);
check("re-run safe", JSON.stringify(await snapshot()) === JSON.stringify(after));
check("grants unchanged on all three functions", (await acls()) === aclBefore, { before: aclBefore, after: await acls() });
check("signed-in users still can't call get_shared_list", await (async () => {
  try { await as(V, "select * from public.get_shared_list('cal', 'iso')"); return false; } catch { return true; }
})());

// ── Owned + ISO now counts as ISO ─────────────────────────────────────────────
// V owns pin 5 but hunts an upgrade; C has pin 5 For Trade.
await holding(V, 5, 1, 0, true);
let r = await as(V, `select direction, pinhunt_id from public.get_potential_trades('${V}', '${C}')`);
check("matching: viewer's Owned + ISO pin matches a collector's For Trade copy",
  r.some((x) => x.direction === "they_have_i_want" && x.pinhunt_id === "PH-5"), r);
// C owns pin 3 copies and hunts an upgrade (was ISO only); V has pin 3 For Trade.
await holding(C, 2, 1, 0, true);
await holding(V, 2, 0, 0, false); // V drops its ISO on 2 so it doesn't confuse the count
await legacy(V, 6, "for_trade");
r = await as(V, `select direction, pinhunt_id from public.get_potential_trades('${V}', '${C}')`);
check("matching: collector's ISO (ISO only) still matches the viewer's For Trade", r.some((x) => x.direction === "i_have_they_want" && x.pinhunt_id === "PH-6"), r);
await legacy(V, 2, "for_trade");
r = await as(V, `select direction, pinhunt_id from public.get_potential_trades('${V}', '${C}')`);
check("matching: collector's Owned + ISO matches the viewer's For Trade", r.some((x) => x.direction === "i_have_they_want" && x.pinhunt_id === "PH-2"), r);
check("matching: a kept (owned, no ISO) pin never matches", !r.some((x) => x.pinhunt_id === "PH-4"), r);

const near = async () => Object.fromEntries((await as(V, `select username, for_trade_count, wanted_count, pins_they_have_i_want, pins_i_have_they_want from public.get_collectors_nearby('${V}', 25)`)).map((x) => [x.username, x]));
let n = await near();
check("nearby: C's wanted_count counts Owned + ISO (pins 2, 3, 6)", Number(n.cal.wanted_count) === 3, n.cal);
check("nearby: C's for_trade_count unchanged (pins 1, 5)", Number(n.cal.for_trade_count) === 2, n.cal);
check("nearby: they_have_i_want counts V's Owned + ISO pin 5 and ISO pin 1", Number(n.cal.pins_they_have_i_want) === 2, n.cal);
check("nearby: i_have_they_want counts pins 2, 3 and 6", Number(n.cal.pins_i_have_they_want) === 3, n.cal);
check("nearby: another user's call returns nothing (auth.uid check)", (await as(C, `select * from public.get_collectors_nearby('${V}', 25)`)).length === 0);

r = (await db.query(`select pinhunt_id from public.get_shared_list('cal', 'iso')`)).rows.map((x) => x.pinhunt_id).sort();
check("shared ISO list includes the Owned + ISO pin", JSON.stringify(r) === '["PH-2","PH-3","PH-6"]', r);
r = (await db.query(`select * from public.get_shared_list('cal', 'iso')`)).rows;
check("shared list returns no quantities or notes", Object.keys(r[0]).sort().join() === "avatar_url,image_url,pinhunt_id,set_name,title,username", Object.keys(r[0]));
r = (await db.query(`select pinhunt_id from public.get_shared_list('cal', 'trade')`)).rows.map((x) => x.pinhunt_id).sort();
check("shared trade list unchanged (For Trade only)", JSON.stringify(r) === '["PH-1","PH-5"]', r);
// ── get_shared_list absent (103/104 not applied) ──────────────────────────────
await db.exec("drop function public.get_shared_list(text, text)");
await db.exec(migration);
check("without 103/104: applies and doesn't create get_shared_list",
  (await db.query("select to_regprocedure('public.get_shared_list(text, text)') as f")).rows[0].f === null);

console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
