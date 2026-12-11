# Valuation search experiment (#1118)

A controlled test of the Soldgraph eBay sold search before changing production: the same pins, searched four ways on the same day.

| Scenario | Query | Rows per search |
|---|---|---|
| A | title query (today, `shortKeywordQuery`) | 40 (no `count` sent, as today) |
| B | title query | 200 (`count=200`) |
| C | enriched query (`queries.ts` `enrichedQuery`, launch-audit 19e §1.3) plus a title-query fallback when it finds nothing | 40 |
| D | enriched query plus fallback | 200 |

C vs A and D vs B isolate the query; B vs A and D vs C isolate the page size. Soldgraph charges 1 request per search at any `count` (up to 200), so B and D cost the same as A and C.

**Soldgraph billing (docs read 11 Dec 2026).** Every search costs 1 request, **including a cache hit**. The cache is shared between customers for 15 minutes and cannot be bypassed. The allowance is a **rolling 30 days**. Plans: Lite 2,000 / $9, Starter 5,000 / $19, Pro 20,000 / $49, Business 100,000 / $149, Scale 350,000 / $499. PAYG top-ups never expire: $3 per 1,000 on any paid plan (minimum 5,000), $10 per 1,000 without a plan.

**Database writes.** `sample`, `usage` and `reference-images` read through a client that throws on anything but a select. `run` uses the existing Soldgraph client (limiter, retries, idempotency keys, budget hard stop) with an in-memory usage store, so it writes no `provider_usage` rows. Its spend is kept on a crash-safe ledger in `--out` (section 4). The only command that can write is `record-usage --write`, and its default is a dry run that prints SQL (section 6). Everything goes to `--out`, which must be a private folder outside the repository: results hold listing titles, links and images. Keys are never printed.

Code: `src/services/market/experiment/` (bundled at run time, like `market-refresh.mjs`). Tests: `*.test.ts` there and `experiment.test.mjs` here.

Run every command from `artifacts/api-server`, with Node 22.18+.

## 1. Build the sample (read-only)

```
node --env-file=.env.production scripts/valuation-experiment/experiment.mjs sample --production <production ref> --out ~/PinHunt-Private/valx
```

- Production is allowed for reads only: the demand signals (collections, live eBay listings, seller photos, past searches) exist only there. It checks `PINHUNT_ENV=production`, `PRODUCTION_PROJECT_REF` = the ref you type, a different `STAGING_PROJECT_REF`, the `SUPABASE_URL`, and that the project has no staging marker bucket. Without `--production` it runs the staging guard instead (`--env-file=.env.staging`).
- It reads the verified catalogue with light columns, keyset-paged with a pause between pages (about 120 small requests), plus `user_pins`, `market_listings` (live eBay rows), `pin_images` (seller photos) and `market_price_requests` (past searches). Then it reads the full records of the ~250 chosen pins and their Pin & Pop reference images (`pin_images`, source `pin_and_pop`; for the private validation page only).
- Strata (seed `pinhunt-1118` unless `--seed`): US 200 = popular 40, recent 2025–26 40, older ≤2019 30, LE ≤3000 30, Loungefly 25, mystery sets with 1–2-word titles 25, Paris on US 10; UK 50 = Paris 25, Disney Store UK / UK origin 15, popular in the UK (live UK listing or seller stock) 10. Each stratum is half already-searched, half never-searched where possible. A pin is drawn for one stratum and tagged with all it belongs to.
- Writes `sample.json` and `sample.csv` (every pin with its A/B query and its C/D query and fallback). **Eyeball `sample.csv` before approving the run.**
- A `sample.json` made before 11 Dec has no reference images. Add them without re-sampling: `reference-images --sample … --out … --production <ref>` (reads only) writes `reference-images.json`, which `analyse` uses.

## 2. Plan the credits (no network)

```
node scripts/valuation-experiment/experiment.mjs plan --sample ~/PinHunt-Private/valx/sample.json
node scripts/valuation-experiment/experiment.mjs plan --fixture        # a synthetic 250-pin sample, offline
```

**Full mode is the default**: all four scenarios are searched independently for every pin. The plan prints its worst case (every enriched fallback runs) and an expected figure (40% of fallbacks, 19e). Identical requests (the same query, country and count, for two pins or two scenarios) are sent once.

It also prints the cheaper alternative, `--derive-40-from-200`. Only B and D then run for every pin; A and C are the first 40 rows of B and D. A and C also run for real on 25 verification pins (`--verify-pins`), and `analyse` reports how often truncated and real results differ. **Above 5% the derived A/C results are marked invalid** and no 40-row decision is made. Use it only if the full worst case doesn't fit the allowance.

