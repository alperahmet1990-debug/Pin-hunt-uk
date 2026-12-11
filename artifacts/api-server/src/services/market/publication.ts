/**
 * What the valuation API may publish (SG-12, #446). Server-side switches,
 * all off by default. See docs/market-data/RIGHTS.md §3.
 *
 * - MARKET_VALUATION_PUBLISHED_MARKETS: comma list of markets (UK, FR, US)
 *   whose valuations the read returns. Empty (the default) = none. A market
 *   is listed only once its evidence is verified region-true (#411, #450).
 *   Valuations are still computed and stored for every market.
 * - MARKET_VALUATION_MIN_BAND: the lowest confidence band published
 *   (low, medium or high). Unset = no minimum. A value below it is left out
 *   as if its market weren't published; it is still computed and stored.
 *   An unrecognised value publishes only 'high', never everything.
 * - MARKET_COMPS_PUBLIC_ENABLED: the comparable-sales endpoint. Off = 404
 *   for everyone. Separate from the valuation flags: turning valuations on
 *   never turns this on. It stays off until marketplace terms are resolved
 *   for the source shown (RIGHTS.md §2).
 *
 * Values are published only when built by a method version that uses
 * region-verified evidence only (REGION_VERIFIED_METHOD_VERSIONS).
 *
 * Pending licence clarification (RIGHTS.md §3a): a stored value whose
 * recorded sources include a source disabled for 'valuation'
 * (MARKET_SOURCES_DISABLED_VALUATION) is not published. It stays stored.
 */
import type { MarketCode, MarketConfidenceBand } from "@workspace/pin-repository";
import { isSourceEnabled } from "./source-controls";
import { MARKET_PRIORITY, REGION_VERIFIED_METHOD_VERSIONS } from "./valuation-v2";

export const PUBLISHED_MARKETS_ENV = "MARKET_VALUATION_PUBLISHED_MARKETS";
export const COMPS_PUBLIC_FLAG_ENV = "MARKET_COMPS_PUBLIC_ENABLED";
export const MIN_BAND_ENV = "MARKET_VALUATION_MIN_BAND";

const BAND_RANK: Record<MarketConfidenceBand, number> = { insufficient: 0, low: 1, medium: 2, high: 3 };

/** The lowest band published: null when unset (no minimum), 'high' when the value isn't a band. */
export function minPublishedBand(env: NodeJS.ProcessEnv = process.env): MarketConfidenceBand | null {
  const raw = String(env[MIN_BAND_ENV] ?? "").trim().toLowerCase();
  if (!raw) return null;
  return raw === "low" || raw === "medium" || raw === "high" ? raw : "high";
}

/** Whether a value with this band clears MARKET_VALUATION_MIN_BAND. */
export function meetsMinBand(band: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const min = minPublishedBand(env);
  if (!min) return true;
  const rank = BAND_RANK[band as MarketConfidenceBand];
  return rank !== undefined && rank >= BAND_RANK[min];
}

/** Markets in the publication allow-list, in UK > FR > US order. Unknown entries are ignored. */
export function publishedMarkets(env: NodeJS.ProcessEnv = process.env): MarketCode[] {
  const listed = new Set(
    String(env[PUBLISHED_MARKETS_ENV] ?? "")
      .split(",")
      .map(s => s.trim().toUpperCase())
      .filter(Boolean),
  );
  return MARKET_PRIORITY.filter(m => listed.has(m));
}

export function isMarketPublished(market: string, env: NodeJS.ProcessEnv = process.env): market is MarketCode {
  return (publishedMarkets(env) as string[]).includes(market);
}

export function compsPublicEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[COMPS_PUBLIC_FLAG_ENV] === "true";
}

/**
 * True unless the value's recorded sources (sources or per-source summaries)
 * include one disabled for 'valuation'. A value records every source it used.
 */
export function builtFromValuationEnabledSources(
  v: { sources?: ReadonlyArray<{ sourceId: string }>; sourceSummaries?: ReadonlyArray<{ sourceId: string }> },
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const ids = [...(v.sources ?? []), ...(v.sourceSummaries ?? [])].map(s => s.sourceId);
  return ids.every(id => isSourceEnabled(id, "valuation", env));
}

/** True when a stored value was built from region-verified evidence only (054, #450). */
export function isRegionVerifiedMethod(methodVersion: string): boolean {
  return REGION_VERIFIED_METHOD_VERSIONS.has(methodVersion);
}

/** Each marketplace's own website per market. Only these hosts (or www.) are linked. */
export const MARKETPLACE_SITES: Readonly<Record<string, Partial<Record<MarketCode, string>>>> = {
  ebay: { UK: "ebay.co.uk", FR: "ebay.fr", US: "ebay.com" },
};

/**
 * Sites for links to current (asking) listings: eBay as above, plus Vinted
 * UK/FR. Comparable sales keep MARKETPLACE_SITES (Vinted has no sold source).
 * Used only behind the raw-listing flag (MARKET_COMPS_PUBLIC_ENABLED).
 */
export const ASKING_LISTING_SITES: Readonly<Record<string, Partial<Record<MarketCode, string>>>> = {
  ...MARKETPLACE_SITES,
  vinted: { UK: "vinted.co.uk", FR: "vinted.fr" },
};

const SAFE_PATH_RE = /^\/[A-Za-z0-9\-._~/%]{0,300}$/;

/**
 * A listing link reduced to https on the marketplace's own website for that
 * market, path only: no query string, fragment, credentials or port. Null
 * when the link is missing or anything about it is unexpected.
 */
export function sanitiseListingLink(
  raw: unknown, marketplace: string, market: MarketCode,
  sites: Readonly<Record<string, Partial<Record<MarketCode, string>>>> = MARKETPLACE_SITES,
): string | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2000) return null;
  const site = sites[marketplace]?.[market];
  if (!site) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = url.hostname.toLowerCase();
  if (host !== site && host !== `www.${site}`) return null;
  if (!SAFE_PATH_RE.test(url.pathname) || url.pathname === "/") return null;
  return `https://${host}${url.pathname}`;
}
