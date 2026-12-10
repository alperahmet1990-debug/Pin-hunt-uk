// Migration 116 (#930) checked in a throwaway Postgres (PGlite) after 114,
// with small stand-ins for the tables 114 needs. Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/116_verify.mjs
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "scripts/package.json"));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));
const read = (f) => fs.readFileSync(path.join(root, "supabase/migrations", f), "utf8");
const U = "a1111111-1111-4111-8111-111111111111";
const db = new PGlite();
await db.exec(`
create role anon; create role authenticated;
create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
create schema storage; create table storage.buckets (id text primary key); insert into storage.buckets values ('pinhunt-staging-marker');
create table profiles (id uuid primary key, display_name text, username text);
create table conversations (id uuid primary key, participant_a_id uuid, participant_b_id uuid);
create table trades (id uuid primary key, initiator_id uuid, recipient_id uuid, status text);
create table conversation_messages (id uuid primary key, conversation_id uuid, sender_id uuid, body text, trade_id uuid, trade_event text);
create table user_blocks (blocker_id uuid, blocked_id uuid);
create table user_suspensions (user_id uuid);
insert into auth.users values ('${U}');
`);
let fails = 0;
const check = (name, ok) => { if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name); };
await db.exec("delete from storage.buckets where id = 'pinhunt-staging-marker'");
try { await db.exec(read("116_admin_push_alerts.sql")); check("stops off staging (no marker bucket)", false); }
catch (e) { check("stops off staging (no marker bucket)", /Not the staging project/.test(e.message)); await db.exec("rollback"); }
await db.exec("insert into storage.buckets values ('pinhunt-staging-marker')");
try { await db.exec(read("116_admin_push_alerts.sql")); check("stops without 114", false); }
catch (e) { check("stops without 114", /Migration 114 is not applied/.test(e.message)); await db.exec("rollback"); }
await db.exec(read("114_push_notifications.sql"));
const ins = (kind, key) => db.exec(`insert into push_outbox (recipient_id, kind, title, body, dedupe_key) values ('${U}', '${kind}', 't', 'b', ${key ? `'${key}'` : "null"}) on conflict (dedupe_key) do nothing`);
try { await ins("admin"); check("before 116: kind admin refused", false); } catch { check("before 116: kind admin refused", true); }
await db.exec(read("116_admin_push_alerts.sql"));
await db.exec(read("116_admin_push_alerts.sql")); // safe to re-run
await ins("admin", "review-queue:2026-12-08:x");
await ins("admin", "review-queue:2026-12-08:x");
await ins("message");
const n = (await db.query(`select kind, count(*)::int n from push_outbox group by kind order by kind`)).rows;
check("after 116: admin rows allowed, deduplicated; message still allowed", JSON.stringify(n) === JSON.stringify([{ kind: "admin", n: 1 }, { kind: "message", n: 1 }]));
try { await ins("other"); check("other kinds still refused", false); } catch { check("other kinds still refused", true); }
for (const role of ["authenticated", "anon"]) {
  let refused = false;
  try { await db.exec(`set role ${role}`); await ins("admin", `client-${role}`); } catch { refused = true; }
  await db.exec("reset role");
  check(`${role} cannot queue an admin push (114 revokes client access)`, refused);
}
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
