-- Rollback for 099_photo_credits.sql: remove the two credits it set.
-- Run in the project being rolled back (staging first); the notice below says
-- which one this is. Seller credits are not touched. Photos published after
-- 099 with these same credits lose them too.
do $$
begin
  raise notice 'Rolling back 099 in: %', case
    when exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then 'STAGING'
    when to_regprocedure('public.pinhunt_environment()') is not null then (select public.pinhunt_environment())
    else 'UNKNOWN project' end;
end $$;

update pin_images set attribution_text = null
 where (source = 'collectible_pintrader' and attribution_text = 'Collectible PinTrader')
    or (source = 'pinhunt_bulk_upload' and attribution_text = 'PinHunt admin');
