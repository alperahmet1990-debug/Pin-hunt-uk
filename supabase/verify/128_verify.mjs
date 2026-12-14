// Migration 128 (what is kept after an account is deleted) checked in a
// throwaway Postgres (PGlite), on stand-ins for the tables it touches with
// today's foreign keys (001, 006, 050, 051, 057, 059, 070, 072, 073).
// Deletes accounts the way the API does (prepare_account_deletion, then the
// auth user), signs up again, and runs the purge with the clock moved on.
// Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/128_verify.mjs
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
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$
  select nullif(nullif(current_setting('request.jwt.claims', true), '')::json->>'sub', '')::uuid $$;
create schema storage; create table storage.buckets (id text primary key);

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text, is_app_creator boolean not null default false,
  age_declined_at timestamptz, allow_messages boolean not null default true);
-- handle_new_user (056): a profile for every new auth user.
create function public.handle_new_user() returns trigger language plpgsql security definer
set search_path = public as $$ begin insert into public.profiles (id) values (new.id); return new; end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

create table public.pins (id uuid primary key default gen_random_uuid(), pinhunt_id text, title text);
create table public.user_pins (id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade, pin_id uuid references public.pins(id));
create table public.pin_images (id uuid primary key default gen_random_uuid(),
  uploaded_by uuid references auth.users(id) on delete set null, status text);
create table public.community_posts (id uuid primary key default gen_random_uuid(),
  author_id uuid references public.profiles(id) on delete set null, photos jsonb not null default '[]');
create table public.post_comments (id uuid primary key default gen_random_uuid(),
  author_id uuid references public.profiles(id) on delete set null);
create table public.conversations (id uuid primary key default gen_random_uuid(),
  participant_a_id uuid references public.profiles(id) on delete set null,
  participant_b_id uuid references public.profiles(id) on delete set null);
create table public.conversation_messages (id uuid primary key default gen_random_uuid(),
  conversation_id uuid references public.conversations(id) on delete cascade,
  sender_id uuid references public.profiles(id) on delete set null,
  body text not null check (char_length(body) between 1 and 2000),
  message_type text not null default 'text', pin_ids jsonb not null default '[]',
  for_trade_pin_ids jsonb not null default '[]', photo_urls jsonb not null default '[]',
  removed_at timestamptz, created_at timestamptz not null default now());
create table public.message_moderation_events (id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.conversation_messages(id) on delete cascade,
  admin_id uuid references public.profiles(id) on delete set null,
  action text not null, reason text, created_at timestamptz not null default now());

create table public.trades (id uuid primary key default gen_random_uuid(),
  initiator_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending','accepted','rejected','completed','cancelled','problem')),
  notes text, initiator_carrier text, recipient_carrier text, initiator_tracking text, recipient_tracking text,
  problem_reason text, problem_resolution_note text,
  -- Columns 128 doesn't name: one like a pre-migration free-text column, and 057's reporter id.
  cancel_reason text, problem_reported_by uuid references auth.users(id) on delete set null,
  initiator_posted_at timestamptz, items_version integer not null default 0,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  constraint trades_different_users check (initiator_id <> recipient_id));
create table public.trade_items (id uuid primary key default gen_random_uuid(),
  trade_id uuid not null references public.trades(id) on delete cascade,
  user_pin_id uuid references public.user_pins(id) on delete set null,
  pin_id uuid references public.pins(id) on delete set null, pinhunt_id text, title text,
  direction text not null, quantity smallint not null default 1);
