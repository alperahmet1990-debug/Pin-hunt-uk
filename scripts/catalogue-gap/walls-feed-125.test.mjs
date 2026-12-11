// Migration 125 (Walls feed, wall activity, like/comment pushes), run in an
// in-memory Postgres (PGlite) on top of 123 and 124, with stand-in auth,
// storage, profiles, blocks, suspensions and 114's push_outbox.
//   node --test scripts/catalogue-gap/walls-feed-125.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { STORAGE_STUBS } from "./wall-test-stubs.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");

const U = {
  owner:  "00000000-0000-4000-8000-000000000001",
  fan:    "00000000-0000-4000-8000-000000000002",
  other:  "00000000-0000-4000-8000-000000000003",
  priv:   "00000000-0000-4000-8000-000000000004",
  sus:    "00000000-0000-4000-8000-000000000006",
  hater:  "00000000-0000-4000-8000-000000000007",
};

let d;
const photos = {};

async function as(user, sql, params = []) {
  await d.exec(`set test.uid = '${user ?? ""}'`);
  return (await d.query(sql, params)).rows;
}
const like = (user, photo) => as(user, `select * from public.set_wall_photo_like($1, true)`, [photo]);
const comment = (user, photo, body) => as(user, `select * from public.add_wall_photo_comment($1, $2)`, [photo, body]);
const outbox = async () => (await d.query(`select recipient_id, actor_id, kind, title, body, data from public.push_outbox order by id`)).rows;

