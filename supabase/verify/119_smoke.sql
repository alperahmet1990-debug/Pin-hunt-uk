-- Migration 119: smoke test of trade completion and pin locations under the
-- new triggers. STAGING only: it stops on any other project. Everything runs
-- in one transaction that is ROLLED BACK, so nothing is kept.
--
-- Before running, set the three values in the first statement: a staging
-- test collector's user id and two verified catalogue pins. Any existing rows
-- for those pins are changed inside the transaction and restored by the
-- rollback.
--
-- Success: the last statement returns 'SMOKE OK (14 checks)'. Any failure
-- raises "SMOKE FAIL: <check>" and the transaction is rolled back.

select set_config('smoke.viewer', '00000000-0000-0000-0000-000000000000', false),
       set_config('smoke.pin_a',  'PHUK-00000001', false),
       set_config('smoke.pin_b',  'PHUK-00000002', false);

do $guard$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regprocedure('public.set_user_pin_holding(text, integer, integer, boolean, text)') is null then
    raise exception 'Migration 119 is not applied. Nothing was changed.';
  end if;
end
$guard$;

begin;
select set_config('request.jwt.claims', json_build_object('sub', current_setting('smoke.viewer'))::text, true);
set local role authenticated;

do $smoke$
declare
  a text := current_setting('smoke.pin_a');
  b text := current_setting('smoke.pin_b');
  a_id uuid := (select id from public.pins where pinhunt_id = a);
  b_id uuid := (select id from public.pins where pinhunt_id = b);
  me uuid := auth.uid();
  place uuid;
  r record;
  n int := 0;
  failed jsonb;
