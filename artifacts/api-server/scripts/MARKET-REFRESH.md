# Soldgraph market refresh pilot (#409)

`scripts/market-refresh.mjs` searches Soldgraph for a short list of pins, stores the matching listings, and works out each pin's UK / FR / US value (valuation v2). `scripts/market-usage.mjs` shows how many credits have been used. Both run on your own laptop, against **staging** only: the staging guard refuses anything else.

Nothing here is shown in the app. The values go into `market_valuations` (the current value) and `market_valuation_history` (one row per recalculation, never changed afterwards); the listings stay in `market_listings`, which only the server can read. What the API may publish is controlled separately (see "Publishing" below).

## What it does, and what it never does

**Does:**
- Searches only the pins you list (at most 50) and the sources you name. There is no "refresh everything" option.
- Before any search, prints the **worst-case credit cost** and how many credits are **left this month**.
- Reuses what it already has. If a pin already has listings from a source that were seen recently, it doesn't search that source again: **7 days** for sold listings, **2 days** for current listings (change with `--sold-ttl-days` / `--active-ttl-days`). Soldgraph charges for its own cached results too (1 request per cache hit; its cache is shared for 15 minutes and has no bypass), so this is where the saving is.
- Runs an identical search only once, even if two pins would make it.
- Stores matched listings, plus "near misses" (same pin but a different variant, year or edition size) for catalogue research. Unrelated listings are not stored. No images, no seller details, no location text: for eBay sold listings only the **country** worked out from the location is kept.
- Searches eBay sold listings for **domestic sellers only** (`item_location=domestic`) and only counts those as evidence for that market. See "Region" below.
- Keeps listings by source (see "Retention" below). Soldgraph listings have **no age-based expiry**: they are kept as price history. eBay Browse API listings keep their configured limit (30 days). A refresh never deletes anything by age.
- Uses only recent evidence for values: sales from the last **365 days** and current listings seen in the last **30 days**. Older rows stay stored but don't count. This is decided by date, never by deleting rows.
- If the same listing matches two pins, keeps it against the better match only.
- Recalculates the value of each pin it searched, and adds one history row per market each time.

**Never:**
- Runs without `--apply`. Without it, it only reads and prints.
- Spends more than the number you confirm with `--confirm-credits`, or more than the month's budget. The budget is also enforced in the database, one credit at a time.
- Writes to the catalogue, `pins.estimated_value_gbp`, collections or the v1 eBay estimates.
- Prints your keys, listing titles, links or seller data.

## Before you start

- Node 22.18 or newer, and `pnpm install` done in the repo.
- Migrations 049, 054 and 055 applied on staging (054 adds the region columns; without it, saving listings fails. 055 adds valuation history and per-source summaries; without it, saving values fails, and Soldgraph sources still carry a 30-day `retention_days`).
- `artifacts/api-server/.env.staging` set up as for `staging:import-catalogue`, plus the Soldgraph key (the same value as on the staging Render service):
  ```
  SOLDGRAPH_API_KEY=...
  ```
  Never commit this file or paste its values anywhere. Don't put `SOLDGRAPH_ENABLED=true` in it: you switch Soldgraph on per command instead (below), so it stays off by default.
- Run every command from `artifacts/api-server`.

### Set the month's budget (optional)

Without a row, the budget is 100 credits a month (or `SOLDGRAPH_MONTHLY_LIMIT`), with a hard stop. This budget counts UTC calendar months; Soldgraph's own allowance is a rolling 30 days, so check the account too (`provider-balance.mjs`). To set it explicitly, run this in the staging SQL editor (change the month):

```sql
insert into provider_budgets (provider, month, limit_credits, hard_stop)
values ('soldgraph', '2026-10', 100, true)
on conflict (provider, month) do update set limit_credits = excluded.limit_credits, hard_stop = true, updated_at = now();
```

### Search settings (optional, #1118)

All off by default; unset means today's behaviour. Defined in `src/services/market/search-config.ts`.

