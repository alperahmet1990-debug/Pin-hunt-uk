// Migration 114 (#34) checked in a throwaway Postgres (PGlite), with small
// stand-ins for the tables it touches. Nothing connects to Supabase.
//
// Usage (from the repo root, after pnpm install):
//   node supabase/verify/114_verify.mjs            the staging file
//   node supabase/verify/114_verify.mjs --production   the generated production copy
//                                                   (expect its guard to stop it)
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "scripts/package.json"));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));
const file = process.argv.includes("--production")
  ? path.join(root, "supabase/verify/production-rollout/114_push_notifications.PRODUCTION.sql")
  : path.join(root, "supabase/migrations/114_push_notifications.sql");
const db = new PGlite();
const A = "a1111111-1111-4111-8111-111111111111", B = "b2222222-2222-4222-8222-222222222222", ADMIN = "d4444444-4444-4444-8444-444444444444";
await db.exec(`
create role anon; create role authenticated;
create schema auth; create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
create schema storage; create table storage.buckets (id text primary key); insert into storage.buckets values ('pinhunt-staging-marker');
create table profiles (id uuid primary key references auth.users(id), display_name text, username text);
create table conversations (id uuid primary key default gen_random_uuid(), participant_a_id uuid, participant_b_id uuid);
create table trades (id uuid primary key default gen_random_uuid(), initiator_id uuid, recipient_id uuid, status text not null default 'pending');
create table conversation_messages (id uuid primary key default gen_random_uuid(), conversation_id uuid references conversations(id), sender_id uuid, body text not null, trade_id uuid, trade_event text);
create table user_blocks (blocker_id uuid, blocked_id uuid, primary key (blocker_id, blocked_id));
create table user_suspensions (user_id uuid primary key);
insert into auth.users values ('${A}'), ('${B}'), ('${ADMIN}');
insert into profiles values ('${A}', 'Alice', 'alice'), ('${B}', null, 'bob'), ('${ADMIN}', 'Admin', null);
`);
const sql = fs.readFileSync(file, "utf8");
await db.exec(sql);
const q = async (s) => (await db.query(s)).rows;
const as = (u) => db.exec(`select set_config('test.uid', '${u ?? ""}', false)`);
let fails = 0;
const check = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? "ok  " : "FAIL", name, ok ? "" : `\n     got ${JSON.stringify(got)}\n     want ${JSON.stringify(want)}`); };
const outbox = async () => { const r = await q(`select recipient_id::text r, kind, title, body, data from push_outbox order by id`); await db.exec(`delete from push_outbox`); return r; };

const [{ id: conv }] = await q(`insert into conversations (participant_a_id, participant_b_id) values ('${A}', '${B}') returning id`);
await as(A);
await db.exec(`insert into conversation_messages (conversation_id, sender_id, body) values ('${conv}', '${A}', 'Still got   the
Stitch?')`);
check("message → the other participant, named, whitespace tidied", await outbox(), [{ r: B, kind: "message", title: "Alice", body: "Still got the Stitch?", data: { conversationId: conv } }]);
await as(B);
await db.exec(`insert into conversation_messages (conversation_id, sender_id, body) values ('${conv}', '${B}', '${"x".repeat(300)}')`);
const long = await outbox();
check("reply → back to Alice, username when no display name, preview capped at 140", [long[0].r, long[0].title, long[0].body.length], [A, "bob", 140]);
await db.exec(`insert into conversation_messages (conversation_id, sender_id, body, trade_event) values ('${conv}', '${B}', 'accepted', 'accepted')`);
check("trade-step chat line → no message push", await outbox(), []);
await db.exec(`insert into user_blocks values ('${A}', '${B}')`);
await db.exec(`insert into conversation_messages (conversation_id, sender_id, body) values ('${conv}', '${B}', 'hello?')`);
check("blocked (recipient blocked sender) → nothing", await outbox(), []);
await db.exec(`delete from user_blocks; insert into user_suspensions values ('${B}')`);
await db.exec(`insert into conversation_messages (conversation_id, sender_id, body) values ('${conv}', '${B}', 'hello?')`);
check("suspended sender → nothing", await outbox(), []);
await db.exec(`delete from user_suspensions`);

await as(A);
const [{ id: trade }] = await q(`insert into trades (initiator_id, recipient_id) values ('${A}', '${B}') returning id`);
check("trade proposed → recipient", await outbox(), [{ r: B, kind: "trade", title: "Trade update", body: "Alice sent you a trade proposal.", data: { tradeId: trade } }]);
await as(B);
await db.exec(`update trades set status = 'accepted' where id = '${trade}'`);
check("accepted by Bob → Alice", (await outbox()).map((x) => [x.r, x.body]), [[A, "bob accepted your trade."]]);
await db.exec(`update trades set status = 'accepted' where id = '${trade}'`);
check("same status again → nothing", await outbox(), []);
await db.exec(`update trades set status = 'pending' where id = '${trade}'; update trades set status = 'accepted' where id = '${trade}'; update trades set status = 'pending' where id = '${trade}'; update trades set status = 'accepted' where id = '${trade}'`);
check("back and forth → each step pushed once", (await outbox()).map((x) => x.body), ["bob sent you a trade proposal.", "bob accepted your trade."]);
await as(ADMIN);
await db.exec(`update trades set status = 'completed' where id = '${trade}'`);
check("admin step → both collectors, as PinHunt", (await outbox()).map((x) => [x.r, x.body]).sort(), [[A, "Your trade is complete."], [B, "Your trade is complete."]].sort());
await as(A);
await db.exec(`insert into user_blocks values ('${B}', '${A}')`);
await db.exec(`update trades set status = 'cancelled' where id = '${trade}'`);
check("blocked pair → no trade push", await outbox(), []);
await db.exec(`delete from user_blocks`);

// A push failure never blocks the message or the trade step.
await db.exec(`alter table push_outbox add constraint no_inserts check (false) not valid`);
await as(A);
await db.exec(`insert into conversation_messages (conversation_id, sender_id, body) values ('${conv}', '${A}', 'still sent')`);
await db.exec(`update trades set status = 'problem' where id = '${trade}'`);
check("queueing fails → message and trade step still saved", [(await q(`select count(*)::int n from conversation_messages where body = 'still sent'`))[0].n, (await q(`select status from trades where id = '${trade}'`))[0].status], [1, "problem"]);
await db.exec(`alter table push_outbox drop constraint no_inserts`);

// Grants: clients never touch the outbox, and can't write tokens.
check("outbox grants for anon/authenticated", await q(`select grantee, privilege_type from information_schema.role_table_grants where table_name = 'push_outbox' and grantee in ('anon','authenticated')`), []);
check("token grants for authenticated", (await q(`select privilege_type p from information_schema.role_table_grants where table_name = 'push_tokens' and grantee = 'authenticated' order by 1`)).map((r) => r.p), ["DELETE", "SELECT"]);

// Re-run is safe.
await db.exec(sql);
check("re-run: still 2 triggers", (await q(`select count(*)::int n from pg_trigger where tgname in ('conversation_messages_queue_push','trades_queue_push')`))[0].n, 2);

// Guard: not staging → nothing changes.
const db2 = new PGlite();
await db2.exec(`create schema storage; create table storage.buckets (id text primary key);`);
try { await db2.exec(sql); check("guard stops off staging", "ran", "stopped"); } catch (e) { check("guard stops off staging", /Not the staging project/.test(e.message), true); }
console.log(fails ? `${fails} FAILED` : "all passed");
process.exit(fails ? 1 : 0);