begin
  if me is null or a_id is null or b_id is null then
    raise exception 'SMOKE FAIL: set smoke.viewer, smoke.pin_a and smoke.pin_b to a test user and two verified pins';
  end if;

  -- Start clean for both pins (restored by the rollback).
  perform public.set_user_pin_holding(a, 0, 0, false, null);
  perform public.set_user_pin_holding(b, 0, 0, false, null);
  insert into public.collection_places (name, kind) values ('Smoke test book', 'book') returning id into place;

  -- 1. Locations: fewer copies keep the location; the last copy clears it.
  perform public.set_user_pin_holding(a, 2, 0, false, null);
  insert into public.user_pin_locations (pin_id, place_id, page) values (a_id, place, 1);
  perform public.set_user_pin_holding(a, 1, 0, false, null);
  if not exists (select 1 from public.user_pin_locations where user_id = me and pin_id = a_id) then
    raise exception 'SMOKE FAIL: 1a location kept when copies go 2 -> 1'; end if; n := n + 1;
  perform public.set_user_pin_holding(a, 0, 0, true, null);
  if exists (select 1 from public.user_pin_locations where user_id = me and pin_id = a_id) then
    raise exception 'SMOKE FAIL: 1b location cleared when the last copy goes (stays on ISO)'; end if; n := n + 1;
  select status, total_owned_qty, iso into r from public.user_pins where user_id = me and pin_id = a_id;
  if r.status is distinct from 'wanted' or r.total_owned_qty <> 0 or not r.iso then
    raise exception 'SMOKE FAIL: 1c row stays as ISO only: %', row_to_json(r); end if; n := n + 1;

  -- 2. Older app: status 'wanted' on an owned pin still clears its location.
  perform public.set_user_pin_holding(a, 2, 0, false, null);
  insert into public.user_pin_locations (pin_id, place_id, page) values (a_id, place, 1);
  perform public.set_user_pin_status(a, 'wanted', 1);
  if exists (select 1 from public.user_pin_locations where user_id = me and pin_id = a_id) then
    raise exception 'SMOKE FAIL: 2 legacy move to ISO clears the location'; end if; n := n + 1;

  -- 3. Removing a pin removes its location (cascade).
  perform public.set_user_pin_holding(a, 1, 0, false, null);
  insert into public.user_pin_locations (pin_id, place_id, page) values (a_id, place, 1);
  perform public.set_user_pin_holding(a, 0, 0, false, null);
  if exists (select 1 from public.user_pins where user_id = me and pin_id = a_id)
     or exists (select 1 from public.user_pin_locations where user_id = me and pin_id = a_id) then
    raise exception 'SMOKE FAIL: 3 empty holding deletes the row and its location'; end if; n := n + 1;

  -- 4. Trade completion, current app (set_user_pin_holdings batch).
  --    Sent the last copy of an Owned + ISO pin: stays on the ISO.
  perform public.set_user_pin_holding(b, 1, 0, true, 'upgrade');
  failed := public.set_user_pin_holdings(jsonb_build_array(jsonb_build_object(
    'pinhunt_id', b, 'total_owned_qty', 0, 'for_trade_qty', 0, 'iso', true, 'iso_note', 'upgrade')));
  if jsonb_array_length(coalesce(failed, '[]'::jsonb)) <> 0 then
    raise exception 'SMOKE FAIL: 4a batch reported failures: %', failed; end if; n := n + 1;
  select status, quantity, iso, iso_note into r from public.user_pins where user_id = me and pin_id = b_id;
  if r.status is distinct from 'wanted' or not r.iso or r.iso_note is distinct from 'upgrade' then
    raise exception 'SMOKE FAIL: 4b sent last Owned + ISO copy keeps ISO: %', row_to_json(r); end if; n := n + 1;
  --    Received two copies onto an all-For-Trade pin: stays all For Trade.
  perform public.set_user_pin_holding(b, 1, 1, false, null);
  failed := public.set_user_pin_holdings(jsonb_build_array(jsonb_build_object(
    'pinhunt_id', b, 'total_owned_qty', 3, 'for_trade_qty', 3, 'iso', false, 'iso_note', null)));
  select status, quantity, total_owned_qty, for_trade_qty into r from public.user_pins where user_id = me and pin_id = b_id;
  if r.status is distinct from 'for_trade' or r.quantity <> 3 or r.for_trade_qty <> 3 then
    raise exception 'SMOKE FAIL: 4c received onto all For Trade: %', row_to_json(r); end if; n := n + 1;
  --    Received onto Owned + ISO, "Take off your ISO" ticked.
  perform public.set_user_pin_holding(a, 2, 0, true, null);
  failed := public.set_user_pin_holdings(jsonb_build_array(jsonb_build_object(
    'pinhunt_id', a, 'total_owned_qty', 3, 'for_trade_qty', 0, 'iso', false, 'iso_note', null)));
  select status, quantity, iso into r from public.user_pins where user_id = me and pin_id = a_id;
  if r.status is distinct from 'owned' or r.quantity <> 3 or r.iso then
    raise exception 'SMOKE FAIL: 4d received onto Owned + ISO, ISO taken off: %', row_to_json(r); end if; n := n + 1;

  -- 5. Trade completion, older app (set_user_pin_statuses batch).
  --    Received a copy of an Owned + ISO pin: copies go up, the ISO stays.
  perform public.set_user_pin_holding(a, 2, 0, true, 'upgrade');
  failed := public.set_user_pin_statuses(jsonb_build_array(jsonb_build_object('pinhunt_id', a, 'status', 'owned', 'quantity', 3)));
  select status, quantity, total_owned_qty, iso, iso_note into r from public.user_pins where user_id = me and pin_id = a_id;
  if r.quantity <> 3 or r.total_owned_qty <> 3 or not r.iso or r.iso_note is distinct from 'upgrade' then
    raise exception 'SMOKE FAIL: 5a older app keeps Owned + ISO: %', row_to_json(r); end if; n := n + 1;
  --    Sent one of three For Trade copies.
  perform public.set_user_pin_holding(b, 3, 3, false, null);
  failed := public.set_user_pin_statuses(jsonb_build_array(jsonb_build_object('pinhunt_id', b, 'status', 'for_trade', 'quantity', 2)));
  select quantity, total_owned_qty, for_trade_qty into r from public.user_pins where user_id = me and pin_id = b_id;
  if r.total_owned_qty <> 2 or r.for_trade_qty <> 2 then
    raise exception 'SMOKE FAIL: 5b older app sends one For Trade copy: %', row_to_json(r); end if; n := n + 1;
  --    Sent the last copy: the older app removes the pin.
  perform public.set_user_pin_status(b, 'none', 1);
  if exists (select 1 from public.user_pins where user_id = me and pin_id = b_id) then
    raise exception 'SMOKE FAIL: 5c older app removes the pin'; end if; n := n + 1;

  -- 6. Split rows are still refused (until #1092 step 2).
  begin
    perform public.set_user_pin_holding(a, 3, 1, false, null);
    raise exception 'SMOKE FAIL: 6 split write was accepted';
  exception when others then
    if sqlerrm like 'SMOKE FAIL%' then raise; end if;
    if sqlerrm not like '%PH_SPLIT_NOT_ENABLED%' then raise exception 'SMOKE FAIL: 6 unexpected error: %', sqlerrm; end if;
  end;
  n := n + 1;
  -- 7. ISO + For Trade on one pin is refused.
  begin
    perform public.set_user_pin_holding(a, 2, 2, true, null);
    raise exception 'SMOKE FAIL: 7 ISO + For Trade was accepted';
  exception when others then
    if sqlerrm like 'SMOKE FAIL%' then raise; end if;
  end;
  n := n + 1;

  perform set_config('smoke.result', format('SMOKE OK (%s checks)', n), true);
end
$smoke$;

select current_setting('smoke.result', true) as result;
rollback;
