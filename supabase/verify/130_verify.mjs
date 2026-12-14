// Migration 130 (closed reports kept 12 months) checked in a throwaway
// Postgres (PGlite): applies the real 128, 129 and 130 on stand-ins, then
// closes reports the ways the app and the database do. Nothing connects to
// Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/130_verify.mjs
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
create schema auth; create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now());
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

const m130 = read("supabase/migrations/130_closed_reports_kept.sql");
try { await db.exec(m130); check("stops off staging", false); }
catch (e) { check("stops off staging", /Not the staging project/.test(e.message), e.message); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
try { await db.exec(m130); check("needs 128 and 129", false); }
catch (e) { check("needs 128 and 129", /128 and 129 are not applied/.test(e.message), e.message); }
await db.exec(read("supabase/migrations/128_account_deletion_retention.sql"));
await db.exec(read("supabase/migrations/129_retention_scan_and_deletion_records.sql"));

// A report filed before 130 (author backfilled on apply).
for (const u of [ADMIN, ANA, BEN, CAT]) await db.query("insert into auth.users (id) values ($1)", [u]);
await db.exec(`insert into public.profiles (id, is_admin) values ('${ADMIN}', true), ('${ANA}', false), ('${BEN}', false), ('${CAT}', false);
insert into public.community_posts (id, author_id) values ('${id(10)}', '${ANA}'), ('${id(11)}', '${ANA}'), ('${id(12)}', '${CAT}');
insert into public.post_comments (id, post_id, author_id) values ('${id(20)}', '${id(12)}', '${ANA}');
insert into public.post_reports (id, post_id, reporter_id, reason) values ('${id(100)}', '${id(10)}', '${BEN}', 'spam');`);
await db.exec(m130);
await db.exec(m130); // re-run is safe
check("existing reports get their author", (await one(`select author_id from public.post_reports where id = '${id(100)}'`)).author_id === ANA);

// Reports filed after 130: the author comes from the content, not the client.
await as(BEN, `insert into public.post_reports (id, post_id, reporter_id, reason, author_id) values ('${id(101)}', '${id(11)}', '${BEN}', 'rude', '${BEN}')`);
await as(BEN, `insert into public.comment_reports (id, comment_id, reporter_id, reason) values ('${id(102)}', '${id(20)}', '${BEN}', 'insult')`);
await as(BEN, `insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(103)}', '${BEN}', '${ANA}', 'scam')`);
check("the author is set from the post, never the client", (await one(`select author_id from public.post_reports where id = '${id(101)}'`)).author_id === ANA);
check("…and from the comment", (await one(`select author_id from public.comment_reports where id = '${id(102)}'`)).author_id === ANA);

// 1. An admin dismisses (deletes, as every app build does).
await as(ADMIN, `delete from public.post_reports where post_id = '${id(10)}'`);
await as(ADMIN, `delete from public.user_reports where id = '${id(103)}'`);
const d1 = await one(`select * from public.report_archive where source_id = '${id(100)}'`);
check("a dismissed post report is kept, with author, reporter, reason and who closed it",
  d1 && d1.kind === "post" && d1.target_id === id(10) && d1.reported_user_id === ANA && d1.reporter_id === BEN
  && d1.reason === "spam" && d1.closed_by === ADMIN && d1.outcome === "dismissed", d1);
const d2 = await one(`select * from public.report_archive where source_id = '${id(103)}'`);
check("a dismissed profile report is kept", d2 && d2.kind === "user" && d2.reported_user_id === ANA && d2.outcome === "dismissed", d2);
check("it leaves the open list", await n(`select count(*) n from public.post_reports where id = '${id(100)}'`) === 0);

// 2. The same collector can report again after a dismissal.
await as(BEN, `insert into public.post_reports (post_id, reporter_id, reason) values ('${id(10)}', '${BEN}', 'spam again')`);
check("re-reporting after a dismissal still works", await n(`select count(*) n from public.post_reports where post_id = '${id(10)}'`) === 1);

// 3. Removing the content closes its reports as content_removed.
await as(ADMIN, `delete from public.community_posts where id = '${id(11)}'`);
const d3 = await one(`select * from public.report_archive where source_id = '${id(101)}'`);
check("removing a post keeps its report as content_removed, still naming the author",
  d3 && d3.outcome === "content_removed" && d3.reported_user_id === ANA && d3.closed_by === ADMIN, d3);
await as(ADMIN, `delete from public.community_posts where id = '${id(12)}'`);
const d4 = await one(`select * from public.report_archive where source_id = '${id(102)}'`);
check("removing a post with a reported comment keeps the comment report", d4 && d4.kind === "comment" && d4.outcome === "content_removed", d4);

// 4. Clients can't read or write the archive, and only admins read it.
check("collectors can't read the archive", (await as(BEN, "select * from public.report_archive")).rows.length === 0);
check("admins can read the archive", (await as(ADMIN, "select * from public.report_archive")).rows.length === 4);
let refused = false;
try { await as(ADMIN, `delete from public.report_archive`); } catch { refused = true; }
check("nobody can delete from the archive in the app, admins included", refused);
refused = false;
try { await as(ADMIN, `insert into public.report_archive (source_id, kind, reported_at, outcome) values (gen_random_uuid(), 'post', now(), 'dismissed')`); } catch { refused = true; }
check("…or write to it", refused);

// 5. A reporter deleting their account: open post reports are kept as reporter_deleted.
await db.exec(`insert into public.post_reports (id, post_id, reporter_id) values ('${id(104)}', '${id(10)}', '${CAT}')`);
await db.query("select public.prepare_account_deletion($1)", [CAT]);
await db.query("delete from auth.users where id = $1", [CAT]);
const d5 = await one(`select * from public.report_archive where source_id = '${id(104)}'`);
check("a deleted reporter's open report is kept, without them", d5 && d5.outcome === "reporter_deleted" && d5.reporter_id === null && d5.reported_user_id === ANA, d5);

// 6. Archiving never blocks a deletion.
await db.exec("alter table public.report_archive rename to report_archive_x");
await as(ADMIN, `delete from public.post_reports where post_id = '${id(10)}'`);
check("a dismissal still works if archiving fails", await n(`select count(*) n from public.post_reports where post_id = '${id(10)}'`) === 0);
await db.exec("alter table public.report_archive_x rename to report_archive");
check("the failure is counted", Number((await one("select n from pinhunt_private.report_archive_failures")).n) >= 1);

// 6b. Nothing a caller sets skips the archive (the old purge flag included).
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(106)}', '${BEN}', '${ANA}', 'spam')`);
await as(ADMIN, `delete from public.user_reports
  where id = '${id(106)}' and set_config('pinhunt.retention_purge', 'on', true) = 'on'`);
