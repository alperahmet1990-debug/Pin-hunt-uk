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
--
-- Rollback at the bottom.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regprocedure('public.run_retention_purge(integer)') is null then
    raise exception 'Migration 128 is not applied. Nothing was changed.';
  end if;
  if to_regclass('public.contributor_ai_usage') is null or to_regclass('public.account_deletions') is null then
    raise exception 'Migrations 047/051 are not applied. Nothing was changed.';
  end if;
end $$;

begin;

-- The purge looks these up by date.
create index if not exists contributor_ai_usage_created_at_idx on public.contributor_ai_usage (created_at);
create index if not exists account_deletions_requested_at_idx on public.account_deletions (requested_at);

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
  v_reports  integer;
  v_holds    integer;
  v_scans    integer;
  v_deletions integer;
begin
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

  -- Minimal trade records, 12 months on.
  delete from trades
   where id in (
     select id from trades
      where counterparty_deleted_at < now() - interval '12 months'
      limit v_batch);
  get diagnostics v_trades = row_count;

  -- Reports involving a deleted account, 12 months on.
  delete from user_reports
   where id in (
     select id from user_reports
      where account_deleted_at < now() - interval '12 months'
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

  -- Account deletion records (051), 24 months on.
  delete from account_deletions
   where id in (
     select id from account_deletions
      where requested_at < now() - interval '24 months'
      limit v_batch);
  get diagnostics v_deletions = row_count;

  return jsonb_build_object(
    'messages_cleared', v_messages,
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
-- drop index if exists public.account_deletions_requested_at_idx;
-- notify pgrst, 'reload schema';
-- ============================================================
