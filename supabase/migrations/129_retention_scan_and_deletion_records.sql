-- ============================================================
-- Migration 129: retention periods for scan records and account deletion
-- records (#1161, launch legal review item B4). Needs 128.
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor, run
-- supabase/verify/129_verify.sql there, then:
--   notify pgrst, 'reload schema';
-- Production is a separate approval.
--
-- Decided 11 Dec 2026:
--   - Scan records (contributor_ai_usage, 047): 90 days.
--   - Account deletion records (account_deletions, 051): 24 months.
--   - Server logs (30 days) and support email (24 months) are settings
--     outside the database: docs/release/DATA-RETENTION.md.
--
-- run_retention_purge() (128) gains these two steps, with the same batch
-- size, and returns two more counts. Nothing runs on a schedule unless
-- RETENTION_PURGE_ENABLED=true on the API server.
--   - Scan records: every reader looks back 24 hours at most (usage caps,
--     repeat-photo reuse, scan outcomes), so 90 days removes nothing in use.
--   - Deletion records: only finished ones (status 'completed') go, 24
--     months after they finished. A started or failed deletion stays
--     visible until it is resolved.
--
-- run_retention_purge is redefined here in full: 128's steps plus these
-- two, replacing 128's definition. A later migration that changes the
-- purge must carry every step.
--
-- Indexes: two new ones, nothing dropped. The retention-date guards that
-- were here are in 128 now. The contributor_ai_usage index is
-- built inside the transaction, which briefly holds back scan inserts on a
-- large table: apply at a quiet time.
--
-- Rollback at the bottom.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regprocedure('public.run_retention_purge(integer)') is null
     or to_regprocedure('pinhunt_private.trade_keep_columns()') is null then
    raise exception 'Migration 128 is not applied. Nothing was changed.';
  end if;
  if to_regclass('public.contributor_ai_usage') is null or to_regclass('public.account_deletions') is null then
    raise exception 'Migrations 047/051 are not applied. Nothing was changed.';
  end if;
end $$;

begin;

-- The purge looks these up by date.
create index if not exists contributor_ai_usage_created_at_idx on public.contributor_ai_usage (created_at);
create index if not exists account_deletions_completed_at_idx
  on public.account_deletions (completed_at) where status = 'completed';

create or replace function public.run_retention_purge(p_batch integer default 5000)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_batch    integer := least(greatest(coalesce(p_batch, 5000), 1), 50000);
  v_messages integer;
  v_trades   integer;
  v_pending  integer;
  v_reports  integer;
  v_holds    integer;
  v_removed  integer;
  v_events   integer;
  v_scans    integer;
  v_deletions integer;
begin
  if pinhunt_private.is_client_request() then
    raise exception 'Service role only' using errcode = '42501';
  end if;
  -- Messages from deleted accounts, 90 days on.
  update conversation_messages
     set body = 'Message deleted',
         message_type = 'text',
         pin_ids = '[]'::jsonb,
         for_trade_pin_ids = '[]'::jsonb,
         photo_urls = '[]'::jsonb,
         text_cleared_at = now()
   where id in (
     select id from conversation_messages
      where sender_deleted_at < now() - interval '90 days'
        and text_cleared_at is null
        and sender_id is null
        and removed_at is null
      limit v_batch);
  get diagnostics v_messages = row_count;

  -- Messages a moderator removed are evidence: 12 months on.
  update conversation_messages
     set body = 'Message deleted',
         message_type = 'text',
         pin_ids = '[]'::jsonb,
         for_trade_pin_ids = '[]'::jsonb,
         photo_urls = '[]'::jsonb,
         text_cleared_at = now()
   where id in (
     select id from conversation_messages
      where sender_deleted_at < now() - interval '12 months'
        and text_cleared_at is null
        and sender_id is null
        and removed_at is not null
      limit v_batch);
  get diagnostics v_removed = row_count;

  -- Moderation records of those messages, 12 months on.
  delete from message_moderation_events
   where id in (
     select e.id from message_moderation_events e
       join conversation_messages m on m.id = e.message_id
      where m.sender_id is null
        and m.sender_deleted_at < now() - interval '12 months'
      limit v_batch);
  get diagnostics v_events = row_count;

  -- A waiting proposal whose collector's account went mid-deletion (made
  -- after prepare_account_deletion): removed at once, like every other
  -- waiting proposal. Counted with trades_removed.
  delete from trades
   where id in (
     select id from trades
      where status = 'pending' and (initiator_id is null or recipient_id is null)
      limit v_batch);
  get diagnostics v_pending = row_count;
  -- Trade messages on kept trades (only made mid-deletion; prepare removes
  -- the rest).
  delete from trade_messages
   where id in (
     select tm.id from trade_messages tm join trades t on t.id = tm.trade_id
      where t.initiator_id is null or t.recipient_id is null
      limit v_batch);

  -- Minimal trade records, 12 months on.
  delete from trades
   where id in (
     select id from trades
      where counterparty_deleted_at < now() - interval '12 months'
        and (initiator_id is null or recipient_id is null)
      limit v_batch);
  get diagnostics v_trades = row_count;
  v_trades := v_trades + v_pending;

  -- Reports involving a deleted account, 12 months on.
  delete from user_reports
   where id in (
     select id from user_reports
      where account_deleted_at < now() - interval '12 months'
        and (reporter_id is null or reported_user_id is null)
      limit v_batch);
  get diagnostics v_reports = row_count;

  -- Expired holds.
  delete from moderation_holds
   where id in (select id from moderation_holds where expires_at <= now() limit v_batch);
  get diagnostics v_holds = row_count;

  -- Scan and photo clean-up records (contributor_ai_usage, 047), 90 days on.
  -- Usage caps and repeat-request reuse look back 24 hours only.
  delete from contributor_ai_usage
   where id in (
     select id from contributor_ai_usage
      where created_at < now() - interval '90 days'
      limit v_batch);
  get diagnostics v_scans = row_count;

  -- Finished account deletion records (051), 24 months on. Started or
  -- failed ones stay until resolved.
  delete from account_deletions
   where id in (
     select id from account_deletions
      where status = 'completed'
        and coalesce(completed_at, requested_at) < now() - interval '24 months'
      limit v_batch);
  get diagnostics v_deletions = row_count;

  return jsonb_build_object(
    'messages_cleared', v_messages,
    'removed_messages_cleared', v_removed,
    'moderation_events_removed', v_events,
    'trades_removed', v_trades,
    'reports_removed', v_reports,
    'holds_removed', v_holds,
    'scan_records_removed', v_scans,
    'deletion_records_removed', v_deletions);
end;
$$;

revoke all on function public.run_retention_purge(integer) from public, anon, authenticated;
grant execute on function public.run_retention_purge(integer) to service_role;

commit;

-- ============================================================
-- Rollback (staging): re-run the run_retention_purge section of 128, then
-- drop index if exists public.contributor_ai_usage_created_at_idx;
-- drop index if exists public.account_deletions_completed_at_idx;
-- notify pgrst, 'reload schema';
-- ============================================================
