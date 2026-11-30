-- ============================================================
-- Mark the 49 Pin & Pop pins the 29 Nov 2026 full refresh archived, so a
-- later refresh restores any that Pin & Pop lists again (PR #814, #816, #818).
--
-- HUMAN-RUN ONLY, in the Supabase SQL editor of the PRODUCTION project.
-- Never by an agent, never as part of a migration.
--
-- What it does
--   Adds raw_import_data.refresh_archived =
--     { "at": <their archived_at, UTC>, "catalogue_status": "active", "is_searchable": true }
--   to the 49 pins listed below. That is the state they had before: until
--   PR #814 every refresh write set catalogue_status 'active' and
--   is_searchable true. Nothing else changes: they stay archived and hidden
--   until Pin & Pop lists them again, and then the Sunday refresh restores
--   them and removes the key. Pins still missing from Pin & Pop stay archived.
--
-- Which pins
--   Pin & Pop pins (catalogue_source 'pin_and_pop') that are still archived
--   with archived_at on 29 Nov 2026 between 04:45 and 04:46 UTC (all 49 have
--   04:45:23.76), still hidden (is_searchable false), and that have no
--   refresh_archived key yet. Read on 30 Nov 2026: no user_pins rows point at
--   any of them. A pin someone has changed since (restored, re-archived, made
--   visible) no longer matches and is skipped.
--
-- Before running
--   Confirm no one archived (catalogue_status 'archived') or hid
--   (is_searchable false) one of these pins by hand in SQL before 29 Nov.
--   The old refresh overwrote both, so such a pin looks like the other 49
--   here, and a later restore would make it active and visible again.
--
-- Why one block
--   Everything runs inside a single DO block, so it is all-or-nothing however
--   the SQL editor sends it (the earlier begin/temp table/rollback version
--   failed in the editor with "relation refresh_marker_ids does not exist"
--   and changed nothing). Any error, including the preview stop, undoes it all.
--
-- How to run
--   1. Preview: run the whole file as is (preview := true). It always stops
--      with an error. "PREVIEW ONLY: 49 pins would be marked. Nothing was
--      changed." is the expected result. Any other count, or another error,
--      means stop and check.
--   2. Apply: on the line marked "change to false to apply" (first line
--      of the block), set preview to false and run the whole file again. "Success. No rows returned" means all 49 were marked;
--      if the count isn't 49 it stops with an error and changes nothing.
--   3. Optional, read-only: the query at the bottom lists the 49 and whether
--      each now carries the marker (highlight it and run it on its own).
--   4. Rollback (after an apply): the commented block at the very bottom.
--   5. Check: the Sunday refresh's `full refresh:` line counts any that
--      Pin & Pop lists again as `restored`.
-- ============================================================

do $$
declare
  preview boolean := true;   -- change to false to apply
  ids text[] := array[
    'PHUK-10025981', 'PHUK-10055050', 'PHUK-10055051', 'PHUK-10059148', 'PHUK-10059168',
    'PHUK-10077424', 'PHUK-10078851', 'PHUK-10083545', 'PHUK-10086974', 'PHUK-10091851',
    'PHUK-10096485', 'PHUK-10097916', 'PHUK-10100374', 'PHUK-10105771', 'PHUK-10106686',
    'PHUK-10108269', 'PHUK-10113831', 'PHUK-10115255', 'PHUK-10116421', 'PHUK-10116620',
    'PHUK-10116787', 'PHUK-10117792', 'PHUK-10117839', 'PHUK-10117902', 'PHUK-10119603',
    'PHUK-10122820', 'PHUK-10124585', 'PHUK-10125485', 'PHUK-10125954', 'PHUK-10126683',
    'PHUK-10126686', 'PHUK-10126893', 'PHUK-10126896', 'PHUK-10127713', 'PHUK-10128932',
    'PHUK-10129114', 'PHUK-10129492', 'PHUK-10129999', 'PHUK-10130209', 'PHUK-10130410',
    'PHUK-10130478', 'PHUK-10130479', 'PHUK-10130480', 'PHUK-10130481', 'PHUK-10130581',
    'PHUK-10130582', 'PHUK-10130589', 'PHUK-10130622', 'PHUK-10130647'
  ];
  actual text;
  n int;
begin
  -- Project guard: production only.
  if to_regprocedure('public.pinhunt_environment()') is null then
    raise exception 'Project guard: pinhunt_environment() is missing (073_RUNBOOK.md). Nothing was changed.';
  end if;
  execute 'select public.pinhunt_environment()' into actual;
  if actual is distinct from 'production' then
    raise exception 'Project guard: this is %, not production. Nothing was changed.', actual;
  end if;
  if cardinality(ids) <> 49 then
    raise exception 'Expected 49 ids in the list, found %. Nothing was changed.', cardinality(ids);
  end if;

  -- Mark them (only pins still in the state the 29 Nov run left them in).
  -- The time is written in UTC whatever the session time zone.
  update pins p
     set raw_import_data = coalesce(p.raw_import_data, '{}'::jsonb) || jsonb_build_object(
           'refresh_archived', jsonb_build_object(
             'at', to_char(p.archived_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
             'catalogue_status', 'active',
             'is_searchable', true))
   where p.pinhunt_id = any (ids)
     and p.catalogue_source = 'pin_and_pop'
     and p.catalogue_status = 'archived'
     and p.is_searchable = false            -- skip a pin someone has made visible again
     and p.archived_at >= '2026-11-29 04:45:00+00'
     and p.archived_at <  '2026-11-29 04:46:00+00'
     and not (coalesce(p.raw_import_data, '{}'::jsonb) ? 'refresh_archived');
  get diagnostics n = row_count;

  if n <> 49 then
    raise exception 'Expected 49 pins to mark, matched %. Nothing was changed: check which pins changed since 30 Nov.', n;
  end if;
  if preview then
    raise exception 'PREVIEW ONLY: % pins would be marked. Nothing was changed. Set preview := false to apply.', n;
  end if;
  raise notice 'Marked % pins.', n;
end $$;

-- ── Read-only check (highlight and run on its own) ─────────────────────────
-- select pinhunt_id, catalogue_status, is_searchable, archived_at,
--        raw_import_data -> 'refresh_archived' as marker
--   from pins
--  where pinhunt_id = any (array[
--     'PHUK-10025981', 'PHUK-10055050', 'PHUK-10055051', 'PHUK-10059148', 'PHUK-10059168',
--     'PHUK-10077424', 'PHUK-10078851', 'PHUK-10083545', 'PHUK-10086974', 'PHUK-10091851',
--     'PHUK-10096485', 'PHUK-10097916', 'PHUK-10100374', 'PHUK-10105771', 'PHUK-10106686',
--     'PHUK-10108269', 'PHUK-10113831', 'PHUK-10115255', 'PHUK-10116421', 'PHUK-10116620',
--     'PHUK-10116787', 'PHUK-10117792', 'PHUK-10117839', 'PHUK-10117902', 'PHUK-10119603',
--     'PHUK-10122820', 'PHUK-10124585', 'PHUK-10125485', 'PHUK-10125954', 'PHUK-10126683',
--     'PHUK-10126686', 'PHUK-10126893', 'PHUK-10126896', 'PHUK-10127713', 'PHUK-10128932',
--     'PHUK-10129114', 'PHUK-10129492', 'PHUK-10129999', 'PHUK-10130209', 'PHUK-10130410',
--     'PHUK-10130478', 'PHUK-10130479', 'PHUK-10130480', 'PHUK-10130481', 'PHUK-10130581',
--     'PHUK-10130582', 'PHUK-10130589', 'PHUK-10130622', 'PHUK-10130647'
--        ])
--  order by pinhunt_id;

-- ── Rollback after an apply (one block, all-or-nothing) ────────────────────
-- Removes the key only from these 49 pins, only while they are still archived
-- and the key is the one this file added (a refresh that restored a pin has
-- already removed it). Uncomment and run the whole block.
--
-- do $$
-- declare actual text; n int;
-- begin
--   if to_regprocedure('public.pinhunt_environment()') is null then
--     raise exception 'Project guard: pinhunt_environment() is missing. Nothing was changed.';
--   end if;
--   execute 'select public.pinhunt_environment()' into actual;
--   if actual is distinct from 'production' then
--     raise exception 'Project guard: this is %, not production. Nothing was changed.', actual;
--   end if;
--   update pins
--      set raw_import_data = raw_import_data - 'refresh_archived'
--    where pinhunt_id = any (array[
--       'PHUK-10025981', 'PHUK-10055050', 'PHUK-10055051', 'PHUK-10059148', 'PHUK-10059168',
--       'PHUK-10077424', 'PHUK-10078851', 'PHUK-10083545', 'PHUK-10086974', 'PHUK-10091851',
--       'PHUK-10096485', 'PHUK-10097916', 'PHUK-10100374', 'PHUK-10105771', 'PHUK-10106686',
--       'PHUK-10108269', 'PHUK-10113831', 'PHUK-10115255', 'PHUK-10116421', 'PHUK-10116620',
--       'PHUK-10116787', 'PHUK-10117792', 'PHUK-10117839', 'PHUK-10117902', 'PHUK-10119603',
--       'PHUK-10122820', 'PHUK-10124585', 'PHUK-10125485', 'PHUK-10125954', 'PHUK-10126683',
--       'PHUK-10126686', 'PHUK-10126893', 'PHUK-10126896', 'PHUK-10127713', 'PHUK-10128932',
--       'PHUK-10129114', 'PHUK-10129492', 'PHUK-10129999', 'PHUK-10130209', 'PHUK-10130410',
--       'PHUK-10130478', 'PHUK-10130479', 'PHUK-10130480', 'PHUK-10130481', 'PHUK-10130581',
--       'PHUK-10130582', 'PHUK-10130589', 'PHUK-10130622', 'PHUK-10130647'
--          ])
--      and catalogue_source = 'pin_and_pop'
--      and catalogue_status = 'archived'
--      and archived_at is not null
--      and raw_import_data -> 'refresh_archived' ->> 'at' like '2026-11-29T04:45%';
--   get diagnostics n = row_count;
--   raise notice 'Removed the marker from % pins.', n;
-- end $$;
