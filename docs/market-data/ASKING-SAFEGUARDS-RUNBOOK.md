# Asking-price safeguards: rollout runbook

Pending licence clarification (11 Dec 2026). Background and the meaning of each switch: `RIGHTS.md` §3a and §8.

These steps are for the maintainer. Nothing here deletes data, and every step can be undone by changing an env value back.

## 1. Deploy

Merge and deploy the API server as usual. **No env change is needed for the first step:** `MARKET_ASKING_RANGE_ENABLED` is off when unset, so after the deploy:

- The pin page's "Asking on eBay UK/US" row disappears.
- The older "Typical UK price" eBay estimate, the "UK asking ~£x" chip and "Check price" stay hidden. Production has no v1 estimate rows today, so nothing visible changes there.
- Sold values, community prices and "Your price" are unaffected.

### Verify

1. Pick a pin that has a current UK asking range in production, for example **PHUK-10115030**. On 11 Dec it had 23 current UK listings, enough for a range until the rows expire around 3 Jan 2027.
2. Before the deploy, signed in, that pin's page shows "Asking on eBay UK: £a–£b · N listings".
3. After the deploy, the same page shows no asking row and no error. The price card shows any other prices it has, or "No prices for this pin yet."
4. API check, with a signed-in token: `GET /api/pins/PHUK-10115030/asking-prices` returns `200 {"pinId":"PHUK-10115030","asking":[]}`.

## 2. Optional: stop eBay Browse feeding values and new fetches

Set on Render (API server), then restart:

```
MARKET_SOURCES_DISABLED_VALUATION=ebay_browse:*
MARKET_SOURCES_DISABLED_INGEST=ebay_browse:*
```

Set the same two values in the shell when running `scripts/market-refresh.mjs` or `market-rematch.mjs` on your machine. The scripts read the shell, not Render.

Effect:

- **Values:** stored values that used eBay Browse rows are not published (v2 values are not published in production today anyway). When a value is next recomputed, Browse rows are left out. The value it replaces is already in `market_valuation_history`; the code checks that, and copies it there first if it's missing.
- **Fetches:** refreshes refuse to fetch `ebay_browse:*` for pricing.

To check what is stored, run the read-only provenance report (`scripts/MARKET-REFRESH.md`, "Provenance report"). Its output stays in your private folder.

## 3. Roll back

| To undo | Do this |
|---|---|
| Asking range hidden | Set `MARKET_ASKING_RANGE_ENABLED=true` on Render and restart. Ranges return from the stored rows that are still current. |
| Values not using Browse | Remove `MARKET_SOURCES_DISABLED_VALUATION` (or take `ebay_browse:*` out of it). Stored values are published again by the existing rules. The next recompute uses Browse rows again. |
| Fetches refused | Remove `MARKET_SOURCES_DISABLED_INGEST`. |
| Hide only one source's asking range | Keep the flag on and set `MARKET_SOURCES_DISABLED_DISPLAY=ebay_browse:ebay_us_active` (for example). |

## 4. What not to do while clarification is pending

- **Don't purge.** Don't run `market-refresh.mjs purge` on `ebay_browse:*`, `purge_market_listings(...)`, or any delete on `market_valuations` or `market_valuation_history`. Keeping the provenance lets the decision be made, and acted on, once the written answers arrive.
- **Don't change `market_sources` rows or `retention_days`** as part of this rollout. The env switches are enough, and they are easier to undo.
- **Don't turn on** `MARKET_ASKING_RANGE_ENABLED` or `MARKET_VALUE_REFRESH_ENABLED` until the clarification allows it.

## 5. Check that shopping and referral links still work

These don't go through the switches above. Check them once after the deploy:

1. A collector's own listing link (pasted in "Sell" or "My listings") still validates, and opens eBay from the pin's listing.
2. Seller photo lookups for authorised sellers (`scripts/seller-images.mjs`, dry run) still plan normally.
3. `GET /api/ebay/account-deletion?challenge_code=test` still answers the challenge. This is eBay's account-deletion endpoint, and it is unchanged.
