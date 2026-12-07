// Shared fixture for the catalogue search migration tests (110, 111): an
// in-memory Postgres (PGlite + pg_trgm) with a stand-in pins table.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

export const root = fileURLToPath(new URL("../../", import.meta.url));
export const read = (p) => readFileSync(root + p, "utf8");
export const R077 = read("supabase/verify/106_rollback.sql");
export const M106 = read("supabase/migrations/106_coverage_forgiving_search.sql");
export const M107 = read("supabase/migrations/107_coverage_search_park_phrases.sql");
export const M109 = read("supabase/migrations/109_catalogue_browse_facets.sql");
export const M110 = read("supabase/migrations/110_catalogue_forgiving_search.sql");
export const R110 = read("supabase/verify/110_rollback.sql");

export const WAVE = "WDW Hidden Disney Series";
export const WDW = "Walt Disney World";
export const VISIBLE = { verification_status: "verified", is_searchable: true, catalogue_status: "active", archived_at: null };
// [number, title, collection, character, park, year, extra columns]
export const PINS = [
  [1, "Chip", `${WAVE} 2026 Wave A: Cupcakes`, "Chip", WDW, 2026],
  [2, "Figment (CHASER)", `${WAVE} 2026 Wave A: Cupcakes`, "Figment", WDW, 2026],
  [3, "Dale", `${WAVE} 2026 Wave B: Cupcakes`, "Dale", WDW, 2026],
  [4, "Pluto", `${WAVE} 2025 Wave A: Donuts`, "Pluto", WDW, 2025],
  [5, "Hidden Mickey Goofy", "Hidden Mickey 2020", "Goofy", "Disneyland Paris", 2020],
  [6, "Mickey's Very Merry Christmas Party 2024", "Mickey's Very Merry Christmas Party", "Mickey Mouse", WDW, 2024],
  [7, "Hidden Mickey Completer", "Walt Disney World Hidden Mickey 2023", "Mickey Mouse", WDW, 2023],
  [8, "Stitch", "Walt Disney World 50th Anniversary", "Stitch", WDW, 2021],
  [9, "Aladdin", "Walt Disney World Hidden Mickey 2023", "Aladdin", WDW, 2023],
  [10, "Goofy", "Animal Kingdom Hidden Mickey", "Goofy", WDW, 2019],
  [11, "Hidden Mickey Loose", "", "Mickey Mouse", WDW, 2018],
  // A set searched by its name ("disney villains"), and a pin elsewhere with the words in its title.
  [16, "Maleficent", "Disney Villains Framed Portrait Mystery Collection", "Maleficent", WDW, 2024],
  [17, "Ursula", "Disney Villains Framed Portrait Mystery Collection", "Ursula", WDW, 2024],
  [18, "Disney Villains Hades", "Brush of Magic", "Hades", "Disney Store", 2025],
  // Never shown by Browse Catalogue, whatever is typed:
  [12, "Hidden Mickey Unverified", "Hidden Mickey 2020", "Goofy", WDW, 2020, { verification_status: "needs_source_verification" }],
  [13, "Hidden Mickey Unsearchable", "Hidden Mickey 2020", "Goofy", WDW, 2020, { is_searchable: false }],
  [14, "Hidden Mickey Archived", "Hidden Mickey 2020", "Goofy", WDW, 2020, { catalogue_status: "archived" }],
  [15, "Hidden Mickey Retired", "Hidden Mickey 2020", "Goofy", WDW, 2020, { archived_at: "2026-01-01T00:00:00Z" }],
];
export const HIDDEN_PINS = [12, 13, 14, 15];
export const id = (n) => `PHUK-${String(n).padStart(8, "0")}`;
export const num = (pinhuntId) => Number(pinhuntId.slice(5));

export async function setUp(...sql) {
  const d = new PGlite({ extensions: { pg_trgm } });
  await d.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema extensions; create schema pinhunt_private; create schema storage;
    create extension pg_trgm with schema extensions;
    create table storage.buckets (id text);
    insert into storage.buckets values ('pinhunt-staging-marker');
    create table public.pins (
      id uuid primary key default gen_random_uuid(), pinhunt_id text unique not null, title text not null,
      brand text not null default 'Disney', collection text not null, main_character text, all_characters text,
      search_aliases text, normalised_series text, main_subject text, release_scope text, origin text,
      release_year integer, edition_type text, image_url text,
      verification_status text not null, is_searchable boolean not null default true,
      catalogue_status text not null default 'active', archived_at timestamptz);
    create view pinhunt_private.catalogue_coverage as
      select id as pin_uuid, pinhunt_id, title, collection as set_name, null::text as image_source,
             0 as pending_count, null::text as my_status, '{}'::text[] as missing_fields,
             false as needs_back_image, release_year, origin, main_character, all_characters
        from public.pins;
  `);
  // The trigram indexes of 075 (107 adds the park's).
  for (const c of ["title", "brand", "collection", "main_character", "all_characters", "search_aliases",
                   "normalised_series", "main_subject", "release_scope"]) {
    await d.exec(`create index pins_${c}_trgm_idx on public.pins using gin (${c} extensions.gin_trgm_ops)`);
  }
  for (const [n, title, collection, character, origin, year, extra] of PINS) {
    const v = { ...VISIBLE, ...extra };
    await d.query(
      `insert into public.pins (pinhunt_id, title, collection, main_character, origin, release_year,
         edition_type, verification_status, is_searchable, catalogue_status, archived_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id(n), title, collection, character, origin, year, n % 2 ? "Limited Edition" : "Open Edition",
       v.verification_status, v.is_searchable, v.catalogue_status, v.archived_at],
    );
  }
  for (const s of sql) await d.exec(s);
  return d;
}

export const words = (q) => q.trim().replace(/[,().]/g, " ").split(/\s+/).filter(Boolean); // the app's searchTokens()

/** Pin numbers, in the app's order for a typed search (lib/pin-repository getCatalogueBrowsePage). */
export async function browse(d, q, where = "true") {
  const { rows } = await d.query(
    `select pinhunt_id from public.catalogue_browse_search($1) where ${where}
      order by set_rank desc, collection, match_rank desc, title, pinhunt_id`, [words(q)]);
  return rows.map((r) => num(r.pinhunt_id));
}
export const sorted = (a) => [...a].sort((x, y) => x - y);

