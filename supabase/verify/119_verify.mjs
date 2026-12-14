// Migration 119 (per-copy inventory, expand) checked in a throwaway Postgres
// (PGlite). Loads the real 036 (set_user_pin_status), 044 (bulk) and 067
// (locations) files on top of small stand-ins for 001/002/006, then:
//   - the guards, the backfill and its parity, a re-run;
//   - every row of the legacy adapter table, called as a signed-in user
//     through the unchanged set_user_pin_status (what old builds do);
//   - the new set_user_pin_holding(s) functions and their refusals;
//   - direct owner writes (RLS 002) and every CHECK;
//   - the location trigger; a second user can't write someone else's row;
//   - the temporary no-split CHECK and its deferred removal.
// Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/119_verify.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "scripts/package.json"));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const migration = read("supabase/migrations/119_per_copy_inventory_expand.sql");
const deferred = read("supabase/migrations/131_allow_split_rows.sql"); // the deferred step, now migration 131

const A = "a1111111-1111-4111-8111-111111111111";
const B = "b2222222-2222-4222-8222-222222222222";
const pin = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ARCHIVED = 99;

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated;
create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
create schema storage; create table storage.buckets (id text primary key);
create function public.set_updated_at() returns trigger language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
create table public.pins (id uuid primary key, pinhunt_id text unique, is_searchable boolean not null default true);
create table public.user_pins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pin_id uuid not null references public.pins(id),
  status text not null check (status in ('owned','wanted','for_trade','traded')),
  notes text, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (user_id, pin_id));
create trigger user_pins_updated_at before update on public.user_pins for each row execute function public.set_updated_at();
alter table public.user_pins enable row level security;
create policy "user_pins_select_own" on public.user_pins for select using (user_id = auth.uid());
create policy "user_pins_insert_own" on public.user_pins for insert with check (user_id = auth.uid());
create policy "user_pins_update_own" on public.user_pins for update using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "user_pins_delete_own" on public.user_pins for delete using (user_id = auth.uid());
create policy "user_pins_for_trade_read" on public.user_pins for select to authenticated using (status = 'for_trade');
grant usage on schema public, auth to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
insert into auth.users values ('${A}'), ('${B}');
`);
await db.exec(read("supabase/migrations/036_user_pin_quantity.sql"));
await db.exec(read("supabase/migrations/044_bulk_user_pin_status.sql"));
await db.exec(read("supabase/migrations/067_pin_locations.sql"));
await db.exec(`grant select, insert, update, delete on all tables in schema public to authenticated;`);
for (let n = 1; n <= 40; n++) await db.exec(`insert into public.pins values ('${pin(n)}', 'PH-${n}', true)`);
await db.exec(`insert into public.pins values ('${pin(ARCHIVED)}', 'PH-${ARCHIVED}', false)`);

let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok || detail === undefined ? "" : JSON.stringify(detail)); };
const as = async (uid, sql, params) => {
  await db.exec("begin");
  try {
    await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${uid}"}', true)`);
    const r = (await db.query(sql, params)).rows;
    await db.exec("commit");
    return r;
  } catch (e) { await db.exec("rollback"); throw e; }
};
const fails_with = async (uid, sql, re) => {
  try { await as(uid, sql); return false; } catch (e) { return re ? re.test(e.message) : true; }
};
const row = async (uid, n) => (await db.query(
  `select status, quantity, total_owned_qty as t, for_trade_qty as f, iso as i, iso_note
     from public.user_pins where user_id = $1 and pin_id = $2`, [uid, pin(n)])).rows[0];
const legacy = (uid, n, status, q = 1) => as(uid, `select public.set_user_pin_status('PH-${n}', '${status}', ${q})`);
const holding = (uid, n, t, f, i, note = null) =>
  as(uid, `select public.set_user_pin_holding('PH-${n}', ${t}, ${f}, ${i}, ${note === null ? "null" : `'${note}'`})`);
const same = (r, exp) => Object.entries(exp).every(([k, v]) => r?.[k] === v);

