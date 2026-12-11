# Pin pricing (market value): design

Status: **design, 30 Nov 2026; partly superseded 11 Dec 2026 (see the update below).** No code, no migrations, nothing applied. Every migration below is a proposal with a number reserved, not a file.

Read with: [RIGHTS.md](RIGHTS.md) (what we may store and show), `docs/release/LAUNCH-BLOCKERS.md` (L1, L2), `.agents/memory/ebay-integration.md`, `.agents/memory/sold-price-requests.md`, `artifacts/api-server/scripts/SELLER-IMAGES.md`.

## Update, 11 Dec 2026: what replaces parts of this design

The maintainer's 11 Dec decisions change the tiers and the discount rule below. Where this update and the original sections disagree, **this update wins**. The code is valuation method **v2.3** (#1146): `services/market/asking-estimate.ts` and `asking-config.ts`, reusing the v2 engine. There is no new engine.

**Provider.** Soldgraph is the primary marketplace data provider for both sold and active evidence. Its permissions and their limits are in [RIGHTS.md](RIGHTS.md) §1, §1a and §2. Our own eBay Browse key is for shopping and referral only. Its pricing use is switched off by the #1142 safeguards (RIGHTS §3a).

**Hierarchy, per pin and per market (UK, US, FR kept separate; no currency conversion):**

