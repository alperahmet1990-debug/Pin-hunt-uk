// Migration 117 (For Trade inventory reads) checked in a throwaway Postgres
// (PGlite), with small stand-ins for the tables it needs and the user_pins
// policies from 002 and 006. Runs the checks as signed-in test users (role
// authenticated + JWT sub), then applies the deferred step-2 file
// (DEFERRED_drop_for_trade_read_policy.sql) and checks again.
// Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/117_verify.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "scripts/package.json"));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));
const migration = fs.readFileSync(path.join(root, "supabase/migrations/117_for_trade_inventory_reads.sql"), "utf8");
const deferred = fs.readFileSync(path.join(root, "supabase/verify/DEFERRED_drop_for_trade_read_policy.sql"), "utf8");

const A = "a1111111-1111-4111-8111-111111111111"; // lists pins For Trade
const B = "b2222222-2222-4222-8222-222222222222"; // the second test user (viewer)
const P = "c3333333-3333-4333-8333-333333333333"; // private profile, For Trade
const S = "d4444444-4444-4444-8444-444444444444"; // suspended, For Trade
const K = "e5555555-5555-4555-8555-555555555555"; // blocked B, For Trade
const PIN1 = "f0000000-0000-4000-8000-000000000001"; // verified, searchable
const PIN2 = "f0000000-0000-4000-8000-000000000002"; // archived (unsearchable)

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated;
create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
create schema storage; create table storage.buckets (id text primary key);
create table profiles (id uuid primary key, username text, profile_visibility text not null default 'public', age_declined_at timestamptz);
create table pins (id uuid primary key, pinhunt_id text unique, title text, image_url text, collection text,
  verification_status text not null default 'verified', is_searchable boolean not null default true);
create table user_pins (
  id uuid primary key default gen_random_uuid(), user_id uuid not null, pin_id uuid not null references pins(id),
  status text not null, quantity integer not null default 1, acquired_date date,
  purchase_price_gbp numeric(10,2), current_value_gbp numeric(10,2), notes text, condition text,
  is_favourite boolean not null default false, created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(), unique (user_id, pin_id));
create table user_blocks (blocker_id uuid, blocked_id uuid, primary key (blocker_id, blocked_id));
create table user_suspensions (user_id uuid primary key);
alter table user_pins enable row level security;
create policy "user_pins_select_own" on user_pins for select using (user_id = auth.uid());
create policy "user_pins_insert_own" on user_pins for insert with check (user_id = auth.uid());
create policy "user_pins_update_own" on user_pins for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "user_pins_for_trade_read" on user_pins for select to authenticated using (status = 'for_trade');
grant usage on schema public, auth to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
insert into profiles (id, username, profile_visibility) values
  ('${A}', 'alex', 'public'), ('${B}', 'bea', 'public'), ('${P}', 'priv', 'private'),
  ('${S}', 'sus', 'public'), ('${K}', 'kay', 'public');
insert into user_suspensions values ('${S}');
insert into user_blocks values ('${K}', '${B}');
insert into pins (id, pinhunt_id, title, collection) values ('${PIN1}', 'PHUK-1', 'Figment', 'Epcot');
insert into pins (id, pinhunt_id, title, collection, is_searchable) values ('${PIN2}', 'PHUK-2', 'Old pin', 'Archive', false);
insert into user_pins (user_id, pin_id, status) values
  ('${A}', '${PIN1}', 'for_trade'), ('${A}', '${PIN2}', 'for_trade'),
  ('${P}', '${PIN1}', 'for_trade'), ('${S}', '${PIN1}', 'for_trade'), ('${K}', '${PIN1}', 'for_trade'),
  ('${B}', '${PIN1}', 'for_trade');
`);

let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok || detail === undefined ? "" : JSON.stringify(detail)); };
const as = async (uid, sql) => {
  await db.exec("begin");
  try {
    await db.exec(uid ? `set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${uid}"}', true)` : "set local role anon");
    return (await db.query(sql)).rows;
  } finally { await db.exec("rollback"); }
};
const refused = async (uid, sql) => { try { await as(uid, sql); return false; } catch { return true; } };