## 3. Check the allowance and the server's budget

```
node --env-file=.env.production scripts/valuation-experiment/experiment.mjs usage --out ~/PinHunt-Private/valx --production <production ref>
```

- Calls Soldgraph's `/v1/usage` (it "costs no request", see `scripts/lib/provider-balance.mjs`): plan, used, remaining (rolling 30 days) and extra (PAYG) requests.
- With `--production <ref>` it also reads, select only, the rows the production server uses for Soldgraph: `provider_usage` and `provider_budgets` for `soldgraph` (valuation: "Get a price", market refresh) and `soldgraph_seller_images` (the seller sync). Shown per ledger: this calendar month's credits and calls, the last 30 days' credits, the budget row, and experiment spend already recorded.
- Writes `usage.json`. `run` only accepts one under 1 hour old, and requires **Soldgraph remaining + extra ≥ the worst case still to send**.

**Effect on the server's budget.** The experiment and the production server share one Soldgraph account. Experiment requests come out of the account's rolling allowance at once, but the server's budget (`provider_budgets`, a UTC calendar month with a hard stop) does not see them. Until they are recorded (section 6), the server believes it has that many more requests than the account has. `usage` prints both numbers and warns when the server's remaining budget would be more than the account has left after the experiment's worst case.

## 4. Run (spends credits: maintainer approval)

```
node --env-file=.env.production scripts/valuation-experiment/experiment.mjs run \
  --sample ~/PinHunt-Private/valx/sample.json --out ~/PinHunt-Private/valx \
  --execute --approved-by "<name>" --max-credits <N>
```

It refuses, sending nothing, unless all of these hold:

- `--execute` and `--approved-by <name>`;
- `--max-credits N` with N ≥ credits already on the ledger + the worst case still to send, and ≤ 1,500 (hard ceiling);
- `usage.json` in `--out` under 1 hour old, with enough remaining for the worst case still to send;
- `SOLDGRAPH_API_KEY` set (only the key is read; `SOLDGRAPH_ENABLED` is neither read nor changed: the run builds its own client after the gate);
- `--out` outside the repository.

