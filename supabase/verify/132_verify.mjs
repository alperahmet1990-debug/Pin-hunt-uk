// Migration 132 (account-deletion retention follow-ups) checked in a
// throwaway Postgres (PGlite): applies the real 128, 129 and 130 (as applied
// on 14 Dec) on stand-ins, then 132, and checks what 132 changes.
// Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/132_verify.mjs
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
  username text, is_app_creator boolean not null default false, is_admin boolean not null default false, age_declined_at timestamptz);
create function public.is_admin() returns boolean language sql stable security definer as $$ select coalesce((select is_admin from public.profiles where id = auth.uid()), false) $$;
create table public.user_pins (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id) on delete cascade);
create table public.pin_images (id uuid primary key default gen_random_uuid(), uploaded_by uuid, status text);
create table public.community_posts (id uuid primary key default gen_random_uuid(), author_id uuid references public.profiles(id) on delete set null, photos jsonb not null default '[]');
create table public.post_comments (id uuid primary key default gen_random_uuid(), post_id uuid references public.community_posts(id) on delete cascade, author_id uuid references public.profiles(id) on delete set null);
create table public.post_reports (id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.community_posts(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text, created_at timestamptz not null default now(), unique (post_id, reporter_id));
create table public.comment_reports (id uuid primary key default gen_random_uuid(),
  comment_id uuid not null references public.post_comments(id) on delete cascade,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reason text, created_at timestamptz not null default now(), unique (comment_id, reporter_id));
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
  reported_user_id uuid not null references public.profiles(id) on delete cascade,
  message_id uuid references public.conversation_messages(id) on delete cascade, reason text, created_at timestamptz not null default now());
create table public.user_suspensions (user_id uuid primary key references public.profiles(id) on delete cascade, reason text,
  created_at timestamptz not null default now());
create table public.account_deletions (id uuid primary key default gen_random_uuid(), user_id uuid not null,
  status text not null default 'started', details jsonb not null default '{}',
  requested_at timestamptz not null default now(), completed_at timestamptz);
create table public.contributor_ai_usage (id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade, kind text not null,
  image_sha256 text, result jsonb, created_at timestamptz not null default now());
grant usage on schema public, auth to authenticated, service_role;
grant select, insert, delete on public.post_reports, public.comment_reports, public.user_reports to authenticated;
grant select, delete on public.community_posts, public.post_comments to authenticated;
grant execute on function auth.uid(), public.is_admin() to authenticated;
create function public.prepare_account_deletion(p_user uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;
`);

let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : JSON.stringify(detail)); };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const n = async (sql, p) => Number((await one(sql, p)).n);
const id = (k) => `a0000000-0000-4000-8000-${String(k).padStart(12, "0")}`;
const [ADMIN, ANA, BEN, CAT] = [1, 2, 3, 4].map(id);
const as = async (user, sql) => {
  await db.exec("begin");
  try {
    await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${user}"}', true)`);
    const r = await db.query(sql);
    await db.exec("commit");
    return r;
  } catch (e) { await db.exec("rollback"); throw e; }
};