// ── Guards ────────────────────────────────────────────────────────────────────
try { await db.exec(migration); check("stops off staging (no marker bucket)", false); }
catch (e) { check("stops off staging (no marker bucket)", /Not the staging project/.test(e.message), e.message); await db.exec("rollback"); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
await db.exec(`update user_pins set notes = 'x' where user_id = '${A}' and pin_id = '${PIN1}'`);
try { await db.exec(migration); check("stops while a row has private details", false); }
catch (e) { check("stops while a row has private details", /1 user_pins rows have notes/.test(e.message), e.message); await db.exec("rollback"); }
await db.exec(`update user_pins set notes = null`);

// Before 117 the second user can read A's private columns (the exposure).
await db.exec(`update user_pins set notes = 'spare from Paris', purchase_price_gbp = 12 where user_id = '${A}' and pin_id = '${PIN1}'`);
const before = await as(B, `select notes, purchase_price_gbp from user_pins where user_id = '${A}' and notes is not null`);
check("before 117: the old policy exposes private columns (sanity)", before.length === 1);
await db.exec(`update user_pins set notes = null, purchase_price_gbp = null`);

await db.exec(migration);
await db.exec(migration); // safe to re-run

// ── Containment ───────────────────────────────────────────────────────────────
for (const [col, val] of [["notes", "'n'"], ["purchase_price_gbp", "1"], ["current_value_gbp", "1"], ["acquired_date", "current_date"]]) {
  check(`owner can't set ${col}`, await refused(A, `update user_pins set ${col} = ${val} where user_id = '${A}'`));
}
check("owner can't insert a row with notes", await refused(A, `insert into user_pins (user_id, pin_id, status, notes) values ('${A}', '${PIN1}', 'owned', 'n') on conflict do nothing`));
check("service-side writes are refused too", await (async () => { try { await db.exec(`update user_pins set notes = 'n' where user_id = '${A}'`); return false; } catch { return true; } })());
const statusChange = await as(A, `update user_pins set status = 'owned', quantity = 2 where user_id = '${A}' and pin_id = '${PIN1}' returning status`);
check("ordinary status and quantity changes still work", statusChange.length === 1);
const priv = await as(B, `select count(*)::int n from user_pins where user_id <> '${B}'
  and (notes is not null or purchase_price_gbp is not null or current_value_gbp is not null or acquired_date is not null)`);
check("second user: no private details readable on others' rows", priv[0].n === 0, priv);

// ── Functions, as the second user ────────────────────────────────────────────
const traders = (await as(B, `select * from get_pin_trader_ids('PHUK-1') order by 1`)).map(r => r.user_id);
check("get_pin_trader_ids: public, unsuspended, unblocked collectors plus the caller", JSON.stringify(traders) === JSON.stringify([A, B].sort()), traders);
check("get_pin_trader_ids: archived pin not shown to a non-owner", (await as(B, `select * from get_pin_trader_ids('PHUK-2')`)).length === 0);
check("get_pin_trader_ids: archived pin shown to its owner", (await as(A, `select * from get_pin_trader_ids('PHUK-2')`)).length === 1);

const inv = await as(B, `select * from get_for_trade_inventory(null, 500)`);
check("get_for_trade_inventory: only public fields", JSON.stringify(Object.keys(inv[0] ?? {})) === JSON.stringify(["pinhunt_id", "title", "image_url", "collection", "trader_id", "trader_username"]), inv[0]);
check("get_for_trade_inventory: others only, filtered, no archived pins", JSON.stringify(inv.map(r => [r.trader_username, r.pinhunt_id])) === JSON.stringify([["alex", "PHUK-1"]]), inv);
check("get_for_trade_inventory: pin list filter", (await as(B, `select * from get_for_trade_inventory(array['PHUK-2'], 500)`)).length === 0);
check("get_for_trade_inventory: limit clamps to 1", (await as(A, `select * from get_for_trade_inventory(null, 0)`)).length === 1);
check("blocked either way: the blocker doesn't see the blocked user either", !(await as(K, `select * from get_for_trade_inventory(null, 500)`)).some(r => r.trader_id === B));

const coll = await as(B, `select * from get_collector_for_trade_pins('ALEX')`);
check("get_collector_for_trade_pins: pin fields only, no archived pin", JSON.stringify(coll) === JSON.stringify([{ pinhunt_id: "PHUK-1", title: "Figment", image_url: null, collection: "Epcot" }]), coll);
for (const u of ["priv", "sus", "kay"]) {
  check(`get_collector_for_trade_pins: '${u}' shows nothing`, (await as(B, `select * from get_collector_for_trade_pins('${u}')`)).length === 0);
}
await db.exec(`update profiles set age_declined_at = now() where id = '${A}'`);
check("closed as under 18: not listed", (await as(B, `select * from get_for_trade_inventory(null, 500)`)).length === 0);
await db.exec(`update profiles set age_declined_at = null where id = '${A}'`);

for (const fn of ["get_pin_trader_ids('PHUK-1')", "get_for_trade_inventory(null, 10)", "get_collector_for_trade_pins('alex')"]) {
  check(`anon can't call ${fn.split("(")[0]}`, await refused(null, `select * from ${fn}`));
}

// ── Step 2 (deferred file) ───────────────────────────────────────────────────
await db.exec(deferred);
check("after step 2: others' rows are not selectable directly", (await as(B, `select * from user_pins where user_id = '${A}'`)).length === 0);
check("after step 2: own rows still selectable", (await as(A, `select * from user_pins where user_id = '${A}'`)).length === 2);
check("after step 2: the functions still list For Trade pins", (await as(B, `select * from get_for_trade_inventory(null, 500)`)).length === 1);

console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