| Order | Evidence | Rule | Basis label |
|---|---|---|---|
| 1 | Sold (Soldgraph eBay sold, region-verified) | v2 as before (tiers A and B) | `sold` |
| 2 | Active listings: Soldgraph eBay active, plus Vinted for UK and FR | Used only when there are no usable sales. Needs **≥2 independently matched listings**: one per item, one per seller, and seller-less near-duplicates collapsed. Outliers are trimmed on raw asking prices. **n=2:** mean −15%. **n≥3:** median −15%. Two listings more than 2× apart give an indicative figure only. | `listings_offer_adjusted` |
| 3 | One listing | Indicative asking price only, with no discount and no value | `single_listing` |
| 4 | Community (members' price) | Shown beside the others and never blended in. The headline only when there's no marketplace evidence | `members` |
| — | Nothing | "Not enough evidence" | `none` |

**Changes from the original sections:**
- **§3.1 discount.** The default is now **15% off every listing** (`MARKET_ASKING_DISCOUNT_POLICY=all`), not Best Offer listings only. **§3.1 averaging:** **the median for n≥3** replaces the mean; n=2 still uses the mean. `best_offer_only` (#820) is still available as a setting.
- **§3.1 Vinted.** Vinted asking prices are now active-listing evidence in their own market (UK, FR), labelled "Listed on Vinted". The same 15% applies until calibration (below) says otherwise per source.
- **§3.2 calibration.** It now runs on the paid 250-pin active-listing experiment. For pins with both a validated sold value and an active-listing median in the same market, it reports `sold / asking` per market and per source (eBay or Vinted), with n and spread. The 15% default changes only by maintainer decision, and only where the sample supports it.
- **Labels.**
  - Every value carries an evidence type (`sold`, `listings_offer_adjusted`, `single_listing`, `members`) and a confidence label kept separate from sold confidence bands.
  - Values also carry source labels ("Listed on eBay UK", "Listed on Vinted UK"), `nSupporting`, the discount used and policy, and the evidence refresh date (migration 121).
- **Rounding.** This is the agreed presentation-only policy and is unchanged:
  - Under 20: nearest 1. Under 100: nearest 5. Under 500: nearest 10. Otherwise: nearest 25.
  - Shown with a "~" prefix. A positive value never rounds to 0. Totals are rounded from unrounded values.
  - Never applied to listing, transaction, retail, purchase or personal prices.
- **Retention.** Active listings and asking-price history are kept with no age-based deletion (RIGHTS §5). Each recompute keeps the previous value in `market_valuation_history`.
- **Refresh.** Refreshes are demand-led: pins collectors look at, want or trade are refreshed first, within the hard monthly budget.
- **Links.** Original listing links are recorded with the evidence. Showing individual listings and links publicly stays behind the existing public raw-listing flag (RIGHTS §3) until the marketplace position (RIGHTS §2) allows it.

**Still gated:**
- Turning on any active source.
- Applying migration 121.
- The paid experiment.
- Publishing any marketplace-derived value. Publishing eBay-derived values also waits for eBay's answer on third-party data (RIGHTS §2 and §8).

## 0. Summary

- **One headline value per pin and market (UK first), chosen by precedence:** eBay sold prices → eBay live listings, averaged, with Best Offer listings reduced by 15% → PinHunt members' price.
- **The PinHunt members' price is shown beside the eBay value, never blended into it.** It becomes the headline only when there's no eBay evidence.
- **Most of this already exists.** It is valuation v2 (`services/market/valuation-v2.ts`, `market_listings`, `market_valuations`), the Soldgraph client with its budget ledger, and the community price (migration 065). The new work:
  1. a different rule for the "listings" basis (−15% instead of today's weighted median at weight 0.3);
  2. moving live listings into v2 with the v2 matcher;
  3. a sold-detection link between a live listing and its later sale, by eBay item number;
  4. three small additive migrations (095–097).
- **Answer to the maintainer's question: yes, with limits.**
  - A live listing that later sells can be found in Soldgraph by its eBay item number.
  - It is found by sweeping (per seller for authorised sellers, per pin for everyone else) and matching the item number. It is not a direct lookup: no item-ID filter is confirmed (§5.4).
  - The sweep has to run within Soldgraph's ~90-day window.
  - For a Best Offer sale, the sold price we get is probably the listed price, not the accepted price (§3.3).

## 1. What exists today (inspected)

| Piece | Where | What it does now |
|---|---|---|
| **v1 eBay valuation** (pin page "Market value") | `services/valuation.ts`, `routes/market-value.ts`, `pin_market_estimates` + `ebay_listing_snapshots` (016), app `MarketValueSection.tsx` / `useMarketValue.ts` | eBay Browse **asking** prices, `buyingOptions:{FIXED_PRICE}` + `itemLocationCountry`. Uses the v1 matcher (`scoreListing`), 1.5×IQR trimming and a median. Labelled "eBay asking prices · N UK listings", with the note "not sold prices". |
| **Valuation v2** | `services/market/valuation-v2.ts`, `valuation-v2-service.ts`, `refresh/*`, `market_sources` / `market_listings` / `market_valuations` (049, 054, 055) | Per market, sold first. Best Offer-accepted rows are excluded (price unknown). 365-day recency taper, IQR trimming, Low/Fair/High = weighted p20/median/p80, explained confidence. Basis is "sold", "listings" or "none". Active rows have weight 0.3 and only count with fewer than 3 sold rows; Fair is capped at sold anchor +15%. Flag-gated off in production (`MARKET_VALUATION_V2_ENABLED`, publication allow-list empty). |
| **Soldgraph client** | `services/soldgraph/*` | Kill switch `SOLDGRAPH_ENABLED`, budget ledger `provider_usage` / `provider_budgets` (049), atomic credit reservation, 60 req/min limiter, idempotency keys. Charges **1 credit per billable search page**, including a page Soldgraph answers from its cache (a cache hit costs 1 request; the cache is shared for 15 minutes and cannot be bypassed). Polls cost 0. The ledger counts UTC calendar months; Soldgraph's own allowance is a rolling 30 days. |
| **"Get a price"** | `services/market/price-request/*`, 079 | Per-pin Soldgraph sold search on demand, with caps and a cache. Fails closed. |
| **Seller sold history** (branch `claude/seller-sold-history`, draft 093) | `scripts/lib/seller-sold.mjs` | `GET /v1/ebay/sold?seller=&sort=recently_sold&count=200&country=`, resumable. Writes `seller_items.sold_at` and the generated `ebay_item_id`. **No prices** stored there. Its own ledger: `soldgraph_seller_images`. |
| **Authorised seller live listings** | 090, 092, `scripts/lib/seller-images.mjs` | Browse ingestion into `seller_items`. No prices kept, on purpose. |
| **Listing-first matcher ("v2 listing-first")** | `scripts/lib/seller-images.mjs` `prematchItem` / `scoreCandidate` (merged with PR #812) | Listing → catalogue candidates, with strong / ambiguous / possible_new_pin. |
| **Pin-first matcher v2** | `services/market/matching.ts` `matchListing(pin, title, {mode:"v2"})` | Used by the v2 refresh. Rejections for year, LE/edition, variant, bundle and complete set, with stable `rejectionReason`s. |
| **Member prices** | `collector_pin_prices` + `get_community_prices()` (065); `external_sale_listings.asking_price` (004, `app/sell/[pinId].tsx`, `app/my-listings.tsx`) | **Community price:** the median of collectors' own prices for pins they own or have For Trade. Opt-out, 7-day account age, 12-month freshness, 3×/⅓ outlier rule from 5 collectors, "early" or "confident" step. **External sale listings:** a member's own Vinted/eBay/other listing link with an optional asking price. Trades (`trade_items`, 070) carry **no price**. |

The matcher figures in the brief (v1 52% precision / 90% recall; listing-first v2 100% / 94%) come from the PR #812 evaluation. I couldn't find them recorded in the repo. The pin-first v2 golden test (`matching.golden.test.ts`) requires ≥95% precision.

## 2. Data sources and precedence

Per pin, per market (UK → GBP; US → USD; FR is never searched, #411). Currencies are never converted.

| Tier | Evidence | Condition | Headline figure | Basis label |
|---|---|---|---|---|
| **A** | Soldgraph eBay sold (`soldgraph:ebay_gb_sold`), region-verified, Best Offer-accepted rows excluded | ≥3 usable sold rows | v2 as today: Fair = weighted median, Low/High = p20/p80 | `sold` |
| **B** | 1–2 usable sold rows | — | Fair = sold median. Live listings only narrow or cap, as today. No Low/High. | `sold` (few) |
| **C** | eBay live listings (Browse, `ebay_browse:ebay_gb_active`, plus the authorised-seller live listings once in `market_listings`) | 0 sold, **≥2** usable listings | **Offer-adjusted** = mean of the listings left after the outlier rules (§2.2, judged on raw asking prices), each Best Offer listing then counted 15% lower (§3.1) | `listings_offer_adjusted` |
| **D** | One live listing, or 2 that fail the outlier rule (§2.2) | 0 sold | No value. Show the asking price(s), e.g. "1 listing on eBay at £X (asking)", with no discount applied. | `single_listing` |
| **E** | PinHunt members' price (community price, 065) | No eBay evidence | Community median, at "confident" step only; at "early", show the totals 065 already allows | `members` |
| — | Nothing | — | "Not enough data" (and "Get a price" where enabled) | `none` |

Sold always beats listings, because asking prices are only what sellers hope for. Soldgraph's `median_excluding_best_offer` summary stays the fallback sold anchor, as now.

### 2.1 Common rules (all eBay tiers)

- **Item price only.** Postage is never included (same as v1 and v2).
- **Match first.** Only rows that pass the v2 matcher count (§7). Rejected rows are stored with their `rejection_reason` as now (no age-based deletion for Soldgraph rows, RIGHTS §5).
- **Freshness.**
  - Sold rows use the existing 90-day full weight, tapering to 0.4 at 365 days.
  - Live rows need `last_seen_at` within 7 days for tier C. Today's v2 `activeMaxAgeDays` is 30; propose 7 for the −15% rule, because a listing not seen for weeks has probably sold or ended.
- **Condition.** "New" and "pre-owned / used" are treated the same for pins (most are traded used). Rows marked "for parts", "damaged", "scrapper" or "fake" are rejected. Add these to `BASE_EXCLUDE_TERMS` as a matcher change, tested against the golden set.
- **Auctions.**
  - Sold auctions are valid sold evidence.
  - Live auctions are **never** live evidence: the current bid isn't a price. The Browse filter already asks for `FIXED_PRICE` only.

### 2.2 Outliers

| Points | Rule |
|---|---|
| ≥5 | 1.5×IQR trim (existing v1 and v2 rule) |
| 3–4 | Drop any point above 3× or below ⅓ of the median (the community-price rule, 065) |
| 2 | Both kept, unless one is more than 3× the other. Then there is **no tier C value**: show both asking prices with no estimate (tier D, as for a single listing). |

On top of these, per seller: **one row per seller** in tier C (their lowest-priced listing of that pin). This stops one dealer with ten copies, or a "buy 1 of 10" multi-quantity listing, outweighing everyone else. Browse gives the seller username. We use it for this de-duplication in memory only and never store it in market tables (RIGHTS §5, 049/054).

### 2.3 Minimum sample sizes

| Use | Minimum |
|---|---|
| Sold Low/Fair/High | 3 sold (existing `minSoldForRange`) |
| Sold Fair only | 1 sold |
| Tier C (−15%) value | 2 listings from 2 different sellers, after outlier rules |
| Tier C Low/High | 4 listings. Low/High = min/max of the per-listing figures after the outlier rules (Best Offer listings at asking × 0.85, others at asking, §3.1). Otherwise Fair only. |
| "High" confidence band | 5 sold (existing). Tier C is capped at "low" (existing cap for basis "listings"). |
| Members' price as headline | `community_price_confident_min()` collectors (065) |

### 2.4 Lots, sets and multi-pin listings

- **Never divide a lot price by the number of pins.** Lots, bundles, "choose your pin", "pick one" and variation listings are rejected for single-pin valuation:
  - the matcher v2 bundle / complete-set rules;
  - `looksLikeMultiPinListing` from `seller-images.mjs`;
  - Browse `itemGroupHref` or a price range, which means a variation listing.
- **Complete-set listings** count only for the catalogue **set record** (`isSetRecord(pin)`), because sets are first-class catalogue objects. They never count for the set's individual pins.
- **"Pin + card / backer only"** listings are treated as the pin. "Card only" / "backer only" with no pin is rejected (a matcher term).
- **Multi-quantity listings** count once: one row per item id, whatever its `estimatedAvailabilities`.
- Rejected lot rows are kept with their reason for later work (e.g. a "lot value" feature), but never used for a single pin.

## 3. The −15% rule

### 3.1 Where it applies

- **Only tier C:** no usable sold rows and ≥2 live eBay listings from different sellers.
- **Not** to sold prices.
- **Not** to tier B. Sold evidence already includes the discount.
- **Not** to a single listing (tier D).
- **Not** to Vinted / Whatnot asking prices. Vinted offers and Whatnot auctions behave differently. They stay secondary "asking" evidence, unused for the headline.
- **Not** to members' prices.
- **Applied to the mean** (as the maintainer asked, #820). Outliers are removed first (§2.2); the mean is then taken of the listings that remain. Removing outliers first matters more for a mean than for a median, because one extreme price moves a mean a lot.
- **Configurable, not hard-coded.**
  - The discount is stored as `offer_discount`, default `0.15`, in the proposed pricing settings (§6, 096). It can be changed without a release, like `community_price_confident_min()`.
  - Every valuation records the discount it used, so values computed under different settings can be told apart.

**Decided (maintainer, 30 Nov 2026, #820): Best Offer listings only, using the mean.** Browse returns `buyingOptions` per item:
- A listing with `BEST_OFFER` enabled counts at its asking price × (1 − 0.15).
- A listing without Best Offer counts at its asking price, unchanged: the price can't be negotiated.
- The tier C value is worked out in two steps. First, the outlier rules (§2.2) remove listings, judged on their raw asking prices before any discount, so the discount can't push a listing in or out. Then the value is the mean of the per-listing figures for the listings that remain.
- Tier C still needs ≥2 listings from different sellers, whether or not they have Best Offer. A tier C value with no Best Offer listings is a plain average of asking prices, and its label says so (§3.4).
- `buying_options` is stored per row (095). `offer_discount_scope` in the settings (096) defaults to `best_offer_only`, and `all` stays available if the calibration (§3.2) argues for it.

### 3.2 Calibrating 15%

There is no ground truth for accepted Best Offer prices (§3.3). Calibrate indirectly in the staging pilot:
- For pins with both ≥3 usable sold rows **and** ≥2 live listings, compute `sold_median / live_mean`.
- Report the distribution, split by Best Offer enabled vs not.

If the typical ratio is close to 0.85, the rule holds. If not, the maintainer picks a new default. This is a report run once over stored data, at no extra credit cost.

### 3.3 Best Offer price: what we know

- `soldgraph-ebay-sold.ts` (#403): Soldgraph reports `best_offer_accepted` but **not the accepted price**.
- The live-shape fixture from the staging probe (`__fixtures__/soldgraph/ebay-sold-uk-live-shape.json`) shows a Best Offer-accepted row with `format: "best_offer"` and `displayed_price` equal to the listing's price. That matches eBay's sold page, which shows the original price struck through.
- So the current adapter stores those rows with `price = null` and `listedPrice = displayed price`, and v2 excludes them.
- **This design keeps that.** A Best Offer-accepted sold row never counts as a sale at its displayed price.

**Option (needs maintainer approval):** use a Best Offer-accepted sale as **weak** evidence at `listedPrice × (1 − offer_discount)`:
- weight 0.5;
- only when there are fewer than 3 clean sold rows;
- labelled as estimated.

This applies the same −15% assumption to sold data. It's off by default, behind a setting in 096.

Rows where Soldgraph doesn't report Best Offer status (`sold_possible_offer`) keep today's treatment: they count, but are capped at Fair when High is calculated, and they lower confidence.

### 3.4 Labels for users

These must follow the asking-price wording rules in `.agents/memory/catalogue-validation.md`. Never say "sold" for asking-price figures. Draft copy (the UI ticket finalises it):

| Basis | Headline | Line under it |
|---|---|---|
| sold | "£24 typical sold price" | "Based on 7 eBay UK sales · latest 12 days ago" (sales up to 12 months old count, older ones less, §2.1) |
| sold (few) | "£24 from 2 recent sales" | "Few sales: treat as a guide" |
| listings_offer_adjusted | "About £21 (estimated)" | "From 4 current eBay UK listings, averaged. Listings that accept offers are counted 15% lower, our estimate of a typical accepted offer. Not a sold price." With no Best Offer listings: "Average asking price of 3 current eBay UK listings. Not a sold price." |
| single_listing | "1 listing on eBay UK at £25" | "Asking price only. Not enough data for an estimate." |
| members | "£20 PinHunt members' price" | "Median of prices set by N collectors who own this pin" |

There is always an info ("i") sheet explaining the method and the 15% assumption. The confidence band is shown as now.

## 4. Members' prices with eBay prices

- **Shown side by side, not blended.** The pin page shows the eBay-based value (tiers A–D) and, separately, the **PinHunt members' price** (`get_community_prices`). The existing CV-04 two-price card (branch `claude/cv-04-two-price-card`) already has this shape.
- **Why not blend:**
  - different populations (collectors' own valuations, mostly for trading, vs eBay buyers);
  - members' prices are self-reported and easy to game with a few accounts;
  - blending would hide the source, which would break the provenance rule in RIGHTS §4.
- **Headline fallback.** When there's no eBay evidence (tier none), the members' price at "confident" step becomes the headline (tier E), labelled as such.
- **Disagreement hint, not a merge.** When both exist and differ by more than 50%, show a neutral line: "Collectors here value it differently from eBay". This is derived only, with no member data exposed.
- **Member external listings (`external_sale_listings.asking_price`).**
  - Not used as eBay evidence.
  - When `platform = 'ebay'`, the listing URL holds an eBay item number. Extract it (097) so that item:
    - isn't double-counted if Browse also returned it;
    - can join the sold-detection flow (§5), since it's a live listing the app shows.
  - Their asking prices may later feed a "members' asking prices" line. That isn't proposed now, because those are personal listings and need a privacy review first.
- **Trades carry no price.** "Collector-set trade values" is a roadmap item. When it's built, it feeds the members' price, not eBay tiers.
- **No payments or escrow.** Nothing here processes money between collectors.

## 5. Sold detection for live listings

Goal: when a live eBay listing PinHunt has seen (shown in the app, stored as an active row) later sells, record its sale as sold evidence and link the two rows by eBay item number.

### 5.1 Item number normalisation

| Source | Format |
|---|---|
| Browse | `v1\|<n>\|<variation>` |
| Soldgraph | `id` / `item_id`, assumed to be the plain `<n>` (093 made the same assumption; confirm in the pilot, §9 Q1) |

The join key is the plain `<n>`. It's the same normalisation as 093's generated `seller_items.ebay_item_id`, and 095 adds it to `market_listings`. Variation listings (`|variation ≠ 0`) are already excluded (§2.4), so one item number means one pin.

### 5.2 Two flows

**(a) Authorised sellers: per-seller sweep (reuses 093)**
- The daily incremental `sold-sync` already pages `seller=<u>&sort=recently_sold` until it reaches its checkpoint.
- **Change:**
  - For each sold row whose item number matches an **active** `market_listings` row, valuation also writes a sold row into `market_listings` under the market's Soldgraph sold source, with price, Best Offer flag and region provenance.
  - It also sets the active row's `ended_at` / `sold_listing_id` (095).
  - The seller tables stay price-free, as 093 intends. The price goes only into valuation's table.
- **Region:** for the row to count as regional evidence (054), the sweep must send `item_location=domestic` for the marketplace, or the rows have to pass the `itemCountry` check. Confirm in the pilot that the `seller` and `item_location` filters can be combined.
- **Rows that match no active `market_listings` row** (the seller sold something PinHunt never saw live) are still useful. Match them with the listing-first matcher (§7) and store them as ordinary sold evidence when strongly matched.
- **Cost:** 1 credit per page of 200 rows, per seller per country.
  - Typical: a daily run per seller per country is 1 page → 2 sellers × 2 countries × 30 days ≈ **120 credits/month**.
  - The one-off 90-day backfill is at most `ceil(sales / 200)` pages per country.
  - Charged to the `soldgraph_seller_images` ledger (the call happens anyway). **No extra valuation credits.**

**(b) Any other seller's listing: disappearance-triggered pin search**
- **Detecting disappearance (free).** Live rows come from Browse pin searches. A row is "gone" when:
  - Browse `getItem` reports it ended; or
  - it's missing from two consecutive refreshes of that pin.
  - Browse calls are free, within eBay's daily call quota.
- **Trigger (1 credit).** When a pin has ≥1 gone row, queue one Soldgraph sold search for that pin through the existing `runRefresh` / price-request batch path (`origin: "batch"`). Then match the returned rows by item number to the gone rows.
  - The search also refreshes the pin's general sold evidence, so the credit isn't wasted when the gone listing simply ended unsold.
  - The searches the refresh already runs pick up the matched sales without any extra search.
- **Delay.** Search 2–3 days after the listing disappears, so the sale is in Soldgraph. A row is checked at most twice: at day 3, then at day 14. After that it's marked `ended_unknown`.
- **Cost:** 1 credit per pin search (page cap 1, sorted by recently sold; up to `count=200` rows for the same credit). Budget it under valuation's `soldgraph` ledger with a daily cap, e.g. 20 pins/day ≈ **≤600 credits/month**. The global monthly hard stop applies. Pins are ranked by "shown in app" views first.

### 5.3 Cadence

| Job | Cadence | Credits |
|---|---|---|
| Browse refresh of pins with live rows | Daily for pins viewed in the last 7 days; otherwise weekly | 0 (eBay quota) |
| Disappearance check (`getItem`) | With the refresh | 0 |
| Authorised-seller sold sweep (093) | Daily | ~1 per seller per country per day |
| Pin sold search for gone rows | Daily batch, capped | 1 per pin |
| Revalue | After any new sold row for a pin | 0 |

Everything runs behind the existing switches (`SOLDGRAPH_ENABLED`, `SELLER_SOLD_SYNC_ENABLED`, budgets with a hard stop), plus a new `MARKET_SOLD_TRACKING_ENABLED` flag (default off).

### 5.4 Limits

- **No confirmed single-item lookup.** Confirmed filters are `seller`, `q`, `country`, `sort=recently_sold`, `count=200` and `next_page` paging (≤100 pages). `soldgraph.com` couldn't be reached from this cloud container (DNS failure), so the docs weren't checked for an item-ID filter (§9 Q1). If one exists:
  - flow (b) becomes 1 cheap lookup per gone item instead of 1 search per pin;
  - flow (a) doesn't change.
- **90-day window.** A sale not swept within ~90 days is lost.
- **Unsold, relisted or "sell similar" listings get a new item number.** A relist is a new live row. An unsold ended row never appears as sold, and after day 14 it's simply marked `ended_unknown`.
- **Best Offer sales** come back with `best_offer_accepted = true` and no accepted price (§3.3). Detection works, but the price doesn't count unless the §3.3 option is approved.

## 6. Proposed schema changes (numbers only, not written)

All three are additive and have a rollback. They're applied by hand: staging first, then production as a separate approval. RLS is unchanged in spirit: market tables stay service-role write, and reads go through the existing derived-values RPCs and routes.

| # | Name | What |
|---|---|---|
| **095** | `market_listing_tracking` | `market_listings`: `ebay_item_id` (generated, plain item number), `buying_options text[]`, `ended_at`, `end_state` (`active` / `sold` / `ended_unknown`), `sold_listing_id uuid` (FK to `market_listings`, the matched sold row), `checks_done smallint`. Index on `(ebay_item_id)` and `(end_state, ended_at)`. New source row(s) only if the pilot shows authorised-seller live rows need a separate `source_id` from general Browse results (preferred: same `ebay_browse:ebay_gb_active`, with provenance in `parsed`). |
| **096** | `valuation_offer_adjusted` | `market_valuations` (and `market_valuation_history`): `basis` (`sold` / `listings_offer_adjusted` / `single_listing` / `members` / `none`), `offer_discount numeric(4,3)` (null unless used). Plus `market_pricing_settings`: one row holding `offer_discount` (default 0.15), `min_listings` (2), `live_max_age_days` (7), `offer_discount_scope` (`best_offer_only`, the default, or `all`) and `use_best_offer_sold_estimate` (false). Admin read, service-role write. New `method_version` `v2.2`. |
| **097** | `member_listing_item_ids` | `external_sale_listings.ebay_item_id`: generated from `listing_url` when `platform = 'ebay'`, for dedupe and sold detection (§4). Existing RLS unchanged; the column is never exposed beyond the owner and the active-listing read that already exists. |

93 and 94 are taken on `claude/seller-sold-history`. No open PR uses 095+ as of today. Re-check before writing, since numbers collide easily (two 076s and two 015s exist).

### eBay API licence (L2): what it means here

- **Browse rows are licence-governed.** Live-listing prices and links from our own eBay Browse key (`ebay_browse:*`) fall under eBay's API License Agreement, not Soldgraph's confirmation.
- **Until L2 is reviewed, nothing in this design changes today's treatment of them:**
  - they keep their configured `retention_days` (049/055: Browse sources keep a finite retention; Soldgraph sources have none);
  - they're refreshed rather than kept long;
  - individual listings aren't shown beyond what v1 shows today.
- **Derived figures may outlive the rows.** A tier C value is our own derived figure; it records only source id, count and latest date (RIGHTS §4). The underlying Browse rows may expire while the derived value lives on.
- **Freshness.**
  - Live listing prices shown or used must be re-fetched within the freshness period eBay's terms require; L2 confirms the number.
  - The 7-day `live_max_age_days` above is chosen to stay within a conservative reading.
  - The refresh cadence (§5.3) keeps viewed pins at ≤24 h.
- **Showing individual live listings** to users (as v1's comparables list does) stays as it is today. Showing Soldgraph sold listings individually stays off (L1, `MARKET_COMPS_PUBLIC_ENABLED`).
- **Linking a live row to its sold row (095) keeps the Browse row past its retention.** Until L2 says otherwise, the link is kept only while the Browse row exists. The sold row (Soldgraph-sourced) stays regardless.
- Authorised-seller rows have the extra `ebay_api_storage_cleared` gate (090), which still applies.

## 7. Reusing the v2 matchers

There are two "v2" matchers, and pricing uses both:

| Direction | Matcher | Used for |
|---|---|---|
| **Pin → listings** (search for a pin, verify each title) | `matchListing(pin, title, {mode:"v2"})` in `services/market/matching.ts` | Every pin-based search: the Browse live refresh and the Soldgraph `q` sold search. |
| **Listing → pin** (a listing we already hold, which pin is it?) | `prematchItem` / `scoreCandidate` in `scripts/lib/seller-images.mjs` | Authorised-seller live and sold rows (flow 5.2a), and member eBay listings (097). |

Rules:

1. **Switch the pin page's live-listing value from v1 to v2.**
   - Run the Browse search through the v2 refresh (`ebay_browse:ebay_gb_active` adapter, which already exists: `adapters/ebay-browse.ts`), store rows in `market_listings`, and accept with `matchListing` v2.
   - v1 (`valuation.ts`, `pin_market_estimates`) stays as it is until the v2 tier C value is accepted in staging; then the pin page reads v2. No v1 deletion in this work.
2. **Listing-first rows need both matchers to agree.** A row is accepted for pin P only when `prematchItem` returns a **strong** match to P (`TEXT_STRONG` with lead, as for images) **and** `matchListing(P, title, v2)` accepts it. Ambiguous or `possible_new_pin` rows are stored as rejected (`ambiguous_listing`), never priced.
3. **Port `prematchItem` / `scoreCandidate` from `.mjs` into a shared TS module** under `services/market/` so the server-side job can use it. Keep the script importing the same code (no fork), as was done for `pinRank.ts`. Its tests and golden cases move with it.
4. **Record match quality.** `match_score` already feeds v2's confidence (`match_quality`). For listing-first rows, store the prematch score scaled to 0–100 so confidence treats both matchers the same.
5. **Measure the matchers before rollout.** In the pilot, re-run the golden sets on the priced pins and require ≥95% precision for any row that can affect a headline value.

## 8. Rollout

Each step is a separate approval. Migrations are applied by hand, never by an agent.

**Staging**
1. Apply 095–097 to staging and run their verify scripts.
2. Build behind flags: v2.2 method (tier C, settings), live rows via v2, matcher port, sold tracking. Unit tests mirror the SQL, as 079 does.
3. Run the **pilot**. Valuation `soldgraph` budget row ~200 credits for the month, hard stop; seller ledger as in SELLER-IMAGES.md.
   - Pick ~100 pins: mixed LE/OE, popular and obscure, some sets, and the authorised sellers' catalogue.
   - Run a Browse refresh, then the seller sold sweep, then the gone-row searches for 2 weeks.
   - **Report:**
     - tier coverage (how many pins get A, B, C, D, E, none);
     - the §3.2 calibration (sold vs live mean);
     - matcher precision on a hand-checked sample;
     - sold-detection hit rate (gone rows found sold / ended unknown);
     - Best Offer share;
     - credits spent against forecast;
     - Soldgraph row shape (item number format, `seller` + `item_location` together).
4. The maintainer reviews: confirms or changes the 15% from the calibration (§3.2; the scope is already decided, Best Offer listings only), the Best Offer sold option (§3.3) and minimum samples.
5. Run the UI on staging: labels (§3.4) and the two-price card. Before/after screenshots via `pnpm --filter @workspace/pinhunt run screenshots`.

**Production**
6. L2 (eBay API licence) is reviewed for live-price retention and display. Then apply 095–097 to production.
7. Turn on the flags for UK only:
   - `MARKET_VALUATION_V2_ENABLED`;
   - add UK to the publication allow-list (once #411 is cleared for UK);
   - `MARKET_SOLD_TRACKING_ENABLED`.
   Keep budgets with a hard stop. Run read-only for a week (values computed, not shown), then show.
8. US later, under the same checks. FR stays out (#411).

**Alongside the authorised-seller images work.** The same Browse ingestion (090/092) and sold sweep (093) feed both images and prices. The order is:
- 093 to staging (already drafted);
- 095 to staging;
- the seller sweep writes prices into `market_listings` only once 095 exists and that seller's `soldgraph_cleared` / `ebay_api_storage_cleared` are true.

Images and prices then come from the same calls, so there's no double spend.

## 9. Open questions

1. **Soldgraph item lookup.** Is there an item-ID filter on `/v1/ebay/sold`, or a single-item endpoint? Is the row `id` exactly the eBay item number? `soldgraph.com` was unreachable from the cloud container (DNS), so this couldn't be checked. Ask Soldgraph, or check from a machine with access.
2. **Best Offer price.** For `best_offer_accepted = true`, is `displayed_price` always the listed price, or ever the accepted price? Does Soldgraph have any accepted-price field? The fixture suggests listed price. Confirm with Soldgraph and by spot-checking 10 rows against eBay.
3. **Filter combinations.** Can `seller` be combined with `item_location=domestic`? Does a `recently_sold` sweep see a sale within 24–72 h?
4. **eBay API licence (L2).** What retention and freshness apply to Browse live prices we store and to derived figures? Can we keep the live↔sold link after the Browse row's retention ends?
5. ~~**−15% scope.**~~ **Decided 30 Nov 2026 (#820):** Best Offer-enabled listings only (§3.1). The mean is used, as asked.
6. **Best Offer sold rows.** Allow them as weak evidence at listed × 0.85 (§3.3, off by default)?
7. **Members' price as headline.** Is tier E (members' price headline when there's no eBay data) wanted, or should it always stay secondary?
8. **Budgets.** Monthly credit limits for the valuation `soldgraph` ledger (sold tracking + "Get a price") and for `soldgraph_seller_images`, and the daily pin-search cap.
9. **Matcher figures.** Record the v1 (52% / 90%) and listing-first v2 (100% / 94%) evaluation in the repo, so later regressions can be compared.