// ── Seed through the old RPC, before 119 ─────────────────────────────────────
await legacy(A, 1, "owned", 3);
await legacy(A, 2, "for_trade", 2);
await legacy(A, 3, "wanted");
await legacy(A, 4, "owned", 1);
await legacy(B, 1, "for_trade", 1);
await db.exec(`alter table public.user_pins disable trigger user_pins_updated_at; update public.user_pins set updated_at = '2026-01-01' where user_id = '${A}'; alter table public.user_pins enable trigger user_pins_updated_at`);
await db.exec(`insert into public.collection_places (id, user_id, name) values ('${pin(500)}', '${A}', 'Book')`);
await db.exec(`insert into public.user_pin_locations (user_id, pin_id, place_id) values ('${A}', '${pin(1)}', '${pin(500)}'), ('${A}', '${pin(4)}', '${pin(500)}')`);
const before = (await db.query("select user_id, pin_id, status, quantity from public.user_pins order by 1, 2")).rows;

// ── Guards ───────────────────────────────────────────────────────────────────
try { await db.exec(migration); check("stops off staging", false); }
catch (e) { check("stops off staging", /Not the staging project/.test(e.message), e.message); await db.exec("rollback"); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
await db.exec(`insert into public.user_pins (user_id, pin_id, status) values ('${B}', '${pin(2)}', 'traded')`);
try { await db.exec(migration); check("stops on a 'traded' row", false); }
catch (e) { check("stops on a 'traded' row", /status other than/.test(e.message), e.message); await db.exec("rollback"); }
await db.exec(`update public.user_pins set status = 'owned', quantity = 1000 where user_id = '${B}' and pin_id = '${pin(2)}'`);
try { await db.exec(migration); check("stops on quantity > 999", false); }
catch (e) { check("stops on quantity > 999", /above 999/.test(e.message), e.message); await db.exec("rollback"); }
await db.exec(`delete from public.user_pins where user_id = '${B}' and pin_id = '${pin(2)}'`);
check("nothing changed when stopped", (await db.query("select count(*)::int as n from information_schema.columns where table_name = 'user_pins' and column_name = 'total_owned_qty'")).rows[0].n === 0);

// ── Apply, backfill, parity ──────────────────────────────────────────────────
await db.exec(migration);
check("backfill: owned x3", same(await row(A, 1), { t: 3, f: 0, i: false, status: "owned", quantity: 3 }));
check("backfill: For Trade x2 = 2 for trade", same(await row(A, 2), { t: 2, f: 2, i: false, status: "for_trade", quantity: 2 }));
check("backfill: wanted = ISO only", same(await row(A, 3), { t: 0, f: 0, i: true, status: "wanted" }));
const after = (await db.query("select user_id, pin_id, status, quantity from public.user_pins order by 1, 2")).rows;
check("legacy status/quantity unchanged on every row", JSON.stringify(before) === JSON.stringify(after));
check("backfill keeps updated_at", (await db.query(`select count(*)::int as n from public.user_pins where user_id = '${A}' and updated_at <> '2026-01-01'`)).rows[0].n === 0);
await db.exec(migration);
check("re-run safe (parity still holds)", same(await row(A, 2), { t: 2, f: 2 }));
check("old 067 trigger replaced", (await db.query("select count(*)::int as n from pg_trigger where tgname = 'user_pins_clear_location_when_wanted'")).rows[0].n === 0);

// ── Adapter: old builds through set_user_pin_status ──────────────────────────
// Fresh pins 10+ for each case.
await legacy(A, 10, "owned", 2);
check("owned q, no row → t=q", same(await row(A, 10), { t: 2, f: 0, i: false, status: "owned", quantity: 2 }));
await legacy(A, 11, "for_trade", 3);
check("for_trade q, no row → all for trade", same(await row(A, 11), { t: 3, f: 3, i: false, status: "for_trade", quantity: 3 }));
await legacy(A, 12, "wanted");
check("wanted, no row → ISO only", same(await row(A, 12), { t: 0, f: 0, i: true, status: "wanted" }));
await legacy(A, 12, "owned", 1);
check("owned on ISO only → got it, ISO off", same(await row(A, 12), { t: 1, i: false, status: "owned" }));
await holding(A, 13, 2, 0, true, "upgrade");
await legacy(A, 13, "owned", 3);
check("owned q on Owned + ISO → copies change, ISO and note kept", same(await row(A, 13), { t: 3, f: 0, i: true, iso_note: "upgrade", status: "owned", quantity: 3 }));
await legacy(A, 13, "owned", 3);
check("same status and q → no change", same(await row(A, 13), { t: 3, i: true, iso_note: "upgrade" }));
await legacy(A, 13, "for_trade", 3);
check("for_trade on Owned + ISO → all for trade, ISO off, note gone", same(await row(A, 13), { t: 3, f: 3, i: false, iso_note: null }));
await legacy(A, 13, "owned", 3);
check("owned on all-For-Trade → off trade", same(await row(A, 13), { t: 3, f: 0, i: false, status: "owned" }));
await legacy(A, 11, "for_trade", 2);
check("for_trade q on f=t → t=f=q", same(await row(A, 11), { t: 2, f: 2 }));
await legacy(A, 10, "wanted");
check("wanted on owned → ISO only", same(await row(A, 10), { t: 0, f: 0, i: true, status: "wanted", quantity: 1 }));
await legacy(A, 10, "none");
check("none → row deleted", (await row(A, 10)) === undefined);
await legacy(A, 14, "owned", 5000);
check("legacy quantity clamped at 999", same(await row(A, 14), { t: 999, quantity: 999 }));
check("traded refused", await fails_with(A, "select public.set_user_pin_status('PH-14', 'traded', 1)"));
check("bulk 044 goes through the adapter", JSON.stringify((await as(A, `select public.set_user_pin_statuses('[{"pinhunt_id":"PH-15","status":"for_trade","quantity":2},{"pinhunt_id":"nope","status":"owned"}]'::jsonb) as r`))[0].r.map((x) => x.pinhunt_id)) === '["nope"]'
  && same(await row(A, 15), { t: 2, f: 2 }));

// ── New functions ────────────────────────────────────────────────────────────
await holding(A, 20, 3, 0, false);
check("holding: 3 kept", same(await row(A, 20), { t: 3, f: 0, i: false, status: "owned", quantity: 3 }));
await holding(A, 20, 3, 3, false);
check("holding: all 3 for trade", same(await row(A, 20), { t: 3, f: 3, status: "for_trade", quantity: 3 }));
check("holding: split refused while 119's CHECK is on", await fails_with(A, "select public.set_user_pin_holding('PH-20', 3, 1, false, null)", /PH_SPLIT_NOT_ENABLED/));
check("holding: ISO + For Trade refused", await fails_with(A, "select public.set_user_pin_holding('PH-20', 3, 3, true, null)", /cannot also be on your ISO/));
check("holding: for_trade > total refused", await fails_with(A, "select public.set_user_pin_holding('PH-20', 1, 2, false, null)"));
check("holding: negative refused", await fails_with(A, "select public.set_user_pin_holding('PH-20', -1, 0, false, null)"));
check("holding: 1000 refused", await fails_with(A, "select public.set_user_pin_holding('PH-20', 1000, 0, false, null)"));
check("holding: note without ISO refused", await fails_with(A, "select public.set_user_pin_holding('PH-20', 1, 0, false, 'x')"));
check("holding: 61-char note refused", await fails_with(A, `select public.set_user_pin_holding('PH-20', 1, 0, true, '${"x".repeat(61)}')`));
check("holding: archived pin refused when not held", await fails_with(A, `select public.set_user_pin_holding('PH-${ARCHIVED}', 1, 0, false, null)`, /unknown pin/));
await db.exec(`insert into public.user_pins (user_id, pin_id, status, quantity) values ('${A}', '${pin(ARCHIVED)}', 'owned', 1)`);
await holding(A, ARCHIVED, 2, 0, false);
check("holding: archived pin already held can change", same(await row(A, ARCHIVED), { t: 2 }));
await holding(A, 21, 0, 0, true, "  ");
check("holding: ISO only, blank note → null", same(await row(A, 21), { t: 0, i: true, iso_note: null, status: "wanted" }));
await holding(A, 21, 0, 0, false);
check("holding: all zero, no ISO → deleted", (await row(A, 21)) === undefined);
await holding(A, 21, 0, 0, false);
check("holding: deleting a missing row is a no-op", (await row(A, 21)) === undefined);
const bulk = (await as(A, `select public.set_user_pin_holdings('[{"pinhunt_id":"PH-22","total_owned_qty":2,"for_trade_qty":2},{"pinhunt_id":"PH-23","total_owned_qty":2,"for_trade_qty":5}]'::jsonb) as r`))[0].r;
check("bulk holdings: good item applied, bad item returned", bulk.length === 1 && bulk[0].pinhunt_id === "PH-23" && same(await row(A, 22), { t: 2, f: 2 }), bulk);
check("bulk: over 500 refused", await fails_with(A, `select public.set_user_pin_holdings((select jsonb_agg(jsonb_build_object('pinhunt_id','PH-1','total_owned_qty',1)) from generate_series(1,501)))`, /500/));
check("anon cannot call holding", await (async () => {
  await db.exec("begin"); try { await db.exec("set local role anon"); await db.query("select public.set_user_pin_holding('PH-1', 1, 0, false, null)"); return false; } catch { return true; } finally { await db.exec("rollback"); }
})());
const repeat = async () => { for (let k = 0; k < 5; k++) await holding(A, 24, 2, 0, false); return row(A, 24); };
check("repeated identical writes are idempotent", same(await repeat(), { t: 2, f: 0, quantity: 2 }));

// ── Direct owner writes (RLS 002) and the CHECKs ─────────────────────────────
await as(A, `update public.user_pins set total_owned_qty = 4 where user_id = '${A}' and pin_id = '${pin(24)}'`);
check("direct split write derives legacy columns", same(await row(A, 24), { t: 4, status: "owned", quantity: 4 }));
await as(A, `update public.user_pins set status = 'for_trade', quantity = 4 where user_id = '${A}' and pin_id = '${pin(24)}'`);
check("direct legacy write goes through the adapter", same(await row(A, 24), { t: 4, f: 4, status: "for_trade" }));
for (const [name, set] of [
  ["for_trade > total", "for_trade_qty = 9"],
  ["negative total", "total_owned_qty = -1, for_trade_qty = 0"],
  ["empty row (no copies, no ISO)", "total_owned_qty = 0, for_trade_qty = 0"],
  ["ISO with For Trade copies", "iso = true"],
  ["split row while CHECK is on", "for_trade_qty = 1"],
]) check(`CHECK: ${name} refused`, await fails_with(A, `update public.user_pins set ${set} where user_id = '${A}' and pin_id = '${pin(24)}'`));
await as(A, `update public.user_pins set iso_note = 'x' where user_id = '${A}' and pin_id = '${pin(24)}'`);
check("iso_note without ISO is cleared by the trigger", same(await row(A, 24), { iso_note: null }));
check("second user cannot change A's row", (await as(B, `update public.user_pins set total_owned_qty = 50 where user_id = '${A}' and pin_id = '${pin(24)}' returning 1`)).length === 0
  && same(await row(A, 24), { t: 4 }));
check("second user cannot set A's holding through the function (writes own row)", await (async () => {
  await holding(B, 24, 1, 0, false);
  return same(await row(A, 24), { t: 4 }) && same(await row(B, 24), { t: 1 });
})());

// ── Location trigger ─────────────────────────────────────────────────────────
await holding(A, 1, 0, 0, true);
check("location cleared when the last copy goes (ISO kept)", (await db.query(`select count(*)::int as n from public.user_pin_locations where pin_id = '${pin(1)}'`)).rows[0].n === 0);
await holding(A, 4, 1, 0, true);
check("location kept on Owned + ISO", (await db.query(`select count(*)::int as n from public.user_pin_locations where pin_id = '${pin(4)}'`)).rows[0].n === 1);
await legacy(A, 4, "wanted");
check("location cleared by an old build's 'wanted'", (await db.query(`select count(*)::int as n from public.user_pin_locations where pin_id = '${pin(4)}'`)).rows[0].n === 0);

// ── Migration 131: allow split rows (only after 122 and minimum level 2) ────
try { await db.exec(deferred); check("deferred step refuses while the 006 read policy exists", false); }
catch (e) { check("deferred step refuses while the 006 read policy exists", /not applied yet/.test(e.message), e.message); await db.exec("rollback"); }
await db.exec(`drop policy "user_pins_for_trade_read" on public.user_pins`); // #1092 step 2 (migration 122)
await db.exec(`create table public.client_requirements (platform text primary key, min_api_level integer not null default 1);
  insert into public.client_requirements values ('all', 1)`); // 118 stand-in
try { await db.exec(deferred); check("131 refuses while the minimum API level is below 2", false); }
catch (e) { check("131 refuses while the minimum API level is below 2", /minimum API level is below 2/.test(e.message), e.message); }
await db.exec(`update public.client_requirements set min_api_level = 2 where platform = 'all'`);
await db.exec(deferred);
await db.exec(deferred); // re-run is safe
check("131 drops the no-split CHECK", (await db.query(`select count(*)::int as n from pg_constraint where conname = 'user_pins_no_split_yet'`)).rows[0].n === 0);
await holding(A, 30, 3, 1, false);
check("after deferred step: keep 2, trade 1", same(await row(A, 30), { t: 3, f: 1, status: "for_trade", quantity: 3 }));
await legacy(A, 30, "for_trade", 2);
check("old build -1 on a split row removes a kept copy", same(await row(A, 30), { t: 2, f: 1 }));
await legacy(A, 30, "for_trade", 1);
check("old build to 1 → the For Trade copy stays", same(await row(A, 30), { t: 1, f: 1 }));
await holding(A, 31, 3, 1, false);
await legacy(A, 31, "owned", 3);
check("old build 'owned' on a split row → all kept", same(await row(A, 31), { t: 3, f: 0, status: "owned" }));

// ── 131 rollback ─────────────────────────────────────────────────────────────
const rollback131 = read("supabase/verify/131_rollback.sql");
await holding(A, 33, 3, 1, false); // a split row: keep 2, trade 1
try { await db.exec(rollback131); check("131 rollback refuses while a split row exists", false); }
catch (e) { check("131 rollback refuses while a split row exists", /split rows exist/.test(e.message), e.message); }
check("…and leaves the split row as it was", same(await row(A, 33), { t: 3, f: 1 }) && (await db.query(`select count(*)::int as n from pg_constraint where conname = 'user_pins_no_split_yet'`)).rows[0].n === 0);
await db.exec(`update public.user_pins set for_trade_qty = 0 where for_trade_qty > 0 and for_trade_qty < total_owned_qty`);
await db.exec(rollback131);
check("131 rollback puts the no-split CHECK back when no split row exists", (await db.query(`select count(*)::int as n from pg_constraint where conname = 'user_pins_no_split_yet'`)).rows[0].n === 1);
let blocked = false;
try { await holding(A, 32, 3, 1, false); } catch (e) { blocked = /PH_SPLIT_NOT_ENABLED|no_split/.test(e.message); }
check("…and splits are refused again", blocked);

// ── 131 production copy ──────────────────────────────────────────────────────
const prod131 = read("supabase/verify/production-rollout/131_allow_split_rows.PRODUCTION.sql");
try { await db.exec(prod131); check("131 production copy refuses staging", false); }
catch (e) { check("131 production copy refuses staging", /This is the staging project/.test(e.message), e.message); }
await db.exec("delete from storage.buckets where id = 'pinhunt-staging-marker'");
try { await db.exec(prod131); check("131 production copy refuses without the project marker", false); }
catch (e) { check("131 production copy refuses without the project marker", /pinhunt_environment\(\) is missing/.test(e.message), e.message); }
await db.exec("create function public.pinhunt_environment() returns text language sql as $$ select 'production' $$");
await db.exec(prod131);
check("131 production copy on production drops the CHECK", (await db.query(`select count(*)::int as n from pg_constraint where conname = 'user_pins_no_split_yet'`)).rows[0].n === 0);

console.log(fails ? `\n${fails} check(s) FAILED` : "\nAll checks passed");
process.exit(fails ? 1 : 0);