const m132 = read("supabase/migrations/132_account_deletion_followups.sql");
const p132 = read("supabase/verify/production-rollout/132_account_deletion_followups.PRODUCTION.sql");
try { await db.exec(p132); check("production copy: stops without the project marker", false); }
catch (e) { check("production copy: stops without the project marker", /pinhunt_environment\(\) is missing/.test(e.message), e.message); }
await db.exec("create function public.pinhunt_environment() returns text language sql as $$ select 'staging' $$");
try { await db.exec(p132); check("production copy: stops on a project that isn't production", false); }
catch (e) { check("production copy: stops on a project that isn't production", /not production/.test(e.message), e.message); }
try { await db.exec(m132); check("stops off staging", false); }
catch (e) { check("stops off staging", /Not the staging project/.test(e.message), e.message); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
try { await db.exec(p132); check("production copy: stops on staging", false); }
catch (e) { check("production copy: stops on staging", /This is the staging project/.test(e.message), e.message); }
try { await db.exec(m132); check("needs 128–130", false); }
catch (e) { check("needs 128–130", /128–130 are not applied/.test(e.message), e.message); }
await db.exec(`
alter table auth.users add column email_confirmed_at timestamptz;
alter table public.user_suspensions add column suspended_by uuid;
create function public.handle_new_user() returns trigger language plpgsql security definer as $f$
begin insert into public.profiles (id) values (new.id) on conflict do nothing; return new; end $f$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();`);
for (const m of ["128_account_deletion_retention", "129_retention_scan_and_deletion_records", "130_closed_reports_kept"]) {
  await db.exec(read(`supabase/migrations/${m}.sql`));
}
const snapshot = async () => JSON.stringify((await db.query(`
  select p.oid::regprocedure::text as fn, pg_get_functiondef(p.oid) as def, p.proacl::text as acl
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'pinhunt_private') and p.proname <> 'pinhunt_environment' -- the test's project marker
  union all
  select 'trigger ' || tgname || ' on ' || tgrelid::regclass::text, tgenabled::text, null
    from pg_trigger where not tgisinternal
   order by 1`)).rows);
const before132 = await snapshot();
await db.exec(m132);
await db.exec(m132); // re-run is safe
const after132 = await snapshot();
check("the hold trigger is on auth.users, not profiles",
  await n("select count(*) n from pg_trigger where tgname = 'pinhunt_apply_moderation_holds'") === 1
  && await n("select count(*) n from pg_trigger where tgname = 'profiles_apply_moderation_holds'") === 0);

// ── Holds wait for a confirmed address ──────────────────────────────────────
await db.exec(`
insert into public.moderation_holds (email_hash, kind, reason, held_since, expires_at) values
  (pinhunt_private.moderation_email_hash('cat@example.test'), 'suspension', 'scam attempts', now(), now() + interval '1 year'),
  (pinhunt_private.moderation_email_hash('dan@example.test'), 'under_18', null, now(), now() + interval '1 year');`);
const signUp = async (u, email, confirmed) => {
  // The profile comes from the sign-up trigger (on_auth_user_created, as in
  // 056), not from this helper: holds need it, so this checks trigger order.
  await db.query("insert into auth.users (id, email, email_confirmed_at) values ($1, $2, $3)", [u, email, confirmed ? new Date().toISOString() : null]);
};
const [C1, C2, D1, J1, F1] = [21, 22, 23, 24, 25].map(id);
await signUp(C1, " Cat@Example.test ", false);
check("an unconfirmed sign-up with a held address gets nothing",
  await n(`select count(*) n from public.user_suspensions where user_id = '${C1}'`) === 0);
await db.query("update auth.users set email_confirmed_at = now() where id = $1", [C1]);
const s1 = await one(`select reason from public.user_suspensions where user_id = '${C1}'`);
check("confirming the address applies the hold, with a fixed reason", s1?.reason === "Carried over from a deleted account.", s1);
await db.query("insert into auth.users (id, email, email_confirmed_at) values ($1, 'cat@example.test', now())", [C2]);
check("the hold trigger runs after the sign-up trigger (name order, as in Postgres)",
  (await db.query("select tgname from pg_trigger where tgrelid = 'auth.users'::regclass and not tgisinternal order by tgname")).rows.map((r) => r.tgname).join() === "on_auth_user_created,pinhunt_apply_moderation_holds");
const DAN0 = id(26);
await signUp(DAN0, "dan@example.test", true);
check("an under-18 hold on a sign-up confirmed at once closes the profile the sign-up trigger made",
  (await one(`select age_declined_at is not null as d from public.profiles where id = '${DAN0}'`)).d === true);
check("a sign-up confirmed at once gets the hold",
  await n(`select count(*) n from public.user_suspensions where user_id = '${C2}'`) === 1);
await signUp(J1, "jo@example.test", true);
await db.query("update auth.users set email = 'dan@example.test' where id = $1", [J1]);
check("changing a confirmed address to a held one applies the hold",
  (await one(`select age_declined_at is not null as d from public.profiles where id = '${J1}'`)).d === true);
// An expired hold applies nothing, even on a later confirmation.
await db.exec(`insert into public.moderation_holds (email_hash, kind, reason, held_since, expires_at) values
  (pinhunt_private.moderation_email_hash('old@example.test'), 'suspension', 'x', now() - interval '2 years', now() - interval '1 day')`);
const OLD1 = id(27);
await signUp(OLD1, "old@example.test", false);
await db.query("update auth.users set email_confirmed_at = now() where id = $1", [OLD1]);
check("an expired hold applies nothing when the address is confirmed",
  await n(`select count(*) n from public.user_suspensions where user_id = '${OLD1}'`) === 0);
// An account already suspended keeps its own suspension (on conflict do nothing).
const SUS1 = id(28);
await signUp(SUS1, "sus@example.test", true);
await db.query("insert into public.user_suspensions (user_id, reason) values ($1, 'own reason')", [SUS1]);
await db.query("update auth.users set email = 'cat@example.test' where id = $1", [SUS1]);
check("an account already suspended keeps its own suspension when a hold matches",
  (await one(`select reason from public.user_suspensions where user_id = '${SUS1}'`)).reason === "own reason");
await signUp(F1, "fay@example.test", true);
check("a new address is not affected",
  await n(`select count(*) n from public.user_suspensions where user_id = '${F1}'`) === 0);
await db.exec("alter table public.moderation_holds rename to moderation_holds_x");
await signUp(D1, "dan@example.test", true);
check("sign-up still works if the hold check errors", await n(`select count(*) n from public.profiles where id = '${D1}'`) === 1);
await db.exec("alter table public.moderation_holds_x rename to moderation_holds");

// ── App requests are clients, signed in or not ─────────────────────────────
for (const u of [ANA, BEN]) {
  await db.query("insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now()) on conflict do nothing", [u, `${u}@example.test`]);
  await db.query("insert into public.profiles (id) values ($1) on conflict do nothing", [u]);
}
await db.exec(`insert into public.trades (id, initiator_id, recipient_id, status) values ('${id(600)}', '${ANA}', '${BEN}', 'completed')`);
await db.exec(`grant select, insert, update on public.trades to anon, authenticated`);
for (const [who, claims, role] of [["anon", '{"role":"anon"}', "anon"], ["signed in", `{"sub":"${ANA}","role":"authenticated"}`, "authenticated"]]) {
  for (const [what, sql] of [
    ["remove a collector", `update public.trades set initiator_id = null where id = '${id(600)}'`],
    ["start a trade's clock", `update public.trades set counterparty_deleted_at = now() - interval '2 years' where id = '${id(600)}'`],
  ]) {
    await db.exec("begin");
    await db.exec(`set local role ${role}; select set_config('request.jwt.claims', '${claims}', true)`);
    let refused;
    try {
      await db.query(sql);
      await db.exec("reset role; select set_config('request.jwt.claims', '', true)");
      refused = (await one(`select counterparty_deleted_at is null and initiator_id is not null as ok from public.trades where id = '${id(600)}'`)).ok;
    } catch (e) { refused = /keeps both collectors|parties_present/.test(e.message); }
    await db.exec("rollback");
    check(`${who}: can't ${what}`, refused === true);
  }
}

// The report guard (now SECURITY DEFINER), for app requests signed in or not.
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(650)}', '${ANA}', '${BEN}', 'spam')`);
await db.exec(`grant select, insert, update on public.user_reports to anon, authenticated`);
for (const [who, claims, role] of [["anon", '{"role":"anon"}', "anon"], ["signed in", `{"sub":"${ANA}","role":"authenticated"}`, "authenticated"]]) {
  for (const [what, sql] of [
    ["remove a collector from a report", `update public.user_reports set reported_user_id = null where id = '${id(650)}'`],
    ["start a report's clock", `update public.user_reports set account_deleted_at = now() - interval '2 years' where id = '${id(650)}'`],
    ["file a report with its clock already started", `insert into public.user_reports (id, reporter_id, reported_user_id, reason, account_deleted_at) values ('${id(651)}', '${ANA}', '${BEN}', 'spam', now() - interval '2 years')`],
  ]) {
    await db.exec("begin");
    await db.exec(`set local role ${role}; select set_config('request.jwt.claims', '${claims}', true)`);
    let refused;
    try {
      await db.query(sql);
      await db.exec("reset role; select set_config('request.jwt.claims', '', true)");
      refused = (await one(`select bool_and(account_deleted_at is null and reported_user_id is not null) as ok from public.user_reports where id in ('${id(650)}', '${id(651)}')`)).ok;
    } catch (e) { refused = /keeps both collectors|parties_present/.test(e.message); }
    await db.exec("rollback");
    check(`${who}: can't ${what}`, refused === true);
  }
}