before(async () => {
  d = new PGlite();
  await d.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema storage;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    ${STORAGE_STUBS}
    create table public.profiles (
      id uuid primary key, username text, display_name text, avatar_url text,
      profile_visibility text not null default 'public',
      age_declined_at timestamptz, is_admin boolean not null default false);
    create table public.user_blocks (blocker_id uuid, blocked_id uuid, primary key (blocker_id, blocked_id));
    create table public.user_suspensions (user_id uuid primary key);
    create function public.is_admin() returns boolean language sql stable security definer
      set search_path = public as
      $$ select coalesce((select is_admin from profiles where id = auth.uid()), false) $$;
    create table public.push_outbox (
      id bigint generated always as identity primary key,
      recipient_id uuid not null, actor_id uuid,
      kind text not null constraint push_outbox_kind_check check (kind in ('message', 'trade', 'admin')),
      title text not null, body text not null, data jsonb not null default '{}'::jsonb,
      dedupe_key text unique, created_at timestamptz not null default now(), sent_at timestamptz);
  `);
  for (const [k, id] of Object.entries(U)) {
    await d.query(`insert into public.profiles (id, username, display_name, profile_visibility) values ($1, $2, $3, $4)`,
      [id, k, k === "fan" ? "Fiona" : null, k === "priv" ? "private" : "public"]);
  }
  await d.exec(read("supabase/migrations/123_profile_wall.sql"));
  await d.exec(read("supabase/migrations/124_wall_likes_comments.sql"));
  await d.exec(read("supabase/migrations/125_walls_feed_and_activity.sql"));
  for (const [k, n] of [["owner", 1], ["owner", 2], ["priv", 1], ["hater", 1]]) {
    const [row] = await as(U[k], `insert into public.wall_photos (user_id, image_path) values ($1, $2) returning id`,
      [U[k], `${U[k]}/wall/${n}.jpg`]);
    photos[`${k}${n}`] = row.id;
  }
  await d.query(`insert into public.user_blocks values ($1, $2)`, [U.hater, U.fan]);
});

test("feed: newest first, public and unblocked only, own photos included", async () => {
  const feed = async (u) => (await as(u, `select id from public.get_walls_feed()`)).map(r => r.id);
  assert.deepEqual(await feed(U.fan), [photos.owner2, photos.owner1], "no private, no blocked");
  assert.deepEqual(await feed(U.priv), [photos.hater1, photos.priv1, photos.owner2, photos.owner1], "own private photo shows");
  assert.deepEqual(await feed(null), []);
  const page = await as(U.fan, `select id from public.get_walls_feed((select created_at from public.wall_photos where id = $1), 5)`, [photos.owner2]);
  assert.deepEqual(page.map(r => r.id), [photos.owner1], "keyset paging");
});

test("pushes: a comment to the owner, never their own; at most one like push per owner per hour", async () => {
  await comment(U.fan, photos.owner1, "Love   this\\nboard");
  await comment(U.owner, photos.owner1, "Thanks!");
  await like(U.fan, photos.owner1);
  await like(U.other, photos.owner1);
  await like(U.owner, photos.owner1);
  await like(U.fan, photos.owner2);
  const rows = await outbox();
  assert.deepEqual(rows.map(r => [r.recipient_id, r.actor_id, r.kind, r.title, r.body, r.data.wallPhotoId]), [
    [U.owner, U.fan, "wall", "Fiona", 'commented on your photo: "Love this\\nboard"', photos.owner1],
    [U.owner, U.fan, "wall", "New like", "Fiona liked your photo.", photos.owner1],
  ]);
  // The like on another of the owner's photos in the same hour adds no push.
  assert.equal((await d.query(`select count(*)::int as n from public.wall_photo_likes where photo_id = $1`, [photos.owner2])).rows[0].n, 1);
});

test("pushes: none from suspended accounts", async () => {
  const before = (await outbox()).length;
  // Suspended after commenting rights were checked: the trigger still refuses.
  await d.query(`insert into public.wall_photo_comments (photo_id, author_id, body) values ($1, $2, 'hi')`, [photos.owner2, U.sus]);
  await d.query(`insert into public.user_suspensions values ($1)`, [U.sus]);
  await d.query(`insert into public.wall_photo_comments (photo_id, author_id, body) values ($1, $2, 'hi again')`, [photos.owner2, U.sus]);
  assert.equal((await outbox()).length, before + 1, "only the comment made before the suspension");
});

test("activity: likes grouped per photo, comments one by one, unread until seen", async () => {
  const rows = await as(U.owner, `select kind, photo_id, actor_username, other_count, body, unread from public.get_wall_activity()`);
  const likes = rows.filter(r => r.kind === "like");
  assert.deepEqual(likes.map(r => [r.photo_id, r.other_count]).sort(), [[photos.owner1, 1], [photos.owner2, 0]].sort());
  assert.ok(rows.filter(r => r.kind === "comment").every(r => r.actor_username !== "owner"), "never my own comment");
  assert.ok(!rows.some(r => r.actor_username === "sus"), "suspended accounts hidden");
  assert.ok(rows.every(r => r.unread));
  // 3 likes by others (fan x2, other) + 1 comment by fan; sus is hidden.
  assert.equal((await as(U.owner, `select public.get_wall_activity_unread_count() as n`))[0].n, 4);

  await as(U.owner, `select public.mark_wall_activity_seen()`);
  assert.equal((await as(U.owner, `select public.get_wall_activity_unread_count() as n`))[0].n, 0);
  assert.ok((await as(U.owner, `select unread from public.get_wall_activity()`)).every(r => !r.unread));

  await comment(U.other, photos.owner2, "New one");
  assert.equal((await as(U.owner, `select public.get_wall_activity_unread_count() as n`))[0].n, 1);
});

test("activity: blocked people disappear from it", async () => {
  await d.query(`insert into public.user_blocks values ($1, $2)`, [U.owner, U.other]);
  const rows = await as(U.owner, `select actor_username from public.get_wall_activity()`);
  assert.ok(!rows.some(r => r.actor_username === "other"));
  assert.equal((await as(U.owner, `select public.get_wall_activity_unread_count() as n`))[0].n, 0);
  await d.query(`delete from public.user_blocks where blocker_id = $1 and blocked_id = $2`, [U.owner, U.other]);
});

test("as the authenticated role: functions work, the reads table is closed", async () => {
  await d.exec(`set test.uid = '${U.fan}'; set role authenticated`);
  try {
    assert.ok((await d.query(`select * from public.get_walls_feed()`)).rows.length > 0);
    await d.query(`select public.mark_wall_activity_seen()`);
    await assert.rejects(d.query(`select * from public.wall_activity_reads`), /permission denied/);
    await assert.rejects(d.query(`select * from pinhunt_private.wall_activity_rows($1, 60)`, [U.owner]), /permission denied/);
  } finally {
    await d.exec(`reset role`);
  }
});

test("re-running 123, 124 and 125 succeeds and keeps every photo, like, comment and push", async () => {
  const counts = async () => (await d.query(`select
    (select count(*) from public.wall_photos)::int as photos,
    (select count(*) from public.wall_photo_likes)::int as likes,
    (select count(*) from public.wall_photo_comments)::int as comments,
    (select count(*) from public.push_outbox)::int as pushes`)).rows[0];
  const before = await counts();
  await d.exec(read("supabase/migrations/123_profile_wall.sql"));
  await d.exec(read("supabase/migrations/124_wall_likes_comments.sql"));
  await d.exec(read("supabase/migrations/125_walls_feed_and_activity.sql"));
  assert.deepEqual(await counts(), before);
});

test("124: likes are capped at 300 an hour, and unliking then re-liking still counts", async () => {
  const events = async () => (await d.query(`select count(*)::int as n from public.wall_like_events where user_id = $1`, [U.other])).rows[0].n;
  await as(U.other, `select * from public.set_wall_photo_like($1, false)`, [photos.owner2]);
  const start = await events();
  await like(U.other, photos.owner2);
  await as(U.other, `select * from public.set_wall_photo_like($1, false)`, [photos.owner2]);
  await like(U.other, photos.owner2);
  assert.equal(await events(), start + 2, "each new like is logged, even of the same photo");
  await like(U.other, photos.owner2);
  assert.equal(await events(), start + 2, "liking something already liked logs nothing");
  await as(U.other, `select * from public.set_wall_photo_like($1, false)`, [photos.owner2]);

  await d.query(`insert into public.wall_like_events (user_id) select $1 from generate_series(1, 300)`, [U.other]);
  await assert.rejects(like(U.other, photos.owner2), /liked a lot of photos/);
  // Older than an hour no longer counts.
  await d.query(`update public.wall_like_events set created_at = now() - interval '2 hours' where user_id = $1`, [U.other]);
  assert.equal((await like(U.other, photos.owner2))[0].liked_by_me, true);
});

test("124: the like log is closed to collectors", async () => {
  await d.exec(`set test.uid = '${U.fan}'; set role authenticated`);
  try {
    await assert.rejects(d.query(`select * from public.wall_like_events`), /permission denied/);
  } finally {
    await d.exec(`reset role`);
  }
});

test("125 refuses to run, changing nothing, if a later migration added a push kind", async () => {
  await d.exec(`alter table public.push_outbox drop constraint push_outbox_kind_check;
    alter table public.push_outbox add constraint push_outbox_kind_check check (kind in ('message', 'trade', 'admin', 'wall', 'digest'))`);
  try {
    await assert.rejects(d.exec(read("supabase/migrations/125_walls_feed_and_activity.sql")), /not the 116 list/);
    await d.exec("rollback"); // the refused migration leaves its transaction open
    const def = (await d.query(`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'push_outbox_kind_check'`)).rows[0].def;
    assert.match(def, /digest/, "the newer kind is kept");
  } finally {
    await d.exec(`alter table public.push_outbox drop constraint push_outbox_kind_check;
      alter table public.push_outbox add constraint push_outbox_kind_check check (kind in ('message', 'trade', 'admin', 'wall'))`);
  }
});

test("123 refuses to run, changing nothing, if account deletion lists a bucket it doesn't know", async () => {
  const original = (await d.query(`select pg_get_functiondef('public.list_account_storage_objects(uuid)'::regprocedure) as def`)).rows[0].def;
  await d.exec(original.replace("'wall-photos'", "'wall-photos', 'trade-photos'"));
  try {
    await assert.rejects(d.exec(read("supabase/migrations/123_profile_wall.sql")), /a bucket 123 does not know/);
    await d.exec("rollback"); // the refused migration leaves its transaction open
    const now = (await d.query(`select prosrc from pg_proc where oid = 'public.list_account_storage_objects(uuid)'::regprocedure`)).rows[0].prosrc;
    assert.match(now, /trade-photos/, "the newer bucket is kept");
  } finally {
    await d.exec(original);
  }
});