create table public.trade_messages (id uuid primary key default gen_random_uuid(),
  trade_id uuid not null references public.trades(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade, message text not null);
create table public.trade_ratings (id uuid primary key default gen_random_uuid(),
  trade_id uuid references public.trades(id) on delete set null,
  rater_id uuid not null references auth.users(id) on delete cascade,
  ratee_id uuid not null references auth.users(id) on delete cascade);

create table public.user_reports (id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reported_user_id uuid not null references public.profiles(id) on delete cascade,
  message_id uuid references public.conversation_messages(id) on delete cascade,
  reason text, created_at timestamptz not null default now(),
  constraint user_reports_not_self check (reporter_id <> reported_user_id));
create table public.user_suspensions (user_id uuid primary key references public.profiles(id) on delete cascade,
  suspended_by uuid references public.profiles(id) on delete set null, reason text,
  created_at timestamptz not null default now());
create table public.account_deletions (id uuid primary key default gen_random_uuid(), user_id uuid not null,
  status text not null default 'started', details jsonb not null default '{}',
  requested_at timestamptz not null default now(), completed_at timestamptz);

-- 059's prepare_account_deletion, as a placeholder to be replaced.
create function public.prepare_account_deletion(p_user uuid) returns jsonb language sql as $$ select '{}'::jsonb $$;
grant usage on schema public, auth to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant execute on function auth.uid() to anon, authenticated;
`);

let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : JSON.stringify(detail)); };
const one = async (sql, params) => (await db.query(sql, params)).rows[0];
const n = async (sql, params) => Number((await one(sql, params)).n);
const id = (k) => `a0000000-0000-4000-8000-${String(k).padStart(12, "0")}`;
const [ANA, BEN, CAT, DAN, EVE] = [1, 2, 3, 4, 5].map(id);
for (const [u, email] of [[ANA, "ana@example.test"], [BEN, "ben@example.test"], [CAT, "Cat@Example.test"], [DAN, "dan@example.test"], [EVE, "eve@example.test"]]) {
  await db.query("insert into auth.users (id, email) values ($1, $2)", [u, email]);
}
const deleteAccount = async (u) => {
  const r = (await one("select public.prepare_account_deletion($1) as r", [u])).r;
  if (r.status === "ready") await db.query("delete from auth.users where id = $1", [u]);
  return r;
};

// ── Data: Ana (to be deleted) with Ben ─────────────────────────────────────
await db.exec(`insert into public.pins (id, pinhunt_id, title) values ('${id(900)}', 'PHUK-1', 'Stitch'), ('${id(901)}', 'PHUK-2', 'Minnie')`);
await db.exec(`
insert into public.user_pins (id, user_id, pin_id) values ('${id(100)}', '${ANA}', '${id(900)}'), ('${id(101)}', '${BEN}', '${id(901)}');
insert into public.conversations (id, participant_a_id, participant_b_id) values ('${id(200)}', '${ANA}', '${BEN}');
insert into public.conversation_messages (id, conversation_id, sender_id, body) values
  ('${id(300)}', '${id(200)}', '${ANA}', 'My address is 1 High St'),
  ('${id(301)}', '${id(200)}', '${BEN}', 'Thanks!');
-- A message of Ana's a moderator removed (072 keeps the text as evidence).
insert into public.conversation_messages (id, conversation_id, sender_id, body, removed_at) values
  ('${id(303)}', '${id(200)}', '${ANA}', 'Abusive text', now());
insert into public.message_moderation_events (message_id, action, reason) values
  ('${id(303)}', 'viewed', null), ('${id(303)}', 'removed', 'abuse');
-- Completed, cancelled and pending trades between Ana and Ben.
insert into public.trades (id, initiator_id, recipient_id, status, notes, initiator_tracking, recipient_tracking, problem_reason,
                           cancel_reason, problem_reported_by, initiator_posted_at) values
  ('${id(400)}', '${ANA}', '${BEN}', 'completed', 'Swap?', 'TRK-ANA', 'TRK-BEN', 'late', 'Ana''s note', '${ANA}', now() - interval '5 days');
insert into public.trades (id, initiator_id, recipient_id, status, notes, initiator_tracking, recipient_tracking, problem_reason) values
  ('${id(401)}', '${BEN}', '${ANA}', 'cancelled', null, null, null, null),
  ('${id(402)}', '${ANA}', '${BEN}', 'pending', 'New one', null, null, null);
insert into public.trade_items (trade_id, user_pin_id, pin_id, pinhunt_id, title, direction) values
  ('${id(400)}', '${id(100)}', '${id(900)}', 'PHUK-1', 'Stitch', 'offered'),
  ('${id(400)}', '${id(101)}', '${id(901)}', 'PHUK-2', 'Minnie', 'requested');
insert into public.trade_messages (trade_id, sender_id, message) values
  ('${id(400)}', '${ANA}', 'Posted!'), ('${id(400)}', '${BEN}', 'Got it, my address was fine');
insert into public.trade_ratings (trade_id, rater_id, ratee_id) values ('${id(400)}', '${BEN}', '${ANA}');
-- Reports both ways.
insert into public.user_reports (id, reporter_id, reported_user_id, reason) values
  ('${id(500)}', '${BEN}', '${ANA}', 'rude'), ('${id(501)}', '${ANA}', '${BEN}', 'spam');
-- Cat is suspended; Dan is closed as under 18.
insert into public.user_suspensions (user_id, reason, created_at) values ('${CAT}', 'scam attempts', now() - interval '3 days');
update public.profiles set age_declined_at = now() - interval '1 day' where id = '${DAN}';
-- A message from an account deleted before 128 (no sender).
insert into public.conversation_messages (id, conversation_id, sender_id, body) values ('${id(302)}', '${id(200)}', null, 'Old text');
`);

// ── Apply ───────────────────────────────────────────────────────────────────
const migration = read("supabase/migrations/128_account_deletion_retention.sql");
try { await db.exec(migration); check("stops off staging", false); }
catch (e) { check("stops off staging", /Not the staging project/.test(e.message), e.message); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
await db.exec(migration);
await db.exec(migration); // re-run is safe
check("older senderless messages start their 90 days at apply",
  (await one(`select sender_deleted_at is not null as s from public.conversation_messages where id = '${id(302)}'`)).s === true);

// ── Ana deletes her account ─────────────────────────────────────────────────
const r = await deleteAccount(ANA);
check("deletion goes ahead", r.status === "ready", r);
check("counts: 1 waiting proposal deleted, 2 ended trades kept", r.trades === 1 && r.trades_kept === 2, r);

const t400 = await one(`select * from public.trades where id = '${id(400)}'`);
check("completed trade kept for Ben, without Ana", t400 && t400.initiator_id === null && t400.recipient_id === BEN && t400.status === "completed", t400);
check("its notes, tracking and problem text are cleared",
  t400.notes === null && t400.initiator_tracking === null && t400.recipient_tracking === null && t400.problem_reason === null, t400);
check("columns 128 doesn't name are cleared too (free text, user ids)",
  t400.cancel_reason === null && t400.problem_reported_by === null, t400);
check("ids, status and dates are kept", t400.initiator_posted_at !== null && t400.created_at !== null && t400.items_version === 0, t400);
check("its pins are kept (PinHunt ID and title)", await n(`select count(*) n from public.trade_items where trade_id = '${id(400)}' and pinhunt_id is not null and title is not null`) === 2);
check("its messages are gone (both sides)", await n(`select count(*) n from public.trade_messages where trade_id = '${id(400)}'`) === 0);
check("the cancelled trade is kept too", await n(`select count(*) n from public.trades where id = '${id(401)}' and counterparty_deleted_at is not null`) === 1);
check("the waiting proposal is gone", await n(`select count(*) n from public.trades where id = '${id(402)}'`) === 0);

const m300 = await one(`select * from public.conversation_messages where id = '${id(300)}'`);
check("Ana's message stays for Ben for now, without a sender", m300.sender_id === null && m300.body === "My address is 1 High St" && m300.sender_deleted_at !== null, m300);
check("Ben's own message is untouched", (await one(`select sender_deleted_at from public.conversation_messages where id = '${id(301)}'`)).sender_deleted_at === null);

const rep = await db.query(`select id, reporter_id, reported_user_id, account_deleted_at from public.user_reports order by id`);
check("both reports are kept, with Ana's side cleared", rep.rows.length === 2
  && rep.rows.every((x) => x.account_deleted_at !== null)
  && rep.rows[0].reported_user_id === null && rep.rows[1].reporter_id === null, rep.rows);
check("Ana had no suspension, so no hold", await n("select count(*) n from public.moderation_holds") === 0);

// ── Suspended and under-18 accounts ─────────────────────────────────────────
await deleteAccount(CAT);
await deleteAccount(DAN);
const holds = (await db.query("select kind, reason, email_hash from public.moderation_holds order by kind")).rows;
check("a hold for each, with no email address stored", holds.length === 2
  && holds.every((h) => /^[0-9a-f]{64}$/.test(h.email_hash))
  && !JSON.stringify(holds).includes("@"), holds);
check("the suspension reason is kept", holds.find((h) => h.kind === "suspension")?.reason === "scam attempts", holds);

// Sign up again with the same addresses (case and spaces differ), and a new one.
const CAT2 = id(13), DAN2 = id(14), FAY = id(16);
await db.query("insert into auth.users (id, email) values ($1, $2), ($3, $4), ($5, $6)",
  [CAT2, " cat@example.TEST ", DAN2, "dan@example.test", FAY, "fay@example.test"]);
check("a returning suspended collector is suspended again, without the old reason",
  (await one(`select reason from public.user_suspensions where user_id = '${CAT2}'`))?.reason === "Carried over from a deleted account.");
check("a returning under-18 collector is closed again",
  (await one(`select age_declined_at is not null as d from public.profiles where id = '${DAN2}'`)).d === true);
check("a new address is not affected",
  await n(`select count(*) n from public.user_suspensions where user_id = '${FAY}'`) === 0
  && (await one(`select age_declined_at from public.profiles where id = '${FAY}'`)).age_declined_at === null);

// Holds wait for the address to be confirmed.
const HUE = id(18);
await db.query("insert into auth.users (id, email, email_confirmed_at) values ($1, 'cat@example.test', null)", [HUE]);
check("an unconfirmed sign-up with a held address gets nothing yet",
  await n(`select count(*) n from public.user_suspensions where user_id = '${HUE}'`) === 0);
await db.query("update auth.users set email_confirmed_at = now() where id = $1", [HUE]);
check("confirming the address applies the hold",
  await n(`select count(*) n from public.user_suspensions where user_id = '${HUE}'`) === 1);
const JO = id(19);
await db.query("insert into auth.users (id, email) values ($1, 'jo@example.test')", [JO]);
await db.query("update auth.users set email = 'dan@example.test', email_confirmed_at = now() where id = $1", [JO]);
check("changing a confirmed address to a held one applies the hold",
  (await one(`select age_declined_at is not null as d from public.profiles where id = '${JO}'`)).d === true);

// A sign-up is never blocked, even if the hold check fails.
await db.exec("alter table public.moderation_holds rename to moderation_holds_x");
await db.query("insert into auth.users (id, email) values ($1, 'gus@example.test')", [id(17)]);
check("sign-up still works if the hold check errors", await n(`select count(*) n from public.profiles where id = '${id(17)}'`) === 1);
await db.exec("alter table public.moderation_holds_x rename to moderation_holds");

// ── Clients can't set the retention columns ─────────────────────────────────
await db.exec("begin");
await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${BEN}"}', true)`);
await db.query(`update public.conversation_messages set sender_deleted_at = now() - interval '1 year', text_cleared_at = now() where id = '${id(301)}'`);
await db.exec("reset role");
const m301 = await one(`select sender_deleted_at, text_cleared_at from public.conversation_messages where id = '${id(301)}'`);
await db.exec("rollback");
check("a signed-in collector can't start or skip the 90 days", m301.sender_deleted_at === null && m301.text_cleared_at === null, m301);