| Setting | Values | Effect |
|---|---|---|
| `SOLDGRAPH_SOLD_COUNT` | `40`, `60`, `120`, `200` | Rows per eBay sold search page. Unset or anything else: no `count` is sent (Soldgraph returns 40). Same 1 credit at any size (Soldgraph allows up to 200 per request). Part of the search key, so 40- and 200-row results never share a cache entry. |
| `MARKET_NEAR_MISS_CAP` | whole number ≥ 0 | Most near-miss rows stored per pin and source in one refresh, highest score first. Unset: no cap with 40 rows, 20 when `SOLDGRAPH_SOLD_COUNT` is above 40. Accepted rows are never capped. |
| `MARKET_QUERY_STRATEGY` | `title`, `enriched` | eBay sold (UK/US) query builder. `title` (default) is today's short title query. `enriched` (`queries.ts` `enrichedQuery`, launch-audit 19e §1.3) adds distinctive set words, the inferred maker (Loungefly, BoxLunch, Hot Topic, PALM, FiGPiN, Disneyland Paris, Disney Store), `LE n` up to 3000 and up to 3 minus-words (`-lot -jumbo -chaser`), never a year. When that search returns no rows, one fallback (the title query with the same minus-words) runs. Worst case 2 credits per pin and source, so `--confirm-credits` doubles; expect about 1.4. FR searches never change. |

### Switch on the sources you want to try

All sources start disabled. In the staging SQL editor, for example for eBay UK and France sold listings:

```sql
update market_sources set enabled = true, updated_at = now()
where id in ('soldgraph:ebay_gb_sold', 'soldgraph:ebay_fr_sold');
```

The sources are `soldgraph:ebay_gb_sold`, `soldgraph:ebay_fr_sold`, `soldgraph:ebay_us_sold`, `soldgraph:vinted_gb_active`, `soldgraph:vinted_fr_active` and `soldgraph:whatnot_us_active`.

## 1. Check Soldgraph's field names with one search (1 credit)

The route and field names in the code are our best reading of Soldgraph's docs. Check them with a single search before the pilot.

Dry run (no call):
```
node --env-file=.env.staging scripts/market-refresh.mjs probe --pinhunt-id PHUK-00000001 --source soldgraph:ebay_gb_sold
```

It prints the route, the search text and the budget. Then run it for real:
```
SOLDGRAPH_ENABLED=true node --env-file=.env.staging scripts/market-refresh.mjs probe --pinhunt-id PHUK-00000001 --source soldgraph:ebay_gb_sold --apply --confirm-credits 1
```

It prints only the **names and types** of the fields Soldgraph returned (no values), how many rows our code could read, and how many matched the pin. It also prints the key names of Soldgraph's response (no values), so an empty search can be told apart from listings sitting where the code doesn't look.

The `Source` line shows the filter sent, for example `country=uk, item_location=domestic`. For eBay sold sources it also prints `Item country (parsed from location, counts only)`, for example `GB 30, unknown 6`. With the domestic filter, anything other than the site's country (GB for UK, FR for France, US for the US) or `unknown` means the filter isn't doing what we expect: post the counts on #450.

If it finds 0 rows, the pin's title may be too specific. Try a shorter search with `--query "..."` added to the same command (still 1 credit), for example `--query "disney hatbox ghost pin"`. Paste that output into issue #409 or #411. If it says "Soldgraph request failed (status 404 ...)", the route name is wrong; nothing was charged for a failed search. Either way, stop there and let the agent fix the names.

## 2. Plan the pilot (dry run)

Put the pilot pins in a text file, one PinHunt ID per line (lines starting with `#` are ignored), then:
```
node --env-file=.env.staging scripts/market-refresh.mjs --ids-file pilot-pins.txt --sources soldgraph:ebay_gb_sold,soldgraph:ebay_fr_sold
```
or list them: `--pinhunt-ids PHUK-00000001,PHUK-00000002`.

It prints the filter each source sends (for example `soldgraph:ebay_gb_sold: item_location=domestic`), for each pin how many searches it would make and which sources are still fresh, then:
- `Worst case: N credit(s)`: the most this run can spend.
- `Month 2026-10: X of 100 credits used ..., Y left`.
- Anything that would stop `--apply` (a source not switched on, over budget, and so on).

