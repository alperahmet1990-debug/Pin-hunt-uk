// Migrations 119 (profile wall) and 120 (likes, comments, reports), run in an
// in-memory Postgres (PGlite) with stand-in auth, storage, profiles, blocks
// and suspensions. Checks who can see, like, comment on and report a photo.
//   node --test scripts/catalogue-gap/profile-wall-119-120.test.mjs
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");
const M119 = read("supabase/migrations/119_profile_wall.sql");
const M120 = read("supabase/migrations/120_wall_likes_comments.sql");

// Users: owner (public), fan, blocker (blocked by owner), priv (private
// profile), admin, sus (suspended).
const U = {
  owner:   "00000000-0000-4000-8000-000000000001",
  fan:     "00000000-0000-4000-8000-000000000002",
  blocked: "00000000-0000-4000-8000-000000000003",
  priv:    "00000000-0000-4000-8000-000000000004",
  admin:   "00000000-0000-4000-8000-000000000005",
  sus:     "00000000-0000-4000-8000-000000000006",
};

let d;
let photo;     // owner's photo
let privPhoto; // priv's photo

async function as(user, sql, params = []) {
  await d.exec(`set test.uid = '${user ?? ""}'`);
  return (await d.query(sql, params)).rows;
}
async function fails(user, sql, params, pattern) {
  await d.exec(`set test.uid = '${user ?? ""}'`);
  await assert.rejects(d.query(sql, params), pattern);
}