// ── Purge, with the clock moved on ──────────────────────────────────────────
const purge = async () => (await one("select public.run_retention_purge() as r")).r;
let p = await purge();
check("purge at once: nothing is due", p.messages_cleared === 0 && p.removed_messages_cleared === 0 && p.moderation_events_removed === 0 && p.trades_removed === 0 && p.reports_removed === 0 && p.holds_removed === 0, p);

await db.exec(`update public.conversation_messages set sender_deleted_at = sender_deleted_at - interval '91 days' where sender_deleted_at is not null`);
p = await purge();
const cleared = await one(`select body, text_cleared_at from public.conversation_messages where id = '${id(300)}'`);
check("after 90 days, the deleted account's messages read 'Message deleted'", p.messages_cleared === 2 && cleared.body === "Message deleted" && cleared.text_cleared_at !== null, [p, cleared]);
check("other collectors' messages are untouched", (await one(`select body from public.conversation_messages where id = '${id(301)}'`)).body === "Thanks!");
check("a re-run clears nothing twice", (await purge()).messages_cleared === 0);
check("a message a moderator removed keeps its text at 90 days",
  (await one(`select body from public.conversation_messages where id = '${id(303)}'`)).body === "Abusive text"
  && await n(`select count(*) n from public.message_moderation_events where message_id = '${id(303)}'`) === 2);
