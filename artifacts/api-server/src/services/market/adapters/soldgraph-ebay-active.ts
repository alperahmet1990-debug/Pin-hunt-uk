/**
 * Soldgraph eBay ACTIVE listings (asking prices): `GET /v1/ebay/listings`
 * (docs read 11 Dec 2026, 19h §1). One adapter per eBay website, chosen with
 * Soldgraph's `country=uk|us|fr`. Mirrors soldgraph-ebay-sold.ts and uses
 * the shared soldgraph-common plumbing (client budget, kill switch,
 * idempotency, ledger).
 *
 * Every search sends:
 *   count=200               one page of up to 200 rows = 1 credit
 *   buying_format=buy_it_now  fixed-price listings (includes Best Offer)
 *   item_location=domestic  sellers in the website's own country (FR's
 *                           default is "narrow", so it must be explicit)
 *
 * Rows dropped before matching (adapter reasons):
 *   format "auction" or bid_count > 0         → not_buy_it_now
 *   displayed_price null (variation range)   → variation
 *   condition "for parts / not working" (EN, FR) → for_parts
 *   another currency                          → currency_mismatch
 *
 * Kept per row: item id, title, item price (shipping NOT added), shipping
 * separately (null when Soldgraph had no exact figure), condition text,
 * Best Offer flag (as buyingOptions ["FIXED_PRICE","BEST_OFFER"]),
 * link, region provenance (site, filter, parsed item country), and in
 * memory only: the image link, the location text, `promoted`, and a salted
 * hash of seller_username (sellerKey) used to keep one listing per seller.
 * The username itself is never stored, logged or returned.
 *
 * Source ids: soldgraph:ebay_gb_active, soldgraph:ebay_us_active,
 * soldgraph:ebay_fr_active. They are seeded DISABLED (migration 121) and are
 * also gated by MARKET_SOURCES_ENABLED_ACTIVE (asking-config.ts) until
 * Soldgraph confirms storage and derived-value rights in writing.
 */
import { createHash, randomUUID } from "node:crypto";
import type { CataloguePin } from "@workspace/pin-repository";
import type { SoldgraphClient, SoldgraphParams } from "../../soldgraph/client";
import type { AdapterRejectionReason, MarketplaceAdapter, NormalisedListing } from "../adapter";
import { buildEnglishQueries, buildEnrichedEnglishQueries, buildFrenchQueries, enrichedFallbackQueries } from "../queries";
import { parseItemCountry } from "../region";
import { marketQueryStrategy, type MarketQueryStrategy } from "../search-config";
import { cleanExternalId, cleanText, currencyCode, parseBool, parseCount, parseMoney, pick, rowPrices, safeListingUrl, type RawRow } from "./normalise";
import { COUNTRY_MARKET, SOLDGRAPH_DEFAULT_MAX_QUERIES, createSoldgraphAdapter, type RowContext, type SoldgraphCountry } from "./soldgraph-common";
import { EBAY_HOSTS } from "./soldgraph-ebay-sold";

/** Documented route (alias /v1/listings). */
export const SOLDGRAPH_EBAY_ACTIVE_ROUTE = "ebay/listings";

/** Rows per page; one page at any count is one credit. */
export const SOLDGRAPH_EBAY_ACTIVE_COUNT = 200;

export type EbayActiveCountry = SoldgraphCountry;

export const EBAY_ACTIVE_SOURCE_IDS: Readonly<Record<EbayActiveCountry, string>> = {
  uk: "soldgraph:ebay_gb_active",
  fr: "soldgraph:ebay_fr_active",
  us: "soldgraph:ebay_us_active",
};

/** The fixed parameters every search sends (also part of the search key). */
export const EBAY_ACTIVE_PARAMS: Readonly<SoldgraphParams> = {
  buying_format: "buy_it_now",
  item_location: "domestic",
  count: SOLDGRAPH_EBAY_ACTIVE_COUNT,
};

/** eBay's image host (Soldgraph returns i.ebayimg.com links). */
const EBAY_IMAGE_HOSTS = ["ebayimg.com"] as const;

/** "For parts or not working" as eBay UK/US and eBay FR show it. */
const FOR_PARTS_RE = /for parts|not working|pi[eè]ces d[ée]tach[ée]es|ne fonctionne pas|pour pi[eè]ces/i;

/**
 * Salt for seller hashes. MARKET_SELLER_HASH_SALT when set (so keys agree
 * across processes of one run), otherwise a random value for this process.
 * Either way the hash is only compared in memory, never stored.
 */
const PROCESS_SALT = randomUUID();
export function sellerHashSalt(env: NodeJS.ProcessEnv = process.env): string {
  const s = env.MARKET_SELLER_HASH_SALT;
  return s && s.length >= 16 ? s : PROCESS_SALT;
}

/** sha256(salt | lower(username)), 16 hex chars; null without a username. */
export function saltedSellerKey(username: unknown, salt: string): string | null {
  if (typeof username !== "string" || !username.trim()) return null;
  return createHash("sha256").update(`${salt}|${username.trim().toLowerCase()}`).digest("hex").slice(0, 16);
}

