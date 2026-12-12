// Migration 131 (recently photographed pins) checked in a throwaway Postgres
// (PGlite) on small stand-ins for pins and pin_images. Checks:
//   - only pins whose current photo is an approved contributed photo, newest
//     approval first;
//   - a replaced or cleared contributed photo, a pending or rejected one,
//     and bulk/seller photos are left out;
//   - unverified, archived and unsearchable pins are left out;
//   - offset and limit (clamped), no contributor ids returned;
//   - authenticated can call it, anon can't; the staging guard; a re-run.
// Nothing connects to Supabase.
// Usage (from the repo root, after pnpm install): node supabase/verify/131_verify.mjs
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(path.join(root, "scripts/package.json"));
const { PGlite } = await import(require.resolve("@electric-sql/pglite"));
const migration = fs.readFileSync(path.join(root, "supabase/migrations/131_recently_photographed_pins.sql"), "utf8");

const pin = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const img = (n) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const U = "a1111111-1111-4111-8111-111111111111";
const BASE = "https://x.supabase.co/storage/v1/object/public/pin-catalogue";
const contributed = (p, i) => `${BASE}/${pin(p)}/contributed-${img(i)}.jpg`;

const db = new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role;
create schema storage; create table storage.buckets (id text primary key);
insert into storage.buckets values ('pinhunt-staging-marker');
create table public.pins (id uuid primary key, pinhunt_id text unique not null, title text not null, brand text not null,
  collection text not null, image_url text, verification_status text not null default 'verified',
  catalogue_status text not null default 'active', is_searchable boolean not null default true, archived_at timestamptz);
create table public.pin_images (id uuid primary key, pin_id uuid not null references public.pins(id), image_url text not null,
  uploaded_by uuid, source text, status text not null default 'pending', reviewed_at timestamptz);
alter table public.pin_images enable row level security;
grant usage on schema public to anon, authenticated, service_role;
`);

const rows = [];
const add = async (n, { status = "approved", reviewed = n, url, pinOpts = {}, source = null } = {}) => {
  const o = { verification_status: "verified", catalogue_status: "active", is_searchable: true, archived_at: null, ...pinOpts };
  await db.query(
    `insert into public.pins values ($1, $2, $3, 'Disney', 'Set ' || $2, $4, $5, $6, $7, $8)`,
    [pin(n), `PHUK-${String(n).padStart(8, "0")}`, `Pin ${n}`, url === undefined ? contributed(n, n) : url,
      o.verification_status, o.catalogue_status, o.is_searchable, o.archived_at],
  );
  await db.query(
    `insert into public.pin_images values ($1, $2, $3, $4, $5, $6, now() - make_interval(days => $7))`,
    [img(n), pin(n), `${U}/PHUK/${n}.jpg`, U, source, status, 30 - reviewed],
  );
  rows.push(n);
};

// Shown: 1..5, approved on days 1..5 (5 newest).
for (const n of [1, 2, 3, 4, 5]) await add(n);
// Left out:
await add(6, { status: "pending", reviewed: 20 });
await add(7, { status: "rejected", reviewed: 21 });
await add(8, { url: `${BASE}/${pin(8)}/bulk-123.jpg`, reviewed: 22, source: "pinhunt_bulk_upload" }); // bulk photo
await add(9, { url: contributed(9, 99), reviewed: 23 });   // pin now shows another contribution
await add(10, { url: null, reviewed: 24 });                 // photo cleared
await add(11, { url: "https://i.ebayimg.com/x.jpg", reviewed: 25, source: "ebay_active" });
await add(12, { pinOpts: { verification_status: "pending" }, reviewed: 26 });
await add(13, { pinOpts: { archived_at: new Date().toISOString() }, reviewed: 27 });
await add(14, { pinOpts: { catalogue_status: "archived" }, reviewed: 27 });
await add(15, { pinOpts: { is_searchable: false }, reviewed: 28 });

let pass = 0;
const ok = (name, fn) => Promise.resolve(fn()).then(() => { pass++; console.log(`ok   ${name}`); });

await db.exec(migration);
const call = async (role, args = "0, 13") => {
  await db.exec(`set role ${role}`);
  try { return (await db.query(`select * from public.get_recently_photographed_pins(${args})`)).rows; }
  finally { await db.exec("reset role"); }
};

await ok("newest approval first, only current approved contributed photos on public pins", async () => {
  const r = await call("authenticated");
  assert.deepEqual(r.map(x => x.pinhunt_id), [5, 4, 3, 2, 1].map(n => `PHUK-${String(n).padStart(8, "0")}`));
  assert.equal(r[0].image_url, contributed(5, 5));
  assert.ok(r[0].photographed_at instanceof Date);
});
await ok("returns only public catalogue fields", async () => {
  const [r] = await call("authenticated");
  assert.deepEqual(Object.keys(r).sort(), ["brand", "collection", "image_url", "photographed_at", "pinhunt_id", "title"]);
});
await ok("offset and limit page through", async () => {
  assert.deepEqual((await call("authenticated", "1, 2")).map(x => x.title), ["Pin 4", "Pin 3"]);
  assert.deepEqual((await call("authenticated", "4, 10")).map(x => x.title), ["Pin 1"]);
});
await ok("limit clamped to 1..61, negative offset treated as 0", async () => {
  assert.equal((await call("authenticated", "-5, 0")).length, 1);
  assert.equal((await call("authenticated", "null, null")).length, 5);
});
await ok("anon can't call it", async () => {
  await assert.rejects(call("anon"), /permission denied/);
});
await ok("re-run is safe", async () => {
  await db.exec(migration);
  assert.equal((await call("authenticated")).length, 5);
});
await ok("staging guard stops outside staging and changes nothing", async () => {
  await db.exec("drop function public.get_recently_photographed_pins(integer, integer); delete from storage.buckets;");
  await assert.rejects(db.exec(migration), /Not the staging project/);
  const { rows: f } = await db.query("select to_regprocedure('public.get_recently_photographed_pins(integer, integer)') is null as gone");
  assert.equal(f[0].gone, true);
});

console.log(`All checks passed (${pass})`);