check("trades and reports are kept at 90 days", await n("select count(*) n from public.trades") === 2 && await n("select count(*) n from public.user_reports") === 2);

await db.exec(`
update public.trades set counterparty_deleted_at = counterparty_deleted_at - interval '13 months';
update public.user_reports set account_deleted_at = account_deleted_at - interval '13 months';
update public.moderation_holds set expires_at = now() - interval '1 day';
update public.conversation_messages set sender_deleted_at = sender_deleted_at - interval '10 months' where sender_deleted_at is not null;`);
p = await purge();
check("after 12 months: a removed message reads 'Message deleted' and its moderation records go",
  p.removed_messages_cleared === 1 && p.moderation_events_removed === 2
  && (await one(`select body from public.conversation_messages where id = '${id(303)}'`)).body === "Message deleted"
  && await n("select count(*) n from public.message_moderation_events") === 0, p);
check("after 12 months: kept trades, reports and holds are removed",
  p.trades_removed === 2 && p.reports_removed === 2 && p.holds_removed === 2
  && await n("select count(*) n from public.trades") === 0 && await n("select count(*) n from public.trade_items") === 0, p);

// ── The hold hash is HMAC-SHA256 ─────────────────────────────────────────────
{
  const { createHmac } = await import("node:crypto");
  // RFC 4231 test case 2, and a key longer than the 64-byte block (case 6).
  const tc2 = (await one(`select encode(pinhunt_private.hmac_sha256(convert_to('Jefe','UTF8'), convert_to('what do ya want for nothing?','UTF8')), 'hex') as h`)).h;
  const long = "\\x" + "aa".repeat(131);
  const tc6 = (await one(`select encode(pinhunt_private.hmac_sha256('${long}'::bytea, convert_to('Test Using Larger Than Block-Size Key - Hash Key First','UTF8')), 'hex') as h`)).h;
  check("HMAC-SHA256 matches RFC 4231 (cases 2 and 6)",
    tc2 === "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
    && tc6 === "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54", [tc2, tc6]);
  const key = (await one("select key from pinhunt_private.moderation_hold_key")).key;
  const mine = (await one("select pinhunt_private.moderation_email_hash(' Cat@Example.test ') as h")).h;
  check("the hold hash is HMAC-SHA256 of the trimmed, lower-cased address",
    mine === createHmac("sha256", key).update("cat@example.test").digest("hex"), mine);
}