// The message guard (now SECURITY DEFINER), for app requests signed in or not.
await db.exec(`insert into public.conversation_messages (id, sender_id, body) values ('${id(660)}', '${ANA}', 'hi')`);
await db.exec(`grant select, insert, update on public.conversation_messages to anon, authenticated`);
for (const [who, claims, role] of [["anon", '{"role":"anon"}', "anon"], ["signed in", `{"sub":"${ANA}","role":"authenticated"}`, "authenticated"]]) {
  for (const [what, sql] of [
    ["start a message's 90 days", `update public.conversation_messages set sender_deleted_at = now() - interval '1 year' where id = '${id(660)}'`],
    ["mark a message cleared", `update public.conversation_messages set text_cleared_at = now() where id = '${id(660)}'`],
    ["send a message with its clock already started", `insert into public.conversation_messages (id, sender_id, body, sender_deleted_at) values ('${id(661)}', '${ANA}', 'x', now() - interval '1 year')`],
  ]) {
    await db.exec("begin");
    await db.exec(`set local role ${role}; select set_config('request.jwt.claims', '${claims}', true)`);
    let refused;
    try {
      await db.query(sql);
      await db.exec("reset role; select set_config('request.jwt.claims', '', true)");
      refused = (await one(`select bool_and(sender_deleted_at is null and text_cleared_at is null) as ok from public.conversation_messages where id in ('${id(660)}', '${id(661)}')`)).ok;
    } catch (e) { refused = false; }
    await db.exec("rollback");
    check(`${who}: can't ${what}`, refused === true);
  }
}

