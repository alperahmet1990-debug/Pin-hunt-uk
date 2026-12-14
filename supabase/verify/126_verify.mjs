// Migration 126 (community prices, pooled figures only) checked in a
// throwaway Postgres (PGlite). Loads the real 065 on small stand-ins, applies
// 126, and checks what get_community_prices returns for 1–6 collectors.
// Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/126_verify.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "scripts/package.json"));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated;
create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true)::json->>'sub', '')::uuid $$;
create schema storage; create table storage.buckets (id text primary key);
create table public.profiles (id uuid primary key, created_at timestamptz not null default now() - interval '30 days');
create table public.pins (id uuid primary key default gen_random_uuid(), pinhunt_id text unique);
create table public.user_pins (user_id uuid, pin_id uuid, status text, primary key (user_id, pin_id));
create table public.user_suspensions (user_id uuid primary key);
grant usage on schema public, auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
`);
await db.exec(read("supabase/migrations/065_collector_pin_prices.sql"));

let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : JSON.stringify(detail)); };
const user = (n) => `c0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const VIEWER = user(999);

// Pin PH-n is priced by n collectors (amounts 10, 20, 30, ...).
for (let n = 1; n <= 6; n++) {
  await db.exec(`insert into public.pins (pinhunt_id) values ('PH-${n}')`);
  for (let i = 1; i <= n; i++) {
    const u = user(n * 10 + i);
    await db.exec(`
      insert into public.profiles (id) values ('${u}') on conflict do nothing;
      insert into public.user_pins values ('${u}', (select id from public.pins where pinhunt_id = 'PH-${n}'), 'owned');
      insert into public.collector_pin_prices (user_id, pin_id, currency, amount)
        values ('${u}', (select id from public.pins where pinhunt_id = 'PH-${n}'), 'GBP', ${i * 10});`);
  }
}

const prices = async (viewer = VIEWER) => {
  await db.exec("begin");
  await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${viewer}"}', true)`);
  const r = (await db.query(`select * from public.get_community_prices(array['PH-1','PH-2','PH-3','PH-4','PH-5','PH-6','PH-R','PH-O'], 'GBP') order by pinhunt_id`)).rows;
  await db.exec("rollback");
  return Object.fromEntries(r.map((x) => [x.pinhunt_id, x]));
};

// PH-R: three collectors with pence, for rounding.
await db.exec(`insert into public.pins (pinhunt_id) values ('PH-R')`);
for (const [i, amount] of [[1, 10.4], [2, 12.6], [3, 13.1]]) {
  const u = user(700 + i);
  await db.exec(`
    insert into public.profiles (id) values ('${u}');
    insert into public.user_pins values ('${u}', (select id from public.pins where pinhunt_id = 'PH-R'), 'owned');
    insert into public.collector_pin_prices (user_id, pin_id, currency, amount)
      values ('${u}', (select id from public.pins where pinhunt_id = 'PH-R'), 'GBP', ${amount});`);
}

// PH-O: five collectors, but the outlier trim leaves one (1, 1, 10, 100, 100).
await db.exec(`insert into public.pins (pinhunt_id) values ('PH-O')`);
for (const [i, amount] of [[1, 1], [2, 1], [3, 10], [4, 100], [5, 100]]) {
  const u = user(800 + i);
  await db.exec(`
    insert into public.profiles (id) values ('${u}');
    insert into public.user_pins values ('${u}', (select id from public.pins where pinhunt_id = 'PH-O'), 'owned');
    insert into public.collector_pin_prices (user_id, pin_id, currency, amount)
      values ('${u}', (select id from public.pins where pinhunt_id = 'PH-O'), 'GBP', ${amount});`);
}

const before = await prices();
check("before 126: 1 collector's amount is returned (what 126 removes)", before["PH-1"]?.entries?.length === 1, before["PH-1"]);

// Guard: stops off staging.
const migration = read("supabase/migrations/126_community_prices_pooled_only.sql");
try { await db.exec(migration); check("stops off staging", false); }
catch (e) { check("stops off staging", /Not the staging project/.test(e.message), e.message); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
await db.exec(migration);
await db.exec(migration); // re-run is safe

const after = await prices();
const num = (v) => (v == null ? null : Number(v));
check("1 collector: no row", !after["PH-1"], after["PH-1"]);
check("2 collectors: no row", !after["PH-2"], after["PH-2"]);
check("3 collectors: row with the median only", after["PH-3"] && num(after["PH-3"].median) === 20
  && num(after["PH-3"].low) === 20 && num(after["PH-3"].high) === 20 && after["PH-3"].collector_count === 3, after["PH-3"]);
check("4 collectors: median only (no min or max)", after["PH-4"] && num(after["PH-4"].median) === 25
  && num(after["PH-4"].low) === 25 && num(after["PH-4"].high) === 25, after["PH-4"]);
check("5 collectors: 10th–90th percentile range, as before", after["PH-5"] && num(after["PH-5"].low) === 14
  && num(after["PH-5"].high) === 46 && num(after["PH-5"].low) === num(before["PH-5"].low), after["PH-5"]);
check("6 collectors: same figures as before (already whole pounds)",
  ["median", "low", "high"].every((k) => num(after["PH-6"][k]) === num(before["PH-6"][k])), [before["PH-6"], after["PH-6"]]);
check("rounded to whole pounds (12.60 → 13)", num(after["PH-R"]?.median) === 13 && num(before["PH-R"]?.median) === 12.6, [before["PH-R"], after["PH-R"]]);
check("5 collectors but the trim leaves 1: no row", !after["PH-O"], after["PH-O"]);
check("entries are never returned", Object.values(after).every((r) => r.entries === null), after);
check("every row is 'confident'", Object.values(after).every((r) => r.step === "confident"), after);

// The viewer's own price never counts toward what they see.
// user(31) is one of PH-3's three collectors: for them only 2 others remain.
check("a collector who priced a 3-collector pin sees nothing (2 others)", !(await prices(user(31)))["PH-3"]);
// user(41) is one of PH-4's four: 3 others remain, and the figure is theirs only.
const own4 = (await prices(user(41)))["PH-4"];
check("with 3 others, the figure leaves the viewer's own price out",
  own4 && own4.collector_count === 3 && num(own4.median) === 30, own4);
// Moving one's own price can't move the figure one sees.
const ph4 = async () => num((await prices(user(41)))["PH-4"]?.median);
const seen = [];
for (const amount of [1, 25, 35, 999]) {
  await db.exec(`update public.collector_pin_prices set amount = ${amount}
    where user_id = '${user(41)}' and pin_id = (select id from public.pins where pinhunt_id = 'PH-4')`);
  seen.push(await ph4());
}
check("changing your own price never changes the figure you see", seen.every((m) => m === 30), seen);
await db.exec(`update public.collector_pin_prices set amount = 10
  where user_id = '${user(41)}' and pin_id = (select id from public.pins where pinhunt_id = 'PH-4')`);

// Opt-outs and suspensions still count against the threshold.
await db.exec(`insert into public.collector_price_settings (user_id, include_in_community) values ('${user(31)}', false)`);
check("an opt-out takes a 3-collector pin below the threshold", !(await prices())["PH-3"]);

// Still signed-in only.
try {
  await db.exec("begin; set local role anon");
  await db.query(`select * from public.get_community_prices(array['PH-6'], 'GBP')`);
  check("anon refused", false);
} catch { check("anon refused", true); } finally { await db.exec("rollback"); }

console.log(fails ? `${fails} check(s) failed` : "All checks passed");
process.exit(fails ? 1 : 0);
