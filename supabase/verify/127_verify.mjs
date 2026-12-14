// Migration 127 ("Allow messages" off for new accounts) checked in a
// throwaway Postgres (PGlite), on a stand-in for profiles (003) and the real
// 066 trigger. Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/127_verify.mjs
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
create schema auth; create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claims', true)::json->>'sub', '')::uuid $$;
create schema storage; create table storage.buckets (id text primary key);
create table public.profiles (
  id uuid primary key, display_name text,
  allow_trade_requests boolean not null default true,
  allow_messages boolean not null default true);
create table public.conversations (id uuid primary key default gen_random_uuid(), participant_a_id uuid, participant_b_id uuid);
-- 066 replaces trade_propose (061); a stand-in so the file loads.
create table public.trades (id uuid primary key default gen_random_uuid(), initiator_id uuid, recipient_id uuid, notes text, status text default 'pending');
create function public.trade_clean_text(t text) returns text language sql as $$ select coalesce(t, '') $$;
create function public.trade_assert_may_commit(u uuid) returns void language sql as $$ select $$;
grant usage on schema public, auth to anon, authenticated;
grant select, insert on all tables in schema public to authenticated;
grant execute on function auth.uid() to anon, authenticated;
`);
await db.exec(read("supabase/migrations/066_contact_preferences.sql"));

let fails = 0;
const check = (name, ok, detail) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : JSON.stringify(detail)); };
const OLD = "a0000000-0000-4000-8000-000000000001";
const NEW = "a0000000-0000-4000-8000-000000000002";
const SENDER = "a0000000-0000-4000-8000-000000000003";
await db.exec(`insert into public.profiles (id, display_name) values ('${OLD}', 'old'), ('${SENDER}', 'sender')`);

const migration = read("supabase/migrations/127_messages_off_by_default.sql");
try { await db.exec(migration); check("stops off staging", false); }
catch (e) { check("stops off staging", /Not the staging project/.test(e.message), e.message); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
await db.exec(migration);
await db.exec(migration); // re-run is safe

// Sign up through the real handle_new_user (its latest version, 056), so a
// later change that sets allow_messages itself would fail this check.
const m056 = read("supabase/migrations/056_clear_email_display_names.sql");
const signUpFn = m056.match(/create or replace function public\.handle_new_user\(\)[\s\S]*?\n\$\$;/)[0];
await db.exec(signUpFn);
await db.exec(`create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user()`);
await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'new@example.test', '{"display_name":"new"}')`, [NEW]);
const row = async (id) => (await db.query(`select allow_messages, allow_trade_requests from public.profiles where id = $1`, [id])).rows[0];
check("an existing account keeps messages on", (await row(OLD)).allow_messages === true, await row(OLD));
check("a new account starts with messages off", (await row(NEW)).allow_messages === false, await row(NEW));
check("a new account still takes trade requests", (await row(NEW)).allow_trade_requests === true, await row(NEW));

const startChat = async (other) => {
  await db.exec("begin");
  try {
    await db.exec(`set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${SENDER}"}', true)`);
    await db.query(`insert into public.conversations (participant_a_id, participant_b_id) values ($1, $2)`, [SENDER, other]);
    await db.exec("rollback");
    return "ok";
  } catch (e) { await db.exec("rollback"); return e.message; }
};
// The refusal must be 066's own message, not any other failure.
const refused = await startChat(NEW);
console.log("     066 says:", JSON.stringify(refused));
check("a chat can't be started with the new account (066)", refused !== "ok" && /isn't taking new messages/.test(refused), refused);
check("a chat can still be started with the existing account", (await startChat(OLD)) === "ok", await startChat(OLD));
await db.exec(`update public.profiles set allow_messages = true where id = '${NEW}'`);
check("once the new collector turns messages on, a chat can start", (await startChat(NEW)) === "ok", await startChat(NEW));

console.log(fails ? `${fails} check(s) failed` : "All checks passed");
process.exit(fails ? 1 : 0);
