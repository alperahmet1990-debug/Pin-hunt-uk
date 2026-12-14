-- ============================================================
-- Migration 126: community prices show pooled figures only (#1162)
--
-- Never applied by an agent. Apply in the STAGING Supabase SQL editor, then
-- the production copy under separate approval.
--
-- Decided 11 Dec 2026 (launch legal review, decision 7): a community price is
-- shown only once enough collectors have priced a pin, and individual amounts
-- are never returned.
--
-- Rule (maintainer decision, 14 Dec 2026, after the security review):
--   - The viewer's own price is left out of the figure they see, so changing
--     it can't reveal anyone else's amount.
--   - A figure appears only when at least 3 OTHER collectors have an
--     eligible price; the viewer doesn't count toward the 3.
--   - The median, and the range from 5 collectors, are rounded to whole
--     pounds or dollars.
-- Changes to get_community_prices (065), same signature and columns, so
-- current and older apps keep working:
--   - No row for a pin with fewer than community_price_confident_min()
--     eligible collectors other than the viewer (3 today). The app already treats "no row" as
--     "no community price yet".
--   - `entries` is always NULL (it held the amounts for 1–2 collectors).
--   - Below 5 collectors, low and high equal the median. With 3 or 4
--     collectors the min and max would be individual amounts. From 5 they
--     stay the 10th and 90th percentiles, as before.
--   - 'step' is unchanged ('confident' from the threshold up, so every row
--     returned is now 'confident').
-- Eligibility (owner of the pin, account 7+ days old, not suspended, not
-- opted out, priced in the last 12 months) and the outlier trim are
-- unchanged. collector_pin_prices itself is untouched; a collector still sees
-- their own price through get_my_pin_prices.
--
-- Rollback: re-run the get_community_prices section of 065. Rolling back
-- shows individual amounts again (entries for 1–2 collectors, min and max
-- for 3–4), which the launch legal review ruled out: it needs the same
-- sign-off. Prefer fixing forward with a new migration.
-- ============================================================

do $$
begin
  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'Not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;
  if to_regprocedure('public.get_community_prices(text[], text)') is null
     or to_regprocedure('public.community_price_confident_min()') is null then
    raise exception 'Migration 065 is not applied. Nothing was changed.';
  end if;
end $$;

begin;

create or replace function public.get_community_prices(p_pinhunt_ids text[], p_currency text)
returns table (
  pinhunt_id       text,
  collector_count  integer,
  median           numeric,
  low              numeric,
  high             numeric,
  entries          numeric[],
  step             text
)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;
  if p_currency is null or p_currency not in ('GBP', 'USD') then
    raise exception 'invalid currency %', p_currency;
  end if;
  if coalesce(array_length(p_pinhunt_ids, 1), 0) > 1000 then
    raise exception 'at most 1000 pins per call';
  end if;

  return query
  with eligible as (
    select p.pinhunt_id as pid, cpp.amount
    from collector_pin_prices cpp
    join pins p       on p.id = cpp.pin_id
    join profiles pr  on pr.id = cpp.user_id
    join user_pins up on up.user_id = cpp.user_id
                     and up.pin_id = cpp.pin_id
                     and up.status in ('owned', 'for_trade')
    left join collector_price_settings s on s.user_id = cpp.user_id
    where p.pinhunt_id = any(p_pinhunt_ids)
      and cpp.currency = p_currency
      and cpp.updated_at > now() - interval '12 months'
      and pr.created_at <= now() - interval '7 days'
      and coalesce(s.include_in_community, true)
      and not exists (select 1 from user_suspensions us where us.user_id = cpp.user_id)
      -- The viewer's own price never counts toward what they see.
      and cpp.user_id <> auth.uid()
  ),
  first_pass as (
    select e.pid, count(*) as n,
           percentile_cont(0.5) within group (order by e.amount) as m
    from eligible e
    group by e.pid
  ),
  kept as (
    select e.pid, e.amount
    from eligible e
    join first_pass f on f.pid = e.pid
    where f.n < 5 or (e.amount <= f.m * 3 and e.amount >= f.m / 3)
  ),
  pooled as (
    select
      k.pid,
      count(*)::integer as n,
      -- Whole pounds or dollars.
      round((percentile_cont(0.5) within group (order by k.amount))::numeric, 0) as m,
      round((percentile_cont(0.1) within group (order by k.amount))::numeric, 0) as p10,
      round((percentile_cont(0.9) within group (order by k.amount))::numeric, 0) as p90
    from kept k
    group by k.pid
  )
  select
    po.pid,
    po.n,
    po.m,
    case when po.n >= 5 then po.p10 else po.m end,
    case when po.n >= 5 then po.p90 else po.m end,
    null::numeric[],
    'confident'::text
  from pooled po
  where po.n >= community_price_confident_min();
end;
$$;

revoke all on function public.get_community_prices(text[], text) from public, anon;
grant execute on function public.get_community_prices(text[], text) to authenticated;

commit;
