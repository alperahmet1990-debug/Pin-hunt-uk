-- ============================================================
-- Rollback for migration 097 (anon can't execute the coverage summary and set totals).
--
-- Never applied by an agent. Run in the SQL editor of the project where 097
-- was applied. Gives anon EXECUTE back on the two functions, as Supabase's
-- default privileges had it before 097. Use only while the cause of a problem
-- is fixed: coverage_allowed() still keeps anonymous callers out.
-- ============================================================

begin;

grant execute on function public.catalogue_coverage_summary(integer, text, text, text, text[], text) to anon;
grant execute on function public.catalogue_coverage_set_totals(text[]) to anon;

notify pgrst, 'reload schema';

commit;