export interface EbayActiveRowContext extends RowContext {
  /** Salt for the seller hash (sellerHashSalt by default). */
  sellerSalt: string;
}

/** Map one Soldgraph eBay active row. Exported for fixture tests. */
export function mapEbayActiveRow(row: RawRow, ctx: EbayActiveRowContext): NormalisedListing | AdapterRejectionReason {
  const externalId = cleanExternalId(pick(row, "id", "item_id", "listing_id"));
  if (!externalId) return "missing_external_id";
  const title = cleanText(pick(row, "title", "name"), 500);
  if (!title) return "missing_title";

  const format = String(pick(row, "format", "buying_format") ?? "").toLowerCase();
  const bids = parseCount(pick(row, "bid_count", "bids")) ?? 0;
  if (format.includes("auction") || bids > 0) return "not_buy_it_now";

  // A variation listing has no single price, only a range.
  if (pick(row, "displayed_price") === undefined && pick(row, "displayed_price_range") !== undefined) return "variation";

  const condition = cleanText(pick(row, "condition", "condition_text"), 100);
  if (condition && FOR_PARTS_RE.test(condition)) return "for_parts";

  // Item price only; shipping is kept separately and never added.
  const prices = rowPrices(row, ctx, ["displayed_price", "price"], ["displayed_shipping", "shipping"]);
  if (prices === "currency_mismatch") return prices;
  const displayedCurrency = parseMoney(pick(row, "displayed_price", "price"), ctx.lang).currency ?? currencyCode(pick(row, "currency"));

  const bestOffer = parseBool(pick(row, "best_offer", "best_offer_enabled"));
  const image = pick(row, "image", "image_url");
  const locationText = cleanText(pick(row, "location_text", "location"), 120);

  return {
    sourceId: ctx.sourceId,
    externalId,
    title,
    price: prices.price,
    listedPrice: null,
    shipping: prices.shipping,
    currency: ctx.currency,
    soldDate: null,
    priceKind: "active",
    bestOfferAccepted: null,
    bestOfferAcceptedCount: null,
    medianExcludingBestOffer: null,
    url: safeListingUrl(pick(row, "link", "url", "item_url"), EBAY_HOSTS),
    condition,
    site: ctx.country ?? null,
    locationFilter: ctx.locationFilter ?? null,
    itemCountry: parseItemCountry(locationText),
    displayedCurrency,
    priceIsConverted: null,
    // Soldgraph's buy_it_now rows are fixed price; best_offer adds BEST_OFFER.
    // Unreported best_offer leaves the flag out (counted as not offer-enabled
    // under the best_offer_only policy; the `all` policy discounts every row).
    buyingOptions: bestOffer === true ? ["FIXED_PRICE", "BEST_OFFER"] : ["FIXED_PRICE"],
    sellerKey: saltedSellerKey(pick(row, "seller_username"), ctx.sellerSalt),
    imageUrl: typeof image === "string" ? safeListingUrl(image, EBAY_IMAGE_HOSTS) : null,
    locationText,
    promoted: parseBool(pick(row, "promoted")),
  };
}

export interface EbayActiveAdapterOptions {
  country: EbayActiveCountry;
  /** Paid searches per pin (default 2; the refresh passes its own). */
  maxQueries?: number;
  /** Pages per search; each completed page is one credit (default 1). */
  maxPages?: number;
  /** Extra fixed params (tests). EBAY_ACTIVE_PARAMS always win. */
  params?: SoldgraphParams;
  /** Query builder for English sites; undefined = MARKET_QUERY_STRATEGY. French never changes. */
  queryStrategy?: MarketQueryStrategy;
  /** Seller-hash salt; undefined = sellerHashSalt(process.env). */
  sellerSalt?: string;
  clock?: () => number;
}

export function createSoldgraphEbayActiveAdapter(client: SoldgraphClient, opts: EbayActiveAdapterOptions): MarketplaceAdapter {
  const max = opts.maxQueries ?? SOLDGRAPH_DEFAULT_MAX_QUERIES;
  const lang = COUNTRY_MARKET[opts.country].lang;
  const enriched = lang === "en" && (opts.queryStrategy ?? marketQueryStrategy(process.env)) === "enriched";
  const sellerSalt = opts.sellerSalt ?? sellerHashSalt();
  return createSoldgraphAdapter(client, {
    sourceId: EBAY_ACTIVE_SOURCE_IDS[opts.country],
    route: SOLDGRAPH_EBAY_ACTIVE_ROUTE,
    country: opts.country,
    evidenceType: "active",
    params: { ...opts.params, ...EBAY_ACTIVE_PARAMS },
    maxPages: opts.maxPages,
    clock: opts.clock,
    buildQueries: (pin: CataloguePin) =>
      lang === "fr" ? buildFrenchQueries(pin, max) : enriched ? buildEnrichedEnglishQueries(pin, max) : buildEnglishQueries(pin, max),
    ...(enriched ? { fallbackQueries: enrichedFallbackQueries } : {}),
    mapRow: (row, ctx) => mapEbayActiveRow(row, { ...ctx, sellerSalt }),
  });
}
