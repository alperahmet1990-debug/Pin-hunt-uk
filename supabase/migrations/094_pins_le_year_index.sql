-- ============================================================
-- Migration 094: indexes for the seller listing-first catalogue match (staging first)
--
-- DRAFT. Never applied by an agent. Apply in the STAGING Supabase SQL editor.
--
-- The seller import's catalogue check (scripts/seller-images.mjs precheck /
-- queue → queryPins) looks pins up by LE size and release year, e.g. every
-- LE 400 pin from 2023–2025 whose title or characters name "rabbit". Without
-- an index those lookups scan all ~116,000 pins, and on staging some ran past
-- the statement timeout ("canceling statement due to statement timeout").
-- The code already treats a timed-out query as "unchecked", so this index is
-- for speed and completeness, not correctness.
--
-- Purely additive: two btree indexes, no table or data changes. Safe to run
-- more than once. Run AFTER 093.
--
-- Rollback:
--   drop index if exists pins_limited_edition_size_year_idx;
--   drop index if exists pins_release_year_idx;
-- ============================================================

create index if not exists pins_limited_edition_size_year_idx
  on public.pins (limited_edition_size, release_year)
  where limited_edition_size is not null;

create index if not exists pins_release_year_idx
  on public.pins (release_year)
  where release_year is not null;

-- ── Verification ─────────────────────────────────────────────────────────────
--   select indexname from pg_indexes
--    where tablename = 'pins' and indexname in ('pins_limited_edition_size_year_idx', 'pins_release_year_idx');
--   -- 2 rows
-- ============================================================
-- End of migration 094.
-- ============================================================