// A service-role request (the API's) is not a client: the purge runs.
await db.exec("begin");
await db.exec(`set local role service_role; select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
let svc = null;
try { svc = (await one("select public.run_retention_purge() as r")).r; } catch (e) { svc = e.message; }
await db.exec("rollback");
check("a service-role request runs the purge", typeof svc === "object" && svc !== null && "trades_removed" in svc, svc);

// ── Service-role functions check the caller ─────────────────────────────────
for (const [fn, sig, call] of [
  ["prepare_account_deletion", "uuid", `select public.prepare_account_deletion('${BEN}')`],
  ["run_retention_purge", "integer", "select public.run_retention_purge()"],
]) {
  await db.exec("begin");
  await db.exec(`grant execute on function public.${fn}(${sig}) to authenticated; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${ANA}","role":"authenticated"}', true)`);
  let refused = false;
  try { await db.query(call); } catch (e) { refused = /Service role only/.test(e.message); }
  await db.exec("rollback");
  check(`${fn} refuses an app request even if it were granted`, refused);
}

// The purge (no app request) still runs every step from 130.
const p = (await one("select public.run_retention_purge() as r")).r;
const keys = ["messages_cleared", "removed_messages_cleared", "moderation_events_removed", "trades_removed", "reports_removed",
  "holds_removed", "scan_records_removed", "deletion_records_removed", "closed_reports_removed", "archive_failures"];
check("the purge still returns every count from 130", keys.every((k) => typeof p[k] === "number"), p);

// Account deletion (service role, then the foreign key) still minimises a kept trade.
await db.exec(`insert into public.trades (id, initiator_id, recipient_id, status, notes) values ('${id(601)}', '${ANA}', '${BEN}', 'completed', 'note')`);
await db.exec(`insert into public.trade_messages (trade_id, sender_id) values ('${id(601)}', '${ANA}'), ('${id(601)}', '${BEN}')`);
check("the kept trade has its chat before deletion", await n(`select count(*) n from public.trade_messages where trade_id = '${id(601)}'`) === 2);
const r = (await one("select public.prepare_account_deletion($1) as r", [BEN])).r;
await db.query("delete from auth.users where id = $1", [BEN]);
const t = await one(`select * from public.trades where id = '${id(601)}'`);
check("account deletion still works and keeps a minimal trade",
  r.status === "ready" && t && t.recipient_id === null && t.counterparty_deleted_at !== null && t.notes === null, [r, t]);

check("account deletion removes the chat on a kept trade (both sides)",
  await n(`select count(*) n from public.trade_messages where trade_id = '${id(601)}'`) === 0);

// ── Report archive: the deletion clock only when a collector is gone ───────
const [KAI, LEO, MIA, NED] = [31, 32, 33, 34].map(id);
for (const u of [KAI, LEO, MIA, NED]) await db.query("insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())", [u, `${u}@example.test`]);
const archived = async (src) => one(`select closed_at, outcome, reporter_id, reported_user_id, closed_by from public.report_archive where source_id = '${src}'`);
const recent = (t) => t && Date.now() - new Date(t).getTime() < 60_000;
// A deletion that stopped before the account went: clock set, both collectors still there.
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(700)}', '${KAI}', '${LEO}', 'spam')`);
await db.exec(`update public.user_reports set account_deleted_at = now() - interval '2 years' where id = '${id(700)}'`);
await db.exec(`delete from public.user_reports where id = '${id(700)}'`);
const a700 = await archived(id(700));
check("a stale clock with both collectors present: archived, closed today", a700 && recent(a700.closed_at), a700);
// Reported collector gone 11 months ago: the archive keeps the deletion clock.
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(701)}', '${KAI}', '${MIA}', 'spam')`);
await db.query("delete from auth.users where id = $1", [MIA]);
await db.exec(`update public.user_reports set account_deleted_at = now() - interval '11 months' where id = '${id(701)}'`);
await db.exec(`delete from public.user_reports where id = '${id(701)}'`);
const a701 = await archived(id(701));
check("reported collector deleted: the copy keeps the deletion clock (12 months from deletion)",
  a701 && !recent(a701.closed_at) && new Date(a701.closed_at) < new Date(Date.now() - 300 * 864e5) && a701.reported_user_id === null, a701);