// ── Who can run things ──────────────────────────────────────────────────────
for (const [fn, sig] of [["run_retention_purge", "integer"], ["prepare_account_deletion", "uuid"]]) {
  const priv = await one(`select has_function_privilege('authenticated', 'public.${fn}(${sig})', 'execute') as a,
                                 has_function_privilege('service_role', 'public.${fn}(${sig})', 'execute') as s`);
  check(`${fn}: not for signed-in users`, priv.a === false, priv);
}
check("run_retention_purge: the service role can run it",
  (await one("select has_function_privilege('service_role', 'public.run_retention_purge(integer)', 'execute') as s")).s === true);
check("moderation_holds: no access for signed-in users",
  (await one("select has_table_privilege('authenticated', 'public.moderation_holds', 'select') as s")).s === false);

// ── Clocks follow the actual removal (security review, 14 Dec) ─────────────
const [IVY, GUS, HAL] = [26, 27, 28].map(id);
for (const [u, e] of [[IVY, "ivy@example.test"], [GUS, "gus@example.test"], [HAL, "hal@example.test"]]) {
  await db.query("insert into auth.users (id, email) values ($1, $2)", [u, e]);
}
// Ivy starts a deletion that stops before her account is removed.
await db.exec(`
insert into public.trades (id, initiator_id, recipient_id, status, notes) values ('${id(420)}', '${IVY}', '${GUS}', 'completed', 'kept?');
insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(520)}', '${GUS}', '${IVY}', 'rude');`);
await one("select public.prepare_account_deletion($1) as r", [IVY]);
await db.exec(`
update public.trades set counterparty_deleted_at = now() - interval '13 months' where id = '${id(420)}';
update public.user_reports set account_deleted_at = now() - interval '13 months' where id = '${id(520)}';`);
p = await purge();
check("a deletion that stops before the account goes: nothing is purged, however old the clock",
  p.trades_removed === 0 && p.reports_removed === 0
  && await n(`select count(*) n from public.trades where id = '${id(420)}'`) === 1
  && await n(`select count(*) n from public.user_reports where id = '${id(520)}'`) === 1, p);