By default it makes **1 search per source per pin**. `--queries-per-source 2` (or 3) tries more wording, at up to 2 (or 3) times the cost.

With 100 credits a month: 1 for the probe, then for example 25 pins × UK sold = 25, and the same 25 × France sold = 25.

## 3. Run the pilot

Use the worst case from step 2:
```
SOLDGRAPH_ENABLED=true MARKET_VALUATION_V2_ENABLED=true node --env-file=.env.staging scripts/market-refresh.mjs --ids-file pilot-pins.txt --sources soldgraph:ebay_gb_sold,soldgraph:ebay_fr_sold --apply --confirm-credits 50
```

It refuses if `--confirm-credits` isn't exactly the worst case, or if that is more than what's left. It ends with one line per pin (searches, matches, near misses, and the value per market with its confidence), the credits it actually used, and the budget after.

If Soldgraph stops it part way (budget reached, quota, or the switch is off), it says "Stopped early"; everything found up to then is kept, and the remaining pins are untouched. Without `MARKET_VALUATION_V2_ENABLED=true` the listings are stored but no values are written.

Running the same command again within 7 days costs nothing for pins that already have sold listings: they're reused. (A search that found **nothing** usable leaves nothing to reuse, so it is searched again next time; the dry run shows it as planned.) eBay sold listings stored **without** the domestic filter (everything from before #450) are never reused this way, so those pins are searched again.

### Region: domestic sellers only (#450)

Soldgraph's `country` chooses the eBay **website** (ebay.co.uk, ebay.fr, ebay.com), not where the seller is. Without a filter, the UK and France searches returned the same international sales, with the France price converted to euros. So:

- Every eBay sold search sends `item_location=domestic`: sellers in that website's country only. The value per website is `EBAY_SOLD_ITEM_LOCATION` in `src/services/market/adapters/soldgraph-ebay-sold.ts` (`worldwide`, or no filter, are possible but those rows never count as regional evidence).
- Each stored row records the website searched, the filter sent, the displayed currency and the item's country (worked out from the location text; the text itself is not kept).
- A sale counts towards a market's value only if it was fetched with the domestic filter and its country, when known, is that market's. The value line per pin then says what was left out and why, for example `UK fair 12.15 GBP (low, 2 sold, 0 listed) (left out: region_unverified 3)`:
  - `region_unverified`: fetched without the domestic filter (all listings from before #450), or the item's country is another country.
  - `cross_market_duplicate`: the same eBay item counted for more than one market. It counts once, in the market matching its country; if its country is unknown, in none.
  - `converted_price`: Soldgraph says the price was converted (it has no such field today, so this doesn't happen yet).
- Nothing is deleted for this: the listings stay stored.

## 4. Check usage

```
node --env-file=.env.staging scripts/market-usage.mjs
node --env-file=.env.staging scripts/market-usage.mjs --months 6 --usd-per-credit 0.0045
```

Credits and calls per month and Soldgraph route, the budget, and what's left. `--usd-per-credit` adds a rough cost (0.0045 is the Lite plan, $9 / 2,000; PAYG top-ups on a paid plan are 0.003, $3 per 1,000). Months here are calendar months; Soldgraph's allowance is a rolling 30 days.

## Retention

Policy (maintainer, 21 Oct 2026; `docs/market-data/RIGHTS.md` §5): historical price data is **not deleted automatically because of its age**. Soldgraph has confirmed in writing that it sets no retention limit.

- Each source has a `retention_days` in `market_sources`. **NULL means no age-based expiry.** Migration 055 sets every Soldgraph source (`provider = 'soldgraph'`) to NULL. Their listings have no `expires_at`.
- `ebay_browse:*` keeps its configured limit (30 days). eBay's API licence is separate from Soldgraph and hasn't been reviewed for longer retention yet.
- Freshness is decided by date, never by deleting: values use sales from the last 365 days and current listings seen in the last 30 days, and the refresh cache uses the last-seen date.
- Nothing runs on a timer. A refresh never purges.
- No images, seller details or location text are stored (049, 054).
- A pin being deleted removes its listings, values and value history (cascade).

To change a source's limit, in the SQL editor (1 to 365 days, or NULL for no age-based expiry):
```sql
update market_sources set retention_days = 30, updated_at = now() where id = 'ebay_browse:ebay_gb_active';
```
A shorter limit takes effect at the next `purge`.

## Delete old listings

`purge` only deletes rows of sources **with** an age limit. It never deletes Soldgraph rows, whatever `retention_days` says, and its output lists the sources it kept and why.

Dry run, then delete:
```
node --env-file=.env.staging scripts/market-refresh.mjs purge
node --env-file=.env.staging scripts/market-refresh.mjs purge --apply
```
`--source ebay_browse:ebay_gb_active` limits it to one source. It deletes rows past their expiry, or older than the source's current `retention_days`.

To delete **every** stored listing from one source on purpose (for example if a marketplace asks; Soldgraph itself requires no deletion, RIGHTS.md §1), run this in the SQL editor. This works for any source, including Soldgraph ones:
```sql
select purge_market_listings('soldgraph:ebay_gb_sold', true);
```

Valuation history (`market_valuation_history`) can't be updated or deleted, by anyone, except when the pin itself is deleted.

## Publishing (API server switches, all off by default)

See `docs/market-data/RIGHTS.md` §3. Nothing here changes what the refresh stores or calculates: values are still worked out for every market on staging.

- `MARKET_VALUATION_V2_ENABLED=true`: the `GET /api/pins/:pinId/market-valuations` read (signed-in users), and writing values during a refresh.
- `MARKET_VALUATION_PUBLISHED_MARKETS`: comma list of markets the read returns, for example `UK`. Empty (the default) returns none. Add a market only once its evidence has been checked region-true (#411, #450). Values calculated before region provenance (method version `v2.0`) are never returned; recalculate them with a refresh.
- `MARKET_VALUATION_MIN_BAND`: the lowest confidence band the read returns: `low`, `medium` or `high` (#914). Unset means no minimum. A value below it is left out of pin detail and of the tiles' sold values, as if its market weren't published; it is still calculated and stored. A value that isn't one of the three publishes only `high`. A collector's price check that finds a value below the minimum shows "didn't find enough recent sales to give a price".
- `MARKET_PRICE_REQUEST_ENABLED=true`: lets signed-in collectors ask for one pin's eBay UK/US sold prices from the app ("Get a price"). It runs this same refresh for that pin, with daily caps, the hard monthly budget and a cache that includes empty results. See `PRICE-REQUEST.md`, which also has the pilot re-run and the batch design.
- `MARKET_COMPS_PUBLIC_ENABLED=true`: the comparable-sales endpoint `GET /api/pins/:pinId/market-comps?market=UK&limit=20` (signed-in users; date, price, currency, marketplace, source and a cleaned link only). Off returns 404 for everyone. It is separate from the valuation switch and stays off until the marketplace terms are resolved (RIGHTS.md §2).

## Switching it all off

- Soldgraph is off unless you put `SOLDGRAPH_ENABLED=true` in front of a command. The staging Render service keeps `SOLDGRAPH_ENABLED=false`.
- To switch a source off: `update market_sources set enabled = false where id = '...';`.

## Scheduled refresh: off

There is no scheduled refresh. Nothing runs on a timer, and no workflow or cron job exists for this. After the pilot, if you want one, it would be a separate ticket that you approve, and would run this same script with a fixed pin list (never the whole catalogue), the same caps, and the cache, so a weekly run only pays for listings older than the TTL.

## Demand-led asking refresh (off by default)

`scripts/market-demand-refresh.mjs` picks which pins get an asking (active-listing) search from demand: ISO, For Trade and owned counts from `user_pins`, collector price requests (last 180 days), and how long ago each source was last refreshed. Pins with a medium/high sold value in that market are skipped (asking is a fallback). Scans, views and seller stock are not recorded yet and count as 0.

```
node --env-file=.env.staging scripts/market-demand-refresh.mjs --dry-run --sources soldgraph:ebay_gb_active,soldgraph:vinted_gb_active
```

The dry run only reads. It plans as if the flag and the active opt-in were on for the sources you name, then prices the plan through this refresh's own dry run (cache, dedupe, budget) and prints the searches and the total worst-case credits. It says which switches are still off.

`--apply` refuses unless `MARKET_DEMAND_REFRESH_ENABLED=true` and every check of `refresh --apply` passes for the whole plan: `SOLDGRAPH_ENABLED`, the key, the month's budget, `--confirm-credits` equal to the total worst case, `market_sources` rows enabled, `MARKET_SOURCES_ENABLED_ACTIVE` and `MARKET_SOURCES_DISABLED_INGEST`. It then runs one refresh per source (at most 50 pins each), each capped at its own worst case, and stops at the first refusal or stop. `--max N` limits the searches (default 50).

## eBay live listings (#856)

`ebay_browse:ebay_gb_active` and `ebay_browse:ebay_us_active` search eBay's
current Buy It Now listings (Browse API) for the same pins. They are free: no
Soldgraph credits, so `--confirm-credits 0`, and up to 500 pins per run when
only eBay sources are given. Each source is filtered to sellers in its own
country, keeps one listing per seller, and goes through the same matcher as
sold prices. A pin valued from listings only shows as an asking price (basis
`listings` / `listings_offer_adjusted`), never mixed into sold figures, and a
single matching listing gives no value.

Needs migration 098 (both sources enabled) and `EBAY_CLIENT_ID` /
`EBAY_CLIENT_SECRET` in the env file. Production, maintainer only:

    MARKET_VALUATION_V2_ENABLED=true node --env-file=.env.production scripts/market-refresh.mjs \
      --production <ref> --ids-file pins.txt \
      --sources ebay_browse:ebay_gb_active,ebay_browse:ebay_us_active --apply --confirm-credits 0

It prints the plan, then asks for the production ref before searching or
writing. The probe command is Soldgraph-only.

## Source controls (pending clarification, 11 Dec 2026)

`MARKET_SOURCES_DISABLED_INGEST` and `MARKET_SOURCES_DISABLED_VALUATION` take comma lists of source ids or `provider:*` prefixes (docs/market-data/RIGHTS.md §3a). Set them in the shell for a script run and on Render for the API server.

- **Ingest-disabled source:** the dry run prints `Disabled for ingest (MARKET_SOURCES_DISABLED_INGEST): …`. `--apply` refuses with the same reason. `probe` and price requests refuse too.
- **Valuation-disabled source:** its stored rows stay in `market_listings` but are not read when values are recalculated (refresh, rematch). Recalculation still writes a history row first, as before. If the current value it replaces used a disabled source and has no history row, that value is copied to history first. Nothing is deleted.
- **Unset (the default):** behaviour is unchanged.

For example, to stop our own eBay Browse key feeding new fetches and values while clarification is pending:

```
MARKET_SOURCES_DISABLED_INGEST=ebay_browse:* MARKET_SOURCES_DISABLED_VALUATION=ebay_browse:* \
  node --env-file=.env.staging scripts/market-refresh.mjs --ids-file pins.txt --sources soldgraph:ebay_gb_sold
```

**Don't run `purge` on the `ebay_browse:*` sources while clarification is pending.** Rows are kept with their provenance.

### Provenance report (read-only)

```
node --env-file=.env.staging scripts/market/provenance-report.mjs --out ~/PinHunt-Private/provenance
node --env-file=.env.production scripts/market/provenance-report.mjs --production <ref> --out ~/PinHunt-Private/provenance
```

The report lists the sources each `market_valuations` and `market_valuation_history` row used. They come from the row's recorded `sources` / `source_summaries`, or are reconstructed from accepted listings when none is recorded. It also counts eBay Browse-derived rows. It only reads. The output directory must be outside the repository and is created with mode 700.