check("a dismissal with the old purge flag set is still archived",
  await n(`select count(*) n from public.report_archive where source_id = '${id(106)}'`) === 1);

// 6c. A report already counting down after an account deletion keeps its clock.
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(107)}', '${BEN}', '${ANA}', 'rude');
update public.user_reports set account_deleted_at = now() - interval '5 months' where id = '${id(107)}';`);
await as(ADMIN, `delete from public.user_reports where id = '${id(107)}'`);
const d7 = await one(`select closed_at < now() - interval '4 months' as early from public.report_archive where source_id = '${id(107)}'`);
check("closing it keeps the 12 months from the deletion, not from closing", d7?.early === true, d7);

// A report id used again after its report was archived is archived again
// (the archive has its own id; a caller can't pick one that skips it).
await as(BEN, `insert into public.post_reports (id, post_id, reporter_id, reason) values ('${id(100)}', '${id(10)}', '${BEN}', 'again')`);
await as(ADMIN, `delete from public.post_reports where id = '${id(100)}'`);
check("a re-used report id is archived again",
  await n(`select count(*) n from public.report_archive where source_id = '${id(100)}'`) === 2);
await db.exec(`delete from public.report_archive where source_id = '${id(100)}' and reason = 'again'`);

// 7. Purge: 12 months after closure; the purge's own deletions aren't archived again.
const purge = async () => (await one("select public.run_retention_purge() as r")).r;
let p = await purge();
check("nothing is due at once", p.closed_reports_removed === 0 && p.scan_records_removed === 0, p);
check("the purge reports archive failures since the last run, then starts again",
  p.archive_failures >= 1 && (await purge()).archive_failures === 0, p);
const kept = await n("select count(*) n from public.report_archive");
await db.exec(`update public.report_archive set closed_at = closed_at - interval '13 months' where source_id in ('${id(100)}', '${id(101)}')`);
p = await purge();
check("after 12 months, closed reports go", p.closed_reports_removed === 2 && await n("select count(*) n from public.report_archive") === kept - 2, p);
// The reporter's account went 13 months ago (128 purges only once a collector is gone).
await db.exec(`insert into public.user_reports (id, reporter_id, reported_user_id, account_deleted_at)
  values ('${id(105)}', null, '${ANA}', now() - interval '13 months');`);
p = await purge();
check("a report the purge removes (128) is not archived for another 12 months",
  p.reports_removed === 1 && await n(`select count(*) n from public.report_archive where source_id = '${id(105)}'`) === 0, p);
check("128's and 129's counts are still returned",
  ["messages_cleared", "removed_messages_cleared", "moderation_events_removed", "trades_removed", "holds_removed", "deletion_records_removed"].every((k) => k in p), p);
const priv = await one(`select has_function_privilege('authenticated', 'public.run_retention_purge(integer)', 'execute') as a,
                               has_function_privilege('service_role', 'public.run_retention_purge(integer)', 'execute') as s`);
check("purge still service role only", priv.a === false && priv.s === true, priv);

console.log(fails ? `${fails} check(s) failed` : "All checks passed");
process.exit(fails ? 1 : 0);
