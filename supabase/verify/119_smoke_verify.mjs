// Runs supabase/verify/119_smoke.sql (the staging smoke test) unchanged
// against a throwaway Postgres (PGlite), with the same stand-ins as
// 119_verify.mjs, after applying 119. Only the three placeholder values are
// filled in. Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/119_smoke_verify.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "scripts/package.json"));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const migration = read("supabase/migrations/119_per_copy_inventory_expand.sql");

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
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
await db.exec(migration);
const smoke = read("supabase/verify/119_smoke.sql")
  .replace("'00000000-0000-0000-0000-000000000000'", `'${A}'`)
  .replace("'PHUK-00000001'", "'PH-1'")
  .replace("'PHUK-00000002'", "'PH-2'");
const results = await db.exec(smoke);
const out = results.flatMap(r => r.rows ?? []).map(r => r.result).filter(Boolean);
console.log(out.join("\n") || "no result");
const leftover = (await db.query("select count(*)::int as n from public.user_pins")).rows[0].n;
console.log(leftover === 0 ? "ok   rolled back (no rows left)" : `FAIL ${leftover} rows left`);
if (!out.some(s => s.startsWith("SMOKE OK")) || leftover !== 0) process.exit(1);
