-- ============================================================
-- Migration 119: per-copy inventory, expand step (#1097)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor first,
-- off-peak (the backfill writes every user_pins row), then the production
-- copy under separate approval.
-- Design: docs/design/per-copy-inventory.md (option D, PR #1129), rollout
-- step 1. Readers move in a later migration (step 2); the app starts writing
-- the new columns at API level 3 (#1098).
--
-- Why: one user_pins row holds one status and one quantity, so "3 copies,
-- keep 2, trade 1" can't be stored. This adds split quantities to the same
-- row and keeps the legacy status/quantity columns correct for every
-- existing build, so nothing in the app, server or other SQL has to change
-- yet.
--
-- What (additive):
--   1. Columns on user_pins:
--        total_owned_qty  every copy held, For Trade copies included (0..999)
--        for_trade_qty    how many of those to trade (0..total_owned_qty)
--        iso              looking for this pin (may be on with copies held:
--                         "Owned + ISO", e.g. hunting an upgrade)
--        iso_note         owner-only short note, only while iso
--   2. Backfill from the legacy columns. For Trade xN becomes N copies for
--      trade. Runs with the updated_at trigger off, so timestamps don't move.
--   3. CHECKs: ranges; holds something (copies or ISO); no ISO on a pin with
--      For Trade copies (V1); iso_note only with iso.
--      TEMPORARY: user_pins_no_split_yet, for_trade_qty is 0 or all copies.
--      While the older direct For Trade read path (006) exists, a split row
--      would show a collector's kept copies to others. Drop this CHECK only
--      after #1092 step 2 has removed that path
--      (supabase/verify/DEFERRED_119_allow_split_rows.sql).
--   4. Sync trigger (BEFORE INSERT OR UPDATE): split columns win; a write
--      that changes only status/quantity (an older build through
--      set_user_pin_status, or a direct owner write) is mapped onto the
--      split columns by the adapter table in the design record. status and
--      quantity are then always derived from the split columns.
--   5. Location trigger (067) rewritten: clear a pin's location when its
--      copies reach 0, not when its status changes to wanted (a write
--      through the new functions never names status).
--   6. New functions, absolute desired state, SECURITY DEFINER, authenticated
--      only, same archived-pin rule as 036/028:
--        set_user_pin_holding(pinhunt_id, total_owned_qty, for_trade_qty, iso, iso_note)
--        set_user_pin_holdings(items jsonb)  at most 500, returns failed items like 044
--      All zero and no ISO deletes the row.
--   7. Parity check: derived status and quantity equal the old values on
--      every owned and For Trade row, or nothing is changed.
--
-- Old builds (no change to them): an Owned + ISO row reads as Owned; old
-- writes go through the adapter. Legacy quantities above 999 are clamped to
-- 999 (the pre-check stops if a row already has more).
--
-- Realtime: the backfill emits an update event per row for subscribed
-- clients. Watch Disk IO while it runs.
--
-- PRE-CHECK (read only; the guard below runs the same counts and stops):
--   select count(*) filter (where status not in ('owned','wanted','for_trade')) as unexpected_status,
--          count(*) filter (where quantity > 999)                              as over_999,
--          count(*)                                                            as total_rows
--     from public.user_pins;
--
-- ROLLBACK (by hand; legacy columns stay correct throughout, so old and new
-- reads keep working). Loses Owned + ISO and any iso_note written since:
--   begin;
--   drop trigger if exists user_pins_sync_holding on public.user_pins;
--   drop trigger if exists user_pins_clear_location_when_emptied on public.user_pins;
--   drop function if exists public.set_user_pin_holdings(jsonb);
--   drop function if exists public.set_user_pin_holding(text, integer, integer, boolean, text);
--   drop function if exists pinhunt_private.user_pins_sync_holding();
--   drop function if exists pinhunt_private.clear_location_when_emptied();
--   create trigger user_pins_clear_location_when_wanted after update of status on public.user_pins
--     for each row execute function public.clear_location_when_wanted();
--   alter table public.user_pins
--     drop constraint if exists user_pins_total_owned_qty_check,
--     drop constraint if exists user_pins_for_trade_qty_check,
--     drop constraint if exists user_pins_holds_something_check,
--     drop constraint if exists user_pins_iso_not_for_trade_check,
--     drop constraint if exists user_pins_iso_note_check,
--     drop constraint if exists user_pins_no_split_yet;
--   drop index if exists public.user_pins_for_trade_pin_idx;
--   drop index if exists public.user_pins_iso_pin_idx;
--   alter table public.user_pins drop column if exists iso_note, drop column if exists iso,
--     drop column if exists for_trade_qty, drop column if exists total_owned_qty;
--   commit;
--   notify pgrst, 'reload schema';
--
-- VERIFY: supabase/verify/119_verify.sql (staging, rolls back) and
-- node supabase/verify/119_verify.mjs (throwaway Postgres).
--
-- STAGING RUN: the guard stops unless this is the staging project.
-- Safe to re-run.
-- ============================================================

begin;

do $$
declare
  v_bad bigint;
  v_big bigint;
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regclass('public.user_pin_locations') is null
     or to_regprocedure('public.clear_location_when_wanted()') is null then
    raise exception 'Migration 067 is not applied (user_pin_locations / clear_location_when_wanted missing). Nothing was changed.';
  end if;
  if to_regprocedure('public.set_user_pin_status(text, text, integer)') is null then
    raise exception 'Migration 036 is not applied (set_user_pin_status with quantity missing). Nothing was changed.';
  end if;
  select count(*) filter (where status not in ('owned', 'wanted', 'for_trade')),
         count(*) filter (where quantity > 999)
    into v_bad, v_big
    from public.user_pins;
  if v_bad > 0 then
    raise exception '% user_pins rows have a status other than owned, wanted or for_trade. Nothing was changed. See the PRE-CHECK.', v_bad;
  end if;
  if v_big > 0 then
    raise exception '% user_pins rows have a quantity above 999. Nothing was changed. See the PRE-CHECK.', v_big;
  end if;
end $$;

create schema if not exists pinhunt_private;
revoke all on schema pinhunt_private from public, anon, authenticated;

-- ── 1. Columns ───────────────────────────────────────────────────────────────

alter table public.user_pins
  add column if not exists total_owned_qty integer not null default 0,
  add column if not exists for_trade_qty   integer not null default 0,
  add column if not exists iso             boolean not null default false,
  add column if not exists iso_note        text;

comment on column public.user_pins.total_owned_qty is 'Every copy held, For Trade copies included (#1097). status/quantity are derived from this.';
comment on column public.user_pins.for_trade_qty   is 'Copies offered for trade, at most total_owned_qty (#1097). The only quantity ever shown to other collectors.';
comment on column public.user_pins.iso             is 'Looking for this pin; may be on while copies are held (Owned + ISO) (#1097).';
comment on column public.user_pins.iso_note        is 'Owner-only note on an ISO, e.g. "upgrade". Never public (#1097).';

-- ── 2. Backfill (re-run safe: a finished row always has copies or ISO) ───────

drop trigger if exists user_pins_sync_holding on public.user_pins;
alter table public.user_pins disable trigger user_pins_updated_at;

update public.user_pins set
  total_owned_qty = case when status in ('owned', 'for_trade') then greatest(quantity, 1) else 0 end,
  for_trade_qty   = case when status = 'for_trade' then greatest(quantity, 1) else 0 end,
  iso             = (status = 'wanted')
where total_owned_qty = 0 and iso = false;

alter table public.user_pins enable trigger user_pins_updated_at;

-- ── 3. Constraints and indexes ───────────────────────────────────────────────

alter table public.user_pins
  drop constraint if exists user_pins_total_owned_qty_check,
  drop constraint if exists user_pins_for_trade_qty_check,
  drop constraint if exists user_pins_holds_something_check,
  drop constraint if exists user_pins_iso_not_for_trade_check,
  drop constraint if exists user_pins_iso_note_check,
  drop constraint if exists user_pins_no_split_yet;

alter table public.user_pins
  add constraint user_pins_total_owned_qty_check   check (total_owned_qty between 0 and 999),
  add constraint user_pins_for_trade_qty_check     check (for_trade_qty between 0 and total_owned_qty),
  add constraint user_pins_holds_something_check   check (total_owned_qty > 0 or iso),
  add constraint user_pins_iso_not_for_trade_check check (not (iso and for_trade_qty > 0)),
  add constraint user_pins_iso_note_check          check (iso_note is null or (iso and char_length(iso_note) <= 60)),
  -- TEMPORARY, see the header: no split rows until #1092 step 2.
  add constraint user_pins_no_split_yet            check (for_trade_qty = 0 or for_trade_qty = total_owned_qty);

create index if not exists user_pins_for_trade_pin_idx on public.user_pins (pin_id, user_id) where for_trade_qty > 0;
create index if not exists user_pins_iso_pin_idx       on public.user_pins (pin_id, user_id) where iso;

-- ── 4. Sync trigger: split columns win, legacy writes go through the adapter ──

create or replace function pinhunt_private.user_pins_sync_holding()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_split_changed  boolean;
  v_legacy_changed boolean;
  v_has_old        boolean := tg_op = 'UPDATE';
  v_q              integer;
begin
  if tg_op = 'INSERT' then
    v_split_changed  := new.total_owned_qty > 0 or new.iso;
    v_legacy_changed := not v_split_changed;
  else
    v_split_changed  := (new.total_owned_qty, new.for_trade_qty, new.iso)
                        is distinct from (old.total_owned_qty, old.for_trade_qty, old.iso);
    v_legacy_changed := (new.status, new.quantity) is distinct from (old.status, old.quantity);
  end if;

  if v_legacy_changed and not v_split_changed then
    -- Adapter: docs/design/per-copy-inventory.md, "RPCs" table.
    v_q := least(greatest(coalesce(new.quantity, 1), 1), 999);
    if new.status = 'wanted' then
      new.total_owned_qty := 0;
      new.for_trade_qty   := 0;
      new.iso             := true;
    elsif new.status = 'owned' then
      new.total_owned_qty := v_q;
      new.for_trade_qty   := 0;
      -- Copies held already: keep the ISO (Owned + ISO). ISO only: got it.
      new.iso := v_has_old and old.total_owned_qty > 0 and old.iso;
    elsif new.status = 'for_trade' then
      new.total_owned_qty := v_q;
      if v_has_old and old.for_trade_qty > 0 and old.for_trade_qty < old.total_owned_qty then
        -- Split row: an older build only sees For Trade xtotal, so a change
        -- in its count moves kept copies first.
        new.for_trade_qty := least(old.for_trade_qty, v_q);
      else
        new.for_trade_qty := v_q;
      end if;
      new.iso := false;
    else
      raise exception 'invalid status %', new.status;
    end if;
  end if;

  new.status := case when new.for_trade_qty > 0 then 'for_trade'
                     when new.total_owned_qty > 0 then 'owned'
                     else 'wanted' end;
  new.quantity := greatest(new.total_owned_qty, 1);
  if not new.iso then
    new.iso_note := null;
  end if;
  return new;
end
$$;

revoke all on function pinhunt_private.user_pins_sync_holding() from public, anon, authenticated;

create trigger user_pins_sync_holding
  before insert or update on public.user_pins
  for each row execute function pinhunt_private.user_pins_sync_holding();

-- ── 5. Location trigger: clear when the last copy goes ───────────────────────

create or replace function pinhunt_private.clear_location_when_emptied()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  delete from public.user_pin_locations
   where user_id = new.user_id and pin_id = new.pin_id;
  return new;
end
$$;

revoke all on function pinhunt_private.clear_location_when_emptied() from public, anon, authenticated;

drop trigger if exists user_pins_clear_location_when_wanted on public.user_pins;
drop trigger if exists user_pins_clear_location_when_emptied on public.user_pins;
create trigger user_pins_clear_location_when_emptied
  after update on public.user_pins
  for each row
  when (old.total_owned_qty > 0 and new.total_owned_qty = 0)
  execute function pinhunt_private.clear_location_when_emptied();

-- ── 6. Write functions (absolute desired state) ──────────────────────────────

create or replace function public.set_user_pin_holding(
  p_pinhunt_id      text,
  p_total_owned_qty integer,
  p_for_trade_qty   integer,
  p_iso             boolean,
  p_iso_note        text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user       uuid := auth.uid();
  v_pin_id     uuid;
  v_searchable boolean;
  v_note       text := nullif(btrim(coalesce(p_iso_note, '')), '');
begin
  if v_user is null then
    raise exception 'not authenticated';
  end if;
  if p_total_owned_qty is null or p_total_owned_qty not between 0 and 999 then
    raise exception 'total_owned_qty must be between 0 and 999';
  end if;
  if p_for_trade_qty is null or p_for_trade_qty not between 0 and p_total_owned_qty then
    raise exception 'for_trade_qty must be between 0 and total_owned_qty';
  end if;
  if p_iso is null then
    raise exception 'iso must be true or false';
  end if;
  if p_iso and p_for_trade_qty > 0 then
    raise exception 'a pin with For Trade copies cannot also be on your ISO';
  end if;
  if v_note is not null and (not p_iso or char_length(v_note) > 60) then
    raise exception 'iso_note needs iso and at most 60 characters';
  end if;
  if p_for_trade_qty > 0 and p_for_trade_qty < p_total_owned_qty
     and exists (select 1 from pg_constraint
                  where conrelid = 'public.user_pins'::regclass and conname = 'user_pins_no_split_yet') then
    raise exception 'PH_SPLIT_NOT_ENABLED: keeping some copies and trading others is not available yet';
  end if;

  select id, is_searchable into v_pin_id, v_searchable
    from public.pins where pinhunt_id = p_pinhunt_id;
  if v_pin_id is null then
    raise exception 'unknown pin %', p_pinhunt_id;
  end if;

  if p_total_owned_qty = 0 and not p_iso then
    delete from public.user_pins where user_id = v_user and pin_id = v_pin_id;
    return;
  end if;

  -- Archived pins (028): only a row you already hold may be changed.
  if not coalesce(v_searchable, false)
     and not exists (select 1 from public.user_pins where user_id = v_user and pin_id = v_pin_id) then
    raise exception 'unknown pin %', p_pinhunt_id;
  end if;

  insert into public.user_pins (user_id, pin_id, status, quantity, total_owned_qty, for_trade_qty, iso, iso_note)
  values (v_user, v_pin_id, 'owned', 1, p_total_owned_qty, p_for_trade_qty, p_iso, v_note)
  on conflict (user_id, pin_id) do update set
    total_owned_qty = excluded.total_owned_qty,
    for_trade_qty   = excluded.for_trade_qty,
    iso             = excluded.iso,
    iso_note        = excluded.iso_note;
end
$$;

revoke all on function public.set_user_pin_holding(text, integer, integer, boolean, text) from public, anon;
grant execute on function public.set_user_pin_holding(text, integer, integer, boolean, text) to authenticated;

create or replace function public.set_user_pin_holdings(p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item   jsonb;
  v_failed jsonb := '[]'::jsonb;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items must be a JSON array';
  end if;
  if jsonb_array_length(p_items) > 500 then
    raise exception 'at most 500 items per call';
  end if;
  for v_item in select * from jsonb_array_elements(p_items) loop
    begin
      perform public.set_user_pin_holding(
        v_item->>'pinhunt_id',
        (v_item->>'total_owned_qty')::integer,
        coalesce((v_item->>'for_trade_qty')::integer, 0),
        coalesce((v_item->>'iso')::boolean, false),
        v_item->>'iso_note'
      );
    exception when others then
      v_failed := v_failed || jsonb_build_array(jsonb_build_object(
        'pinhunt_id', v_item->>'pinhunt_id',
        'error', sqlerrm
      ));
    end;
  end loop;
  return v_failed;
end
$$;

revoke all on function public.set_user_pin_holdings(jsonb) from public, anon;
grant execute on function public.set_user_pin_holdings(jsonb) to authenticated;

-- ── 7. Parity: the legacy view of every row is unchanged ─────────────────────

do $$
declare
  v_off bigint;
begin
  select count(*) into v_off
    from public.user_pins
   where status is distinct from case when for_trade_qty > 0 then 'for_trade'
                                      when total_owned_qty > 0 then 'owned'
                                      else 'wanted' end
      or (status in ('owned', 'for_trade') and quantity is distinct from total_owned_qty);
  if v_off > 0 then
    raise exception 'Parity check failed on % rows. Nothing was changed.', v_off;
  end if;
end $$;

commit;

notify pgrst, 'reload schema';
