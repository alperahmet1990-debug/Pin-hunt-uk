/**
 * Read-only check of which price features a deployed API server has on
 * (#706 / PRICE-03 #707). It only makes GET/POST requests that every app
 * user can make. Without a token they stop at the flag or sign-in check, so
 * nothing is searched, paid for or written. With a token it reads the
 * sold-price request status (a GET) and nothing else.
 *
 * The routes answer 404 while their switch is off, and 401 when the switch
 * is on but the caller isn't signed in. That difference is what we read.
 */

const PIN_ID_RE = /^PHUK-\d{8}$/;

async function call(fetchImpl, url, init = {}) {
  try {
    const r = await fetchImpl(url, init);
    let body = null;
    try { body = await r.json(); } catch { body = null; }
    return { status: r.status, body };
  } catch (err) {
    return { status: 0, body: null, error: err instanceof Error ? err.message : "request failed" };
  }
}

/**
 * Probe the API. `api` is the base URL ending in /api; `token` is an
 * optional signed-in user's access token (never printed).
 */
export async function probePriceSetup({ api, pinId = "PHUK-00000001", token = null, fetchImpl = fetch }) {
  if (!PIN_ID_RE.test(pinId)) throw new Error("--pin must look like PHUK-00000001");
  const base = `${api.replace(/\/+$/, "")}/pins/${pinId}`;
  const auth = token ? { Authorization: `Bearer ${token}` } : {};
  const marketValue = await call(fetchImpl, `${base}/market-value`);
  const refresh = await call(fetchImpl, `${base}/market-value/refresh`, { method: "POST" }); // no token: stops at the flag or sign-in
  const priceRequestAnon = await call(fetchImpl, `${base}/price-request`);
  const priceRequest = token ? await call(fetchImpl, `${base}/price-request`, { headers: auth }) : null;
  const valuations = token ? await call(fetchImpl, `${base}/market-valuations`, { headers: auth }) : null;
  return { marketValue, refresh, priceRequestAnon, priceRequest, valuations };
}

/** Turn probe results into plain lines: [state, text], state = ok | off | warn | unknown. */
export function interpretPriceSetup(p) {
  const out = [];
  const add = (state, text) => out.push([state, text]);

  if (p.marketValue.status === 0) {
    add("warn", `Couldn't reach the API (${p.marketValue.error}). Check the URL ends in /api and the server is awake.`);
    return out;
  }
  if (p.marketValue.status === 404) {
    add("warn", "That pin wasn't found. Run again with --pin and a real PinHunt ID (PHUK-…).");
  } else if (p.marketValue.status !== 200) {
    add("warn", `GET market-value answered ${p.marketValue.status}.`);
  } else {
    const b = p.marketValue.body ?? {};
    add(b.ebayConfigured ? "ok" : "off", b.ebayConfigured
      ? "eBay keys are set (EBAY_CLIENT_ID / EBAY_CLIENT_SECRET)."
      : "eBay keys are missing: set EBAY_CLIENT_ID and EBAY_CLIENT_SECRET on the API host.");
    if (b.refreshEnabled === undefined) {
      add("warn", "The server is older than the \"Check price\" change (no refreshEnabled field). Redeploy the API.");
    }
  }

  // Live eBay listings refresh.
  if (p.refresh.status === 404) add("off", "Live eBay listings refresh is OFF: set MARKET_VALUE_REFRESH_ENABLED=true.");
  else if (p.refresh.status === 401) add("ok", "Live eBay listings refresh is ON (MARKET_VALUE_REFRESH_ENABLED).");
  else add("unknown", `Live refresh route answered ${p.refresh.status}.`);

  // Sold prices ("Get a price").
  if (p.priceRequestAnon.status === 404) {
    add("off", "Sold prices are OFF: set both MARKET_VALUATION_V2_ENABLED=true and MARKET_PRICE_REQUEST_ENABLED=true.");
  } else if (p.priceRequestAnon.status === 401) {
    add("ok", "Sold-price switches are ON (MARKET_VALUATION_V2_ENABLED and MARKET_PRICE_REQUEST_ENABLED).");
    if (!p.priceRequest) {
      add("unknown", "Run again with PINHUNT_TOKEN set to check the published markets and Soldgraph settings.");
    } else if (p.priceRequest.status === 401) {
      add("warn", "PINHUNT_TOKEN was refused (expired?). Sign in again and copy a fresh token.");
    } else if (p.priceRequest.status === 200) {
      const b = p.priceRequest.body ?? {};
      const markets = Array.isArray(b.markets) ? b.markets : [];
      if (markets.length === 0) {
        add("off", "No market is published: set MARKET_VALUATION_PUBLISHED_MARKETS=UK (or UK,US).");
      } else {
        add("ok", `Published markets: ${markets.join(", ")}.`);
      }
      if (b.requestsOpen) {
        add("ok", "\"Get a price\" is OPEN: the app will offer it.");
      } else if (markets.length > 0) {
        add("off", "Soldgraph is off: set SOLDGRAPH_ENABLED=true and SOLDGRAPH_API_KEY on the API host.");
      }
    } else {
      add("unknown", `GET price-request answered ${p.priceRequest.status}. Migration 079 may be missing.`);
    }
  } else {
    add("unknown", `Sold-price route answered ${p.priceRequestAnon.status}.`);
  }

  return out;
}

/** Things only the database can tell; printed for the Supabase SQL editor. */
export const DATABASE_CHECK_SQL = `-- Paste into the Supabase SQL editor (read-only).
select to_regclass('public.market_price_requests') is not null as migration_079_applied,
       exists (select 1 from provider_budgets
               where provider = 'soldgraph' and month = to_char(now(), 'YYYY-MM') and hard_stop) as budget_hard_stop_this_month,
       (select string_agg(id, ', ') from market_sources
        where enabled and id in ('soldgraph:ebay_gb_sold', 'soldgraph:ebay_us_sold')) as sold_sources_enabled;`;
