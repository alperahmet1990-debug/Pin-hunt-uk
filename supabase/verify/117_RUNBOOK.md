# 117: For Trade inventory reads (two steps)

Step 1 (117) is additive and safe for every app build in the field. Step 2
drops the old For Trade read policy and waits for the app update to be the
minimum version.

## Step 1: apply 117

1. Staging SQL editor: run the PRE-CHECK from the top of
   `supabase/migrations/117_for_trade_inventory_reads.sql`. All four counts
   must be 0 (the migration's guard stops otherwise and changes nothing).
2. Staging: run `supabase/migrations/117_for_trade_inventory_reads.sql`
   (its guard refuses anything but staging). It ends with
   `notify pgrst, 'reload schema'` and two check selects (3 functions,
   1 trigger).
3. Staging: run `supabase/verify/117_verify.sql` with a second test
   account's id filled in. It rolls back.
4. In the app on staging: a pin's "who has this For Trade", a set's
   traders, a collector's page and Find Trades still list pins.
5. Production: run the PRE-CHECK there, then
   `supabase/verify/production-rollout/117_for_trade_inventory_reads.PRODUCTION.sql`.

Rollback (either project): the ROLLBACK block at the top of the migration.
App builds with this change fall back to their old reads when the functions
are missing, so rolling back breaks nothing.

Local check (no database): `node supabase/verify/117_verify.mjs`.

## Step 2: drop the old policy (migration 122)

`supabase/migrations/122_drop_for_trade_read_policy.sql`, only when:

- 117 is on staging and production (done);
- production requires API level 2 (`client_requirements` 'all' = 2, set
  11 Dec), whose builds read through 117's functions;
- testers' phones have the latest over-the-air update.

1. Staging: run the PRE-CHECK from the top of the migration, then the
   migration (its guard refuses anything but staging).
2. Staging: run `supabase/verify/122_verify.sql` with a second test
   account's id filled in. It rolls back.
3. In the app on staging, as that second account: a pin's "who has this For
   Trade", a set's traders, a collector's page and Find Trades still list pins.
4. Production: the PRE-CHECK, then
   `supabase/verify/production-rollout/122_drop_for_trade_read_policy.PRODUCTION.sql`.

Rollback (either project): the ROLLBACK block at the top of the migration.

Local check (no database): `node supabase/verify/117_verify.mjs` (covers both steps).