// Hal: a trade and a report created after prepare, before the account goes.
await one("select public.prepare_account_deletion($1) as r", [HAL]);
await db.exec(`
insert into public.trades (id, initiator_id, recipient_id, status, notes, initiator_tracking) values ('${id(421)}', '${GUS}', '${HAL}', 'pending', 'Late offer', 'TRK');
insert into public.trade_messages (trade_id, sender_id, message) values ('${id(421)}', '${GUS}', 'Still keen?');
insert into public.user_reports (id, reporter_id, reported_user_id, reason) values ('${id(521)}', '${HAL}', '${GUS}', 'late report');`);
await db.query("delete from auth.users where id = $1", [HAL]);
const t421 = await one(`select * from public.trades where id = '${id(421)}'`);
const r521 = await one(`select * from public.user_reports where id = '${id(521)}'`);
check("a trade made between prepare and the account going gets its clock, minimised",
  t421 && t421.recipient_id === null && t421.counterparty_deleted_at !== null && t421.notes === null && t421.initiator_tracking === null, t421);
check("a report made between prepare and the account going gets its clock",
  r521 && r521.reporter_id === null && r521.account_deleted_at !== null, r521);

// A missing collector only once a deletion has started the clock.
await db.exec(`insert into public.trades (id, initiator_id, recipient_id, status) values ('${id(422)}', '${GUS}', '${IVY}', 'completed')`);
for (const [name, sql] of [
  ["a trade with no recipient", `insert into public.trades (initiator_id, recipient_id, status) values ('${GUS}', null, 'pending')`],
  ["a report with no reported collector", `insert into public.user_reports (reporter_id, reported_user_id, reason) values ('${GUS}', null, 'x')`],
  ["clearing a trade's collector", `update public.trades set initiator_id = null where id = '${id(422)}'`],
  ["clearing a collector while setting a backdated clock", `update public.trades set recipient_id = null, counterparty_deleted_at = now() - interval '2 years' where id = '${id(422)}'`],
  ["clearing a report's collector", `update public.user_reports set reported_user_id = null where id = '${id(520)}'`],
  ["a report with no target and a clock", `insert into public.user_reports (reporter_id, reported_user_id, reason, account_deleted_at) values ('${GUS}', null, 'x', now())`],
]) {
  await db.exec("begin");
  await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${GUS}"}', true)`);
  let refused = false;
  try { await db.query(sql); } catch (e) { refused = /parties_present|keeps both collectors/.test(e.message); if (!refused) console.log("     ", name, "->", e.message); }
  await db.exec("rollback");
  check(`signed in: ${name} is refused`, refused);
}

// A signed-in collector can't start or move a clock on their own.
for (const [name, sql, read] of [
  ["start a trade's clock", `update public.trades set counterparty_deleted_at = now() - interval '2 years' where id = '${id(422)}'`,
    `select counterparty_deleted_at is null as ok from public.trades where id = '${id(422)}'`],
  ["start a report's clock", `insert into public.user_reports (id, reporter_id, reported_user_id, reason, account_deleted_at) values ('${id(523)}', '${GUS}', '${IVY}', 'x', now() - interval '2 years')`,
    `select account_deleted_at is null as ok from public.user_reports where id = '${id(523)}'`],
]) {
  await db.exec("begin");
  await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${GUS}"}', true)`);
  await db.query(sql);
  await db.exec("reset role; select set_config('request.jwt.claims', '', true)");
  const ok = (await one(read)).ok;
  await db.exec("rollback");
  check(`signed in: can't ${name}`, ok === true);
}

