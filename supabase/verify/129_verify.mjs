// Migration 129 (scan records 90 days, account deletion records 24 months)
// checked in a throwaway Postgres (PGlite): 128's checks first (its stand-ins
// are reused), then 129 applied on top. Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/129_verify.mjs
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
create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::json->>'sub', '')::uuid $$;
create schema storage; create table storage.buckets (id text primary key);
create table public.profiles (id uuid primary key references auth.users(id) on delete cascade,
  username text, is_app_creator boolean not null default false, age_declined_at timestamptz);
create table public.user_pins (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id) on delete cascade);
create table public.pin_images (id uuid primary key default gen_random_uuid(), uploaded_by uuid, status text);
create table public.community_posts (id uuid primary key default gen_random_uuid(), author_id uuid, photos jsonb not null default '[]');
create table public.post_comments (id uuid primary key default gen_random_uuid(), author_id uuid);
create table public.conversations (id uuid primary key default gen_random_uuid(), participant_a_id uuid, participant_b_id uuid);
create table public.conversation_messages (id uuid primary key default gen_random_uuid(), conversation_id uuid,
  sender_id uuid references public.profiles(id) on delete set null, body text not null,
  message_type text not null default 'text', pin_ids jsonb not null default '[]',
  for_trade_pin_ids jsonb not null default '[]', photo_urls jsonb not null default '[]',
  removed_at timestamptz, created_at timestamptz not null default now());
create table public.message_moderation_events (id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.conversation_messages(id) on delete cascade, action text not null);
create table public.trades (id uuid primary key default gen_random_uuid(),
  initiator_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade, status text not null default 'pending',
  notes text, initiator_carrier text, recipient_carrier text, initiator_tracking text, recipient_tracking text,
  problem_reason text, problem_resolution_note text, updated_at timestamptz not null default now());
create table public.trade_items (id uuid primary key default gen_random_uuid(), trade_id uuid references public.trades(id) on delete cascade,
  user_pin_id uuid, pin_id uuid);
create table public.trade_messages (id uuid primary key default gen_random_uuid(), trade_id uuid references public.trades(id) on delete cascade, sender_id uuid);
create table public.user_reports (id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reported_user_id uuid not null references public.profiles(id) on delete cascade, reason text);
create table public.user_suspensions (user_id uuid primary key references public.profiles(id) on delete cascade, reason text,
  created_at timestamptz not null default now());
create table public.account_deletions (id uuid primary key default gen_random_uuid(), user_id uuid not null,
  status text not null default 'started', details jsonb not null default '{}',
  requested_at timestamptz not null default now(), completed_at timestamptz);
create table public.contributor_ai_usage (id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade, kind text not null,
  image_sha256 text, result jsonb, created_at timestamptz not null default now());