**Crash-safe ledger** (`ledger.jsonl` in `--out`, append-only, fsync'd after every line):

- Before each request it writes an **intent**: call key, scenarios, pins, market, query, count, page and the Idempotency-Key. After the request it writes **done**: the result and the credits the client counted.
- On a restart, a call with a done entry is never sent again.
- An intent with no done entry (a crash, a kill, a lost connection) counts as **spent** (1 credit against `--max-credits`) and is not re-sent. Add `--retry-unconfirmed` to re-send those under the **same Idempotency-Key**: Soldgraph deduplicates retries by that key, so a request it already charged is not charged again. Every request carries its key.
- A search that failed can be tried again on a later run, with a new key. The failed attempt's credits stay counted.
- Credits are cumulative across every run on the same `--out`: `--max-credits` is the total for the experiment, not per run.
- A torn last line (a crash mid-write) is dropped. Any other damaged line stops the run.

While running:

- At most 2 searches at a time and 50 calls a minute (Soldgraph allows 60).
- First searches go first, 200-row before 40-row. Fallbacks run after them, only where the first search found nothing.
- A query already sent with the other `count` waits 16 minutes. Soldgraph's 15-minute cache is shared and charged (1 request per hit) and has no bypass; the wait keeps a 40-row search from being served from, or confused with, the 200-row one.
- Each result records whether Soldgraph reported a cache hit (`cacheHit`, null when it says nothing).
- It stops at once on a quota or budget error, and never goes past `--max-credits` in total.
- Seller fields are dropped from stored rows. Listing image URLs are kept, for the private validation page only.
- Also written: `plan.json`, `approvals.jsonl`, `run-summary.json`.

## 5. Analyse and validate (offline)

```
node scripts/valuation-experiment/experiment.mjs analyse --sample ~/PinHunt-Private/valx/sample.json --out ~/PinHunt-Private/valx [--usd-per-credit 0.0045]
```

Every row goes through the production path: `mapEbaySoldRow`, per-item dedupe, `matchListing` v2 against the pin's catalogue record, then valuation v2 on the accepted rows. Writes `report.md` and `analysis.json`:

- per scenario and per stratum: raw rows, full pages, unique listings, accepted vs rejected, rejection reasons;
- pins with ≥1 valid sale, valid sales per pin (median/mean), values by band;
- latency p50/p90, credits, credits per medium/high value;
- stored rows per pin under the near-miss cap (20 for 200-row pages);
- paired comparisons with bootstrap 95% CIs and McNemar p: C vs A and D vs B (query), B vs A and D vs C (count), for all pins and for never-searched pins;
- material value changes (band change, a value appearing or disappearing, or Fair moving more than 25%);
- after validation: precision, **false positives** (accepted but wrong) and **false negatives** (rejected but correct) per scenario, false negatives by rejection reason, an estimate of wrongly rejected listings, and how many pins with no sale a false negative would have valued;
- **cost per accurately valued pin**, for medium/high values and for any band, in credits and in dollars at two rates: $3 per 1,000 (PAYG on a paid plan) and the plan's own rate (from `usage.json`; Lite if unknown; `--usd-per-credit` overrides). "Validated" counts pins whose value has ≥1 accepted sale judged correct and none judged wrong (a lower bound, since only sampled listings are judged); "estimated" is pins in the band × precision;
- the decision rule and its outcome.

The first `analyse` draws the validation sample once and writes `validation.csv`; it never redraws it. The sample has up to 150 accepted listings (round-robin across scenarios) and up to 100 rejected ones (round-robin across rejection reason × scenario). Each listing appears once, with every scenario that found it, so one judgement covers them all.

Every `analyse` also writes **`validation.html`**: open it from disk in a browser (no server needed). Per item it shows the pin (catalogue image, or the Pin & Pop reference image; PinHunt id, title, set, origin, edition, year), the listing (title, price, sold date, country, condition, image when Soldgraph returned one, link) and the matcher's decision, reason and score. Use the **Correct match / Wrong pin / Unsure** buttons or keys 1/2/3, arrows to move, an optional note. Answers autosave in the browser. **Export CSV** saves `validation-results.csv`: put it in `--out` and run `analyse` again.

## 6. Record the spend in the server's ledger

```
node scripts/valuation-experiment/experiment.mjs record-usage --out ~/PinHunt-Private/valx [--target staging]
```

Dry run (the default): writes `record-usage.production.sql` to `--out` and prints it. Nothing is written anywhere. The SQL:

- starts with the house project guard (as in `supabase/verify/production-rollout`): it stops unless the project has no staging marker bucket and `pinhunt_environment()` is `production` (or the reverse for `--target staging`);
- inserts, per calendar month, one `provider_usage` row for provider `soldgraph`, route `experiment/valuation-1118`, with the experiment's credits not yet recorded. Unconfirmed intents count 1. It is safe to re-run: a total already recorded inserts nothing, and a later, larger total inserts only the difference;
- ends with a check query and has a one-line rollback in its header.

**Effect:** the server's `soldgraph` usage for that month goes up by the experiment's credits, so its hard stop matches what the shared account has really spent. "Get a price" and the market refresh then stop that much earlier this month. Paste it into the SQL editor after the run, once the maintainer agrees.

The alternative, `--write --approved-by "<name>" --production <ref>`, writes the same single row through the server's own usage store (`record_provider_usage`) after the production guard. It handles one month only, and the SQL path is preferred.

## What the maintainer provides

- `artifacts/api-server/.env.production` with `PINHUNT_ENV=production`, `PRODUCTION_PROJECT_REF`, `STAGING_PROJECT_REF`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (read only, except `record-usage --write`) and `SOLDGRAPH_API_KEY`, the same key as on Render.
- The approval: the name, and `--max-credits`.
- A private `--out` folder, e.g. `~/PinHunt-Private/valx`.
- The judgements, through `validation.html`.
- Agreement to record the spend (`record-usage`).

## 8. Active-listing experiment (eBay Browse, offer-adjusted asking estimate)

Same 250-pin sample, searched on eBay's **live Buy It Now listings** with our own Browse key, to test an "offer-adjusted asking estimate" where sold data is missing. Design and rationale: `docs/launch-audit/19g-active-listing-valuation.md` (private). Code: `active.ts`, `active-run.ts`, `active-analyse.ts`, `rounding.ts` in `src/services/market/experiment/`.

| Scenario | Query | Rows |
|---|---|---|
| L1 | v1 Browse query (`buildSearchQueries[0]`, what the refresh sends today) | 50 (today's `limit`) |
| L2 | same | 200 |
| L3 | title query (`buildEnglishQueries[0]`; French for FR) | 200 |
| L4 | enriched query + title fallback when it finds nothing | 200 |

Markets: the pin's sample market, **UK for every pin**, and **FR** (`EBAY_FR`) for Paris-related pins. Filter as production: `buyingOptions:{FIXED_PRICE},itemLocationCountry:<GB|US|FR>`. Auctions, variation listings, for-parts items, other currencies and other countries are excluded; the v2 matcher decides the rest; one listing per seller (cheapest).

```
node scripts/valuation-experiment/experiment.mjs active-plan --sample ~/PinHunt-Private/valx/sample.json      # offline call counts
node --env-file=.env.production scripts/valuation-experiment/experiment.mjs active-run \
     --sample ~/PinHunt-Private/valx/sample.json --out ~/PinHunt-Private/valx-active \
     --execute --approved-by "<name>" --max-calls <N>
node scripts/valuation-experiment/experiment.mjs active-analyse --sample … --out ~/PinHunt-Private/valx-active --sold ~/PinHunt-Private/valx
node scripts/valuation-experiment/experiment.mjs active-purge --out ~/PinHunt-Private/valx-active [--yes]
```

- **Cost:** Browse is free. The limit is eBay's default **5,000 calls a day** for the whole application, shared with the live app's pin-page searches. `active-run` takes at most 3,000 a UTC day (`--daily-share` can lower it), one call at a time, ≤ 2 a second, and stops cleanly at the share, the cap, an auth error or HTTP 429; run it again to resume from the ledger.
- **Gate:** `--execute`, `--approved-by`, `--max-calls` ≥ calls on the ledger + worst case still to send and ≤ 4,000, `EBAY_CLIENT_ID` / `EBAY_CLIENT_SECRET` set (production keyset, not sandbox), `--out` outside the repository. Needs **no database access**.
- **Data:** each call is written to `active-ledger.jsonl` (fsync'd intent before the call, result after). Items are reduced to price, postage, buying options, condition, country, title, image, link and a **salted hash** of the seller (salt in `--out/.active-salt`); usernames and feedback are never written.
- **Analysis:** sold truth comes from the Soldgraph experiment folder (`--sold`, read only): every accepted sold listing across A–D, minus those judged wrong, valued by v2. It reports coverage (≥1/≥2/≥3 independent listings), the estimator grid (proposal vs v2.2, discount 0–25%, spread rule, postage), error by category, incremental coverage, calls per estimate and the rounding impact. It draws `active-validation.csv` (150 accepted + 75 rejected, once) and `active-validation.html`; judgements from the Soldgraph sheet with the same pin and item number are reused.
- **eBay licence:** Browse data may be kept only as temporary copies. Run `active-purge --yes` once the analysis is accepted; the report and `active-analysis.json` hold aggregates only.

## 9. Active-listing experiment via Soldgraph (default `--provider soldgraph`)

The same questions as §8, with Soldgraph as the provider (eBay active
`/v1/ebay/listings` and Vinted `/v1/vinted/listings`). `--provider ebay_browse`
keeps §8. Code: `src/services/market/experiment/sg-active.ts`.

| Scenario | What | Markets |
|---|---|---|
| E1 | eBay active, title query, 200 rows (= Browse L3) | sample market + UK; FR for Paris pins |
| E2 | eBay active, enriched query + title fallback, 200 rows (= L4) | same |
| V1 | Vinted UK, title query, one page | every pin |
| V2 | Vinted FR, French title query, one page | Paris pins |
| U1 | optional (`--uk-sold`, off): eBay UK sold, title, 200 rows | US-market pins |

1 credit per request; fallbacks counted as if all run. On the 250-pin sample
(seed `pinhunt-1118`): E1 449, E2 943, V1 231, V2 34; total 1,623 (34 shared);
with `--uk-sold` 1,807 (U1 184 unique queries).

```
node scripts/valuation-experiment/experiment.mjs active-plan --sample ~/PinHunt-Private/valx/sample.json [--uk-sold]
node --env-file=.env.production scripts/valuation-experiment/experiment.mjs usage --out ~/PinHunt-Private/valx-sg-active --production <ref>
node --env-file=.env.production scripts/valuation-experiment/experiment.mjs active-run --sample ~/PinHunt-Private/valx/sample.json \
     --out ~/PinHunt-Private/valx-sg-active --execute --approved-by "<name>" --max-credits 1623 [--uk-sold → 1807]
node scripts/valuation-experiment/experiment.mjs active-analyse --sample … --out ~/PinHunt-Private/valx-sg-active --sold ~/PinHunt-Private/valx
node scripts/valuation-experiment/experiment.mjs budget-proposal --out ~/PinHunt-Private/valx-sg-active --sold ~/PinHunt-Private/valx
```

The run uses §4's gate and ledger: usage.json under 1 hour old with enough
requests left, `--approved-by`, `--max-credits` ≥ ledger + worst case and ≤
2,500 (this experiment's ceiling), idempotency keys, crash-safe resume.
Seller usernames are kept only as a salted hash. `active-analyse` maps the
rows onto §8's analysis, compares with #1131's sold truth and reuses its
judgements by item id; the validation page is §8's.

`budget-proposal` (prepare only) writes `budget-proposal.<target>.sql` with
three separate, guarded, re-runnable sections: (a) #1131's credits, (b) this
experiment's credits, (c) a PROPOSED `provider_budgets` limit for 2026-12 and
2027-01 (used + requests left, from usage.json minus ledger spend since).
Nothing is applied.

**Expected credits** (every fallback weighted by the observed fallback rate):
≈ 1,367 without `--uk-sold`, ≈ 1,551 with it. Worst case stays the approval
figure (1,623 / 1,807).

### 9a. Preflight (offline)

```
node scripts/valuation-experiment/experiment.mjs preflight --sample ~/PinHunt-Private/valx/sample.json \
     --out ~/PinHunt-Private/valx-sg-active --sold ~/PinHunt-Private/valx [--max-credits 1623] [--uk-sold]
```

One list of every readiness check, with OK / WARN / FAIL: the `--out` folder
(outside the repo, mode 700), the sample (pin count, source, SHA-256), the
plan and its worst case against the 2,500 ceiling, `plan-preview.json` /
`plan.json` built from the same sample, seed and `--uk-sold` setting, the
validation page template (rendered from fixture rows: pin and listing images,
accepted and rejected), the ledger (spent, unconfirmed), `usage.json` age
(< 60 min) and requests left, `SOLDGRAPH_API_KEY` presence (never its value),
`--max-credits` and the sold folder. It then prints what `active-run`'s own
gate would still refuse on, apart from `--execute` and `--approved-by`.
Sends nothing and writes nothing; exit code 2 while any check fails.

### 9b. Offer-discount calibration (offline)

```
node scripts/valuation-experiment/experiment.mjs active-calibrate --sample … --out ~/PinHunt-Private/valx-sg-active --sold ~/PinHunt-Private/valx
```

For each pin + market with BOTH a validated sold value from #1131 (listings
judged wrong in `validation-results.csv` removed, medium/high confidence) and
an asking estimate from the active run, the ratio sold ÷ asking, where asking
is the engine's figure before the discount (n = 2 mean, n ≥ 3 median, trimmed,
one per seller). Reported per market × source (eBay, Vinted) and per market:
n, median ratio, IQR, implied discount (1 − median) and a distribution-free
95% CI. A change from 15% is suggested only when n ≥ 15 in that group and the
CI excludes 15%; nothing changes the default (asking-config.ts). Also part of
`active-analyse` (`active-calibration.md` / `.json`, aggregates only).

### 9c. Retention and display

Soldgraph sets no retention limit or deletion rule for active listings or
asking-price history (confirmed 11 Dec 2026). Migration 121 seeds the eBay
active sources with `retention_days` NULL and sets the Vinted active rows to
NULL. That covers what Soldgraph allows. eBay's and Vinted's own terms are a
separate question, and Soldgraph's answer does not settle them. Asking
estimates and ranges always name their sources ("Listed on eBay UK",
"Listed on Vinted FR") with counts. The individual listings behind them,
with links to the original listing, are returned only when
`MARKET_COMPS_PUBLIC_ENABLED` is `true` (default off).

### 9d. One validation page for both experiments (offline)

```
node scripts/valuation-experiment/experiment.mjs validation-combine --sold ~/PinHunt-Private/valx \
     --active ~/PinHunt-Private/valx-sg-vinted --out ~/PinHunt-Private/valx-validation
node scripts/valuation-experiment/experiment.mjs validation-split --combined ~/Downloads/combined-validation-results.csv \
     --sold ~/PinHunt-Private/valx --active ~/PinHunt-Private/valx-sg-vinted
```

`validation-combine` reads `validation.csv` (sold) and `active-validation.csv`
(active) and writes `combined.csv` (ids prefixed `sold:` / `active:`, a
`listing_kind` column) and `validation.html` to `--out` (outside the repo,
folder 700, files 600). Judgements already in `validation-results.csv` /
`active-validation-results.csv` are carried and show as answered. The same
listing for the same pin (listing URL + PinHunt id) is shown once. Each item
carries a source badge ("eBay sold", "Vinted UK listing", "Vinted FR
listing") and its own labels (sold date vs seen date, sold vs asking price).
It prints counts and how many items lack a pin or listing image.

Export CSV saves `combined-validation-results.csv`. `validation-split` writes
it back as `validation-results.csv` and `active-validation-results.csv` with
the original ids, merging with what is there: a non-empty judgement or note
is never replaced by an empty one. A de-duplicated listing's judgement goes
to both ids. `analyse` and `active-analyse` then read them unchanged.