// Requests without a signed-in user (anon) are clients too.
for (const [name, sql] of [
  ["clear a trade's collector", `update public.trades set initiator_id = null where id = '${id(422)}'`],
  ["start a trade's clock", `update public.trades set counterparty_deleted_at = now() - interval '2 years' where id = '${id(422)}'`],
]) {
  await db.exec("begin");
  await db.exec(`grant select, insert, update on public.trades to anon; set local role anon; select set_config('request.jwt.claims', '{"role":"anon"}', true)`);
  let refused = false;
  try {
    await db.query(sql);
    await db.exec("reset role; select set_config('request.jwt.claims', '', true)");
    const r = await one(`select counterparty_deleted_at is null and initiator_id is not null as ok from public.trades where id = '${id(422)}'`);
    refused = r.ok;
  } catch (e) { refused = /keeps both collectors|parties_present/.test(e.message); }
  await db.exec("rollback");
  check(`anon: can't ${name}`, refused);
}
for (const [fn, call] of [["prepare_account_deletion", `select public.prepare_account_deletion('${GUS}')`], ["run_retention_purge", "select public.run_retention_purge()"]]) {
  await db.exec("begin");
  await db.exec(`grant execute on function public.${fn === "run_retention_purge" ? "run_retention_purge(integer)" : "prepare_account_deletion(uuid)"} to authenticated; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${GUS}","role":"authenticated"}', true)`);
  let refused = false;
  try { await db.query(call); } catch (e) { refused = /Service role only/.test(e.message); }
  await db.exec("rollback");
  check(`${fn} refuses an app request even if it were granted`, refused);
}

// An accepted or problem trade still blocks deletion (#1160).
for (const status of ["accepted", "problem"]) {
  await db.exec(`insert into public.trades (id, initiator_id, recipient_id, status) values ('${id(430)}', '${GUS}', '${IVY}', '${status}')`);
  const r = await one("select public.prepare_account_deletion($1) as r", [GUS]);
  check(`an ${status} trade refuses deletion (open_trade)`, r.r.status === "refused" && r.r.reason === "open_trade", r.r);
  await db.exec(`delete from public.trades where id = '${id(430)}'`);
}

// The 90-day line for a deleted sender's messages: 89 days kept, 91 cleared.
await db.exec(`insert into public.conversations (id, participant_a_id, participant_b_id) values ('${id(210)}', '${GUS}', null);
insert into public.conversation_messages (id, conversation_id, sender_id, body, sender_deleted_at) values
  ('${id(310)}', '${id(210)}', null, 'day 89', now() - interval '89 days'),
  ('${id(311)}', '${id(210)}', null, 'day 91', now() - interval '91 days');`);
await purge();
check("a waiting proposal made mid-deletion is removed by the purge, with its messages",
  await n(`select count(*) n from public.trades where id = '${id(421)}'`) === 0);
check("messages: 89 days kept, 91 days cleared",
  (await one(`select body from public.conversation_messages where id = '${id(310)}'`)).body === "day 89"
  && (await one(`select body from public.conversation_messages where id = '${id(311)}'`)).body === "Message deleted");

// ── Both collectors deleted: nothing is kept ────────────────────────────────
await db.exec(`
insert into public.trades (id, initiator_id, recipient_id, status, notes, recipient_tracking) values ('${id(410)}', '${BEN}', '${EVE}', 'completed', 'Eve''s note', 'TRK-EVE');
insert into public.trade_messages (trade_id, sender_id, message) values ('${id(410)}', '${EVE}', 'Posted');`);
await deleteAccount(EVE);
const t410 = await one(`select * from public.trades where id = '${id(410)}'`);
check("recipient deletes first: the trade is kept for Ben (initiator), without Eve",
  t410 && t410.initiator_id === BEN && t410.recipient_id === null && t410.counterparty_deleted_at !== null
  && t410.notes === null && t410.recipient_tracking === null
  && await n(`select count(*) n from public.trade_messages where trade_id = '${id(410)}'`) === 0, t410);
await deleteAccount(BEN);
check("when Ben deletes too, the trade goes", await n(`select count(*) n from public.trades where id = '${id(410)}'`) === 0);

console.log(fails ? `${fails} check(s) failed` : "All checks passed");
process.exit(fails ? 1 : 0);