create function public.prepare_account_deletion(p_user uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant execute on function auth.uid() to anon, authenticated;
`);

let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : JSON.stringify(detail)); };
const one = async (sql) => (await db.query(sql)).rows[0];

const m129 = read("supabase/migrations/129_retention_scan_and_deletion_records.sql");
try { await db.exec(m129); check("stops off staging", false); }
catch (e) { check("stops off staging", /Not the staging project/.test(e.message), e.message); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
try { await db.exec(m129); check("needs 128", false); }
catch (e) { check("needs 128", /Migration 128 is not applied/.test(e.message), e.message); }

await db.exec(read("supabase/migrations/128_account_deletion_retention.sql"));
await db.exec(m129);
await db.exec(m129); // re-run is safe

const U = "a0000000-0000-4000-8000-000000000001";
await db.exec(`
insert into auth.users (id) values ('${U}'); insert into public.profiles (id) values ('${U}');
insert into public.contributor_ai_usage (user_id, kind, created_at) values
  ('${U}', 'scan', now() - interval '91 days'), ('${U}', 'scan', now() - interval '200 days'),
  ('${U}', 'scan', now() - interval '89 days'), ('${U}', 'photo_cleanup', now());
insert into public.account_deletions (user_id, status, requested_at, completed_at) values
  (gen_random_uuid(), 'completed', now() - interval '25 months', now() - interval '25 months'),
  (gen_random_uuid(), 'failed',    now() - interval '30 months', null),
  (gen_random_uuid(), 'started',   now() - interval '30 months', null),
  (gen_random_uuid(), 'completed', now() - interval '26 months', now() - interval '20 months'),
  (gen_random_uuid(), 'completed', now(), now()),
  -- Finished but with no completed_at: falls back to requested_at.
  (gen_random_uuid(), 'completed', now() - interval '25 months', null),
  (gen_random_uuid(), 'completed', now() - interval '10 months', null);`);

const p = (await one("select public.run_retention_purge() as r")).r;
check("scan records older than 90 days go; newer ones stay",
  p.scan_records_removed === 2 && Number((await one("select count(*) n from public.contributor_ai_usage")).n) === 2, p);
check("finished deletion records go 24 months after they finished",
  p.deletion_records_removed === 2 && Number((await one("select count(*) n from public.account_deletions")).n) === 5, p);
check("a finished record with no completed_at counts from when it was requested",
  Number((await one("select count(*) n from public.account_deletions where completed_at is null and status = 'completed'")).n) === 1);
check("started and failed deletions stay, however old",
  Number((await one("select count(*) n from public.account_deletions where status in ('started','failed')")).n) === 2);
check("128's counts are still returned",
  ["messages_cleared", "removed_messages_cleared", "moderation_events_removed", "trades_removed", "reports_removed", "holds_removed"].every((k) => p[k] === 0), p);
const again = (await one("select public.run_retention_purge() as r")).r;
check("a re-run removes nothing more", again.scan_records_removed === 0 && again.deletion_records_removed === 0, again);
await db.exec(`insert into public.contributor_ai_usage (user_id, kind, created_at)
  select '${U}', 'scan', now() - interval '100 days' from generate_series(1, 3)`);
const batch = (await one("select public.run_retention_purge(1) as r")).r;
check("batch size is honoured, and the next run carries on",
  batch.scan_records_removed === 1 && (await one("select public.run_retention_purge(5) as r")).r.scan_records_removed === 2, batch);
const priv = await one(`select has_function_privilege('authenticated', 'public.run_retention_purge(integer)', 'execute') as a,
                               has_function_privilege('service_role', 'public.run_retention_purge(integer)', 'execute') as s`);
check("still service role only", priv.a === false && priv.s === true, priv);

// ── Signed-in users can't set or clear the retention dates ──────────────────
const V = "a0000000-0000-4000-8000-000000000002";
await db.exec(`
insert into auth.users (id) values ('${V}'); insert into public.profiles (id) values ('${V}');
insert into public.trades (id, initiator_id, recipient_id, status) values
  ('b0000000-0000-4000-8000-000000000001', '${U}', '${V}', 'completed'),
  ('b0000000-0000-4000-8000-000000000002', '${U}', '${V}', 'completed');
update public.trades set counterparty_deleted_at = now() where id = 'b0000000-0000-4000-8000-000000000002';
insert into public.user_reports (id, reporter_id, reported_user_id, reason) values
  ('c0000000-0000-4000-8000-000000000001', '${U}', '${V}', 'x'), ('c0000000-0000-4000-8000-000000000002', '${V}', '${U}', 'y');
update public.user_reports set account_deleted_at = now() where id = 'c0000000-0000-4000-8000-000000000002';`);
await db.exec("begin");
await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${U}"}', true)`);
await db.exec(`
update public.trades set counterparty_deleted_at = now() - interval '2 years' where id = 'b0000000-0000-4000-8000-000000000001';
update public.trades set counterparty_deleted_at = null where id = 'b0000000-0000-4000-8000-000000000002';
update public.user_reports set account_deleted_at = now() - interval '2 years' where id = 'c0000000-0000-4000-8000-000000000001';
update public.user_reports set account_deleted_at = null where id = 'c0000000-0000-4000-8000-000000000002';
insert into public.trades (id, initiator_id, recipient_id, status, counterparty_deleted_at) values
  ('b0000000-0000-4000-8000-000000000003', '${U}', '${V}', 'pending', now() - interval '2 years');
insert into public.user_reports (id, reporter_id, reported_user_id, reason, account_deleted_at) values
  ('c0000000-0000-4000-8000-000000000003', '${U}', '${V}', 'z', now() - interval '2 years');`);
await db.exec("reset role");
const t = (await db.query("select id, counterparty_deleted_at is not null as set from public.trades order by id")).rows;
const r = (await db.query("select id, account_deleted_at is not null as set from public.user_reports order by id")).rows;
await db.exec("rollback");
check("a signed-in collector can't start, clear or pre-set a trade's 12 months",
  t.map((x) => x.set).join() === "false,true,false", t);
check("a signed-in collector can't start, clear or pre-set a report's 12 months",
  r.map((x) => x.set).join() === "false,true,false", r);
const purgeAsService = (await one("select public.run_retention_purge() as r")).r;
check("the purge (no signed-in user) still works", typeof purgeAsService.trades_removed === "number", purgeAsService);

console.log(fails ? `${fails} check(s) failed` : "All checks passed");
process.exit(fails ? 1 : 0);