before(async () => {
  d = new PGlite();
  await d.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema storage;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('test.uid', true), '')::uuid $$;
    create table storage.buckets (id text);
    insert into storage.buckets values ('pinhunt-staging-marker'), ('community-photos');
    create table public.profiles (
      id uuid primary key, username text, avatar_url text,
      profile_visibility text not null default 'public',
      age_declined_at timestamptz, is_admin boolean not null default false);
    create table public.user_blocks (blocker_id uuid, blocked_id uuid, primary key (blocker_id, blocked_id));
    create table public.user_suspensions (user_id uuid primary key);
    create function public.is_admin() returns boolean language sql stable security definer
      set search_path = public as
      $$ select coalesce((select is_admin from profiles where id = auth.uid()), false) $$;
    grant usage on schema auth to authenticated;
    grant select on public.profiles to authenticated;
  `);
  for (const [k, id] of Object.entries(U)) {
    await d.query(
      `insert into public.profiles (id, username, profile_visibility, is_admin) values ($1, $2, $3, $4)`,
      [id, k, k === "priv" ? "private" : "public", k === "admin"],
    );
  }
  await d.query(`insert into public.user_blocks values ($1, $2)`, [U.owner, U.blocked]);
  await d.query(`insert into public.user_suspensions values ($1)`, [U.sus]);
  await d.exec(M119);
  await d.exec(M120);

  photo = (await as(U.owner,
    `insert into public.wall_photos (user_id, image_path, caption) values ($1, $2, 'Board') returning id`,
    [U.owner, `${U.owner}/wall/1.jpg`]))[0].id;
  privPhoto = (await as(U.priv,
    `insert into public.wall_photos (user_id, image_path) values ($1, $2) returning id`,
    [U.priv, `${U.priv}/wall/1.jpg`]))[0].id;
});

test("119: a wall photo must live in its owner's wall folder", async () => {
  await fails(U.fan, `insert into public.wall_photos (user_id, image_path) values ($1, $2)`,
    [U.fan, `${U.owner}/wall/2.jpg`], /wall_photos_path_in_own_wall/);
  await fails(U.fan, `insert into public.wall_photos (user_id, image_path) values ($1, $2)`,
    [U.fan, `${U.fan}/avatar.jpg`], /wall_photos_path_in_own_wall/);
});

test("119: suspended collectors can't post", async () => {
  await fails(U.sus, `insert into public.wall_photos (user_id, image_path) values ($1, $2)`,
    [U.sus, `${U.sus}/wall/1.jpg`], /cannot post/);
});

test("119: walls are visible to others only when public and unblocked", async () => {
  const wall = (user, name) => as(user, `select id from public.get_collector_wall($1)`, [name]);
  assert.equal((await wall(U.fan, "owner")).length, 1);
  assert.equal((await wall(U.fan, "OWNER")).length, 1, "username is case-insensitive");
  assert.equal((await wall(U.blocked, "owner")).length, 0, "blocked either way");
  assert.equal((await wall(U.fan, "priv")).length, 0, "private profile");
  assert.equal((await wall(null, "owner")).length, 0, "signed out");
  assert.equal((await as(U.blocked, `select * from public.get_wall_photo($1)`, [photo])).length, 0);
  assert.equal((await as(U.priv, `select * from public.get_wall_photo($1)`, [privPhoto])).length, 1, "owner always");
  assert.equal((await as(U.admin, `select * from public.get_wall_photo($1)`, [privPhoto])).length, 1, "admin always");
});

test("120: like and unlike, once per person", async () => {
  const like = (user, on) => as(user, `select * from public.set_wall_photo_like($1, $2)`, [photo, on]);
  assert.deepEqual(await like(U.fan, true), [{ like_count: 1, comment_count: 0, liked_by_me: true }]);
  assert.deepEqual(await like(U.fan, true), [{ like_count: 1, comment_count: 0, liked_by_me: true }]);
  await like(U.owner, true);
  assert.deepEqual(await as(U.admin, `select * from public.get_wall_photo_social($1)`, [photo]),
    [{ like_count: 2, comment_count: 0, liked_by_me: false }]);
  assert.deepEqual(await like(U.fan, false), [{ like_count: 1, comment_count: 0, liked_by_me: false }]);
  await fails(U.blocked, `select * from public.set_wall_photo_like($1, true)`, [photo], /not available/);
  await fails(U.fan, `select * from public.set_wall_photo_like($1, true)`, [privPhoto], /not available/);
  await fails(U.sus, `select * from public.set_wall_photo_like($1, true)`, [photo], /cannot like/);
  assert.deepEqual(await as(U.blocked, `select * from public.get_wall_photo_social($1)`, [photo]), []);
});

test("120: comments, trimmed and validated, hidden across blocks", async () => {
  const add = (user, body) => as(user, `select * from public.add_wall_photo_comment($1, $2)`, [photo, body]);
  const [c] = await add(U.fan, "  Love the Figments!  ");
  assert.equal(c.body, "Love the Figments!");
  assert.equal(c.author_username, "fan");
  await fails(U.fan, `select * from public.add_wall_photo_comment($1, $2)`, [photo, "   "], /1 to 500/);
  await fails(U.fan, `select * from public.add_wall_photo_comment($1, $2)`, [photo, "x".repeat(501)], /1 to 500/);
  await fails(U.blocked, `select * from public.add_wall_photo_comment($1, 'hi')`, [photo], /not available/);
  await fails(U.sus, `select * from public.add_wall_photo_comment($1, 'hi')`, [photo], /cannot comment/);

  // The owner later blocks the fan: neither sees the other's comments.
  await add(U.admin, "Nice board");
  await d.query(`insert into public.user_blocks values ($1, $2)`, [U.owner, U.fan]);
  const seen = async (user) => (await as(user, `select body from public.get_wall_photo_comments($1)`, [photo])).map(r => r.body);
  assert.deepEqual(await seen(U.owner), ["Nice board"]);
  assert.deepEqual(await seen(U.admin), ["Love the Figments!", "Nice board"], "admins see everything");
  assert.equal((await as(U.owner, `select comment_count from public.get_wall_photo_social($1)`, [photo]))[0].comment_count, 1);
  await d.query(`delete from public.user_blocks where blocker_id = $1 and blocked_id = $2`, [U.owner, U.fan]);
});

test("120: comments can be deleted by their author, the photo owner or an admin only", async () => {
  const add = (user, body) => as(user, `select id from public.add_wall_photo_comment($1, $2)`, [photo, body]);
  const del = async (user, id) => (await as(user, `select public.delete_wall_photo_comment($1) as ok`, [id]))[0].ok;
  const [a] = await add(U.fan, "one");
  const [b] = await add(U.fan, "two");
  const [c] = await add(U.fan, "three");
  assert.equal(await del(U.priv, a.id), false, "a stranger can't");
  assert.equal(await del(U.fan, a.id), true, "author");
  assert.equal(await del(U.owner, b.id), true, "photo owner");
  assert.equal(await del(U.admin, c.id), true, "admin");
});

test("120: reports — once per person, never your own, admins review and dismiss", async () => {
  const [c] = await as(U.owner, `select id from public.add_wall_photo_comment($1, 'mine')`, [photo]);
  const report = (user, comment, reason) =>
    as(user, `select public.report_wall_content($1, $2, $3)`, [photo, comment, reason]);
  await report(U.fan, null, "Spam");
  await report(U.fan, null, "Spam");
  await report(U.admin, null, "Other");
  await report(U.fan, c.id, "Inappropriate");
  await fails(U.owner, `select public.report_wall_content($1, null, 'x')`, [photo], /own photo/);
  await fails(U.owner, `select public.report_wall_content($1, $2, 'x')`, [photo, c.id], /own comment/);
  await fails(U.blocked, `select public.report_wall_content($1, null, 'x')`, [photo], /not available/);

  assert.deepEqual(await as(U.fan, `select * from public.get_reported_wall_content()`), [], "admins only");
  const rows = await as(U.admin, `select comment_id, report_count, reasons from public.get_reported_wall_content() order by comment_id nulls first`);
  assert.deepEqual(rows.map(r => [r.comment_id, r.report_count, [...r.reasons].sort()]), [
    [null, 2, ["Other", "Spam"]],
    [c.id, 1, ["Inappropriate"]],
  ]);
  await fails(U.fan, `select public.dismiss_wall_reports($1, null)`, [photo], /Admins only/);
  await as(U.admin, `select public.dismiss_wall_reports($1, null)`, [photo]);
  const left = await as(U.admin, `select comment_id from public.get_reported_wall_content()`);
  assert.deepEqual(left.map(r => r.comment_id), [c.id], "only the photo's reports were dismissed");
});

test("RLS as the authenticated role: own wall rows only, no direct access to likes/comments", async () => {
  await d.exec(`set test.uid = '${U.fan}'; set role authenticated`);
  try {
    const own = await d.query(`select user_id from public.wall_photos`);
    assert.equal(own.rows.length, 0, "other collectors' rows are not readable directly");
    await assert.rejects(d.query(`select * from public.wall_photo_likes`), /permission denied/);
    await assert.rejects(d.query(`select * from public.wall_photo_comments`), /permission denied/);
    await assert.rejects(d.query(`insert into public.wall_photo_comments (photo_id, author_id, body) values ($1, $2, 'x')`, [photo, U.fan]), /permission denied/);
    assert.equal((await d.query(`select * from public.wall_reports`)).rows.length, 0, "reports: admins only");
    // The functions still work for this role.
    const liked = await d.query(`select * from public.set_wall_photo_like($1, true)`, [photo]);
    assert.equal(liked.rows[0].liked_by_me, true);
    await assert.rejects(d.query(`select pinhunt_private.wall_photo_visible($1, $2)`, [photo, U.fan]), /permission denied/);
  } finally {
    await d.exec(`reset role`);
  }
});

test("120: likes and comments go away with the photo", async () => {
  await as(U.owner, `delete from public.wall_photos where id = $1`, [photo]);
  for (const t of ["wall_photo_likes", "wall_photo_comments", "wall_reports"]) {
    assert.equal((await d.query(`select count(*)::int as n from public.${t}`)).rows[0].n, 0, t);
  }
});