// Only the reporter gone: kept 12 months from closing.
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(702)}', '${NED}', '${KAI}', 'spam')`);
await db.exec(`insert into public.community_posts (id, author_id) values ('${id(710)}', '${KAI}')`);
await db.exec(`insert into public.post_reports (id, post_id, reporter_id, reason) values ('${id(711)}', '${id(710)}', '${NED}', 'spam')`);
await db.query("delete from auth.users where id = $1", [NED]);
await db.exec(`update public.user_reports set account_deleted_at = now() - interval '11 months' where id = '${id(702)}'`);
await db.exec(`delete from public.user_reports where id = '${id(702)}'`);
const a702 = await archived(id(702));
check("only the reporter deleted: the copy is kept 12 months from closing", a702 && recent(a702.closed_at) && a702.reporter_id === null, a702);
// Only the reporter gone, more than 12 months ago: 128's rule (reports with a
// deleted collector go 12 months after the deletion) applies, open or closed.
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(704)}', '${KAI}', '${KAI}', 'spam')`);
await db.exec(`update public.user_reports set reporter_id = null where id = '${id(704)}'`);
await db.exec(`update public.user_reports set account_deleted_at = now() - interval '13 months' where id = '${id(704)}'`);
await db.exec(`delete from public.user_reports where id = '${id(704)}'`);
check("only the reporter gone, 13 months ago: removed without a copy (128's 12 months from deletion)", !(await archived(id(704))));

// A report whose reported collector is gone always has its clock, so the
// archive never falls back to "12 months from closing" for one (128's
// constraint and clock trigger; 132 relies on them).
let noClock = false;
try { await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(705)}', '${KAI}', null, 'spam')`); }
catch (e) { noClock = /parties_present/.test(e.message); }
check("a report about a gone collector can't exist without its clock", noClock);
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(706)}', '${KAI}', '${KAI}', 'spam')`);
await db.exec(`update public.user_reports set reported_user_id = null where id = '${id(706)}'`);
check("removing the reported collector starts the clock",
  (await one(`select account_deleted_at is not null as c from public.user_reports where id = '${id(706)}'`)).c === true);
let cleared = false;
try { await db.exec(`update public.user_reports set account_deleted_at = null where id = '${id(706)}'`); }
catch (e) { cleared = /parties_present/.test(e.message); }
check("the clock can't be cleared while the reported collector is gone", cleared);

// The account-deletion cascade: a deleted reporter's post report.
const a711 = await archived(id(711));
check("deleting a reporter's account archives their post report as reporter_deleted, with no ids of theirs",
  a711 && a711.outcome === "reporter_deleted" && a711.reporter_id === null && a711.closed_by === null && recent(a711.closed_at), a711);
check("the post itself is kept", await n(`select count(*) n from public.community_posts where id = '${id(710)}'`) === 1);
// The purge leaves the fresh copies alone and still skips a report at the end of its 12 months.
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(703)}', '${KAI}', '${LEO}', 'spam')`);
await db.query("delete from auth.users where id = $1", [LEO]);
await db.exec(`update public.user_reports set account_deleted_at = now() - interval '13 months' where id = '${id(703)}'`);
await db.exec("select public.run_retention_purge()");
check("the purge removes a report 12 months after its collector's deletion without archiving it",
  await n(`select count(*) n from public.user_reports where id = '${id(703)}'`) === 0 && !(await archived(id(703))));
check("the purge keeps the copies closed today",
  !!(await archived(id(700))) && !!(await archived(id(702))) && !!(await archived(id(711))));

// ── Rollback ────────────────────────────────────────────────────────────────
await db.exec(read("supabase/verify/132_rollback.sql"));
check("the rollback restores every function, grant and trigger as 128–130 left them", (await snapshot()) === before132);
try { await db.exec(read("supabase/verify/132_rollback.sql")); check("the rollback stops if 132 isn't applied", false); }
catch (e) { check("the rollback stops if 132 isn't applied", /132 is not applied/.test(e.message), e.message); }

// The production copy, on a production project, gives exactly what 132 gave on staging.
await db.exec("delete from storage.buckets where id = 'pinhunt-staging-marker'; create or replace function public.pinhunt_environment() returns text language sql as $$ select 'production' $$");
await db.exec(p132);
check("production copy: on production it applies, with the same result as on staging", (await snapshot()) === after132);

console.log(fails ? `${fails} check(s) failed` : "All checks passed");
process.exit(fails ? 1 : 0);
