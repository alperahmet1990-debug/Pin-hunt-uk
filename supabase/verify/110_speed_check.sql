-- Speed check for migration 110 (PR #990, #982). Run in the STAGING SQL editor after applying 110.
-- Changes no data (it only writes a temporary table for this session): times the first page and the filter counts for six searches on the
-- full catalogue. Each line shows milliseconds; under ~3000 ms is fine for the app.
create temp table if not exists speed110 (search text, part text, ms integer, pins integer);
truncate speed110;
do $$
declare
  q text;
  s timestamptz;
  n integer;
begin
  foreach q in array array['disney', 'stitch', 'hiden mickey', 'disney villains', 'wdw hidden wave a', 'mickey'] loop
    s := clock_timestamp();
    select count(*) into n from (
      select * from public.catalogue_browse_search(regexp_split_to_array(q, ' '))
       where collection <> ''
       order by set_rank desc, collection, match_rank desc, title, pinhunt_id
       limit 240) x;
    insert into speed110 values (q, 'first page', extract(epoch from clock_timestamp() - s) * 1000, n);
    s := clock_timestamp();
    perform public.catalogue_browse_facets(regexp_split_to_array(q, ' '));
    insert into speed110 values (q, 'filter counts', extract(epoch from clock_timestamp() - s) * 1000, null);
  end loop;
end $$;
select search, part, ms, pins from speed110 order by search, part;
