/**
 * Marketplace adapter interface (SG-03, #406).
 *
 * An adapter turns one marketplace source (provider × marketplace × market ×
 * sold/active) into a stream of `NormalisedListing` rows that map one-to-one
 * onto the `market_listings` columns of migration 049 (#404):
 *
 *   NormalisedListing      market_listings
 *   ─────────────────      ───────────────
 *   sourceId            →  source_id        (a market_sources.id)
 *   externalId          →  external_id
 *   title               →  title
 *   price               →  price            (null = unknown or not a sale price)
 *   shipping            →  shipping         (null = unknown, never "free")
 *   currency            →  currency
 *   soldDate            →  sold_date        (required when priceKind is not "active")
 *   priceKind           →  price_kind
 *   bestOfferAccepted   →  best_offer_accepted
 *   url                 →  listing_url
 *   site, locationFilter, itemCountry, displayedCurrency, priceIsConverted
 *                       →  site, location_filter, item_country,
 *                          displayed_currency, price_is_converted (054)
 *   buyingOptions       →  buying_options   (095)
 *
 * `listedPrice`, `bestOfferAcceptedCount`, `medianExcludingBestOffer` and
 * `condition` have no column in 049; they are kept in memory for the
 * valuation step.
 *
 * Normalised rows deliberately carry **no image URLs and no seller details**
 * (#403 build notes): adapters copy an explicit allow-list of fields, so
 * anything else in a provider response is dropped.
 *
 * Adding a marketplace (for example Mercari) needs one adapter file that
 * implements `MarketplaceAdapter`, its entry in `adapters/index.ts`, and one
 * `market_sources` row. Nothing else changes.
 */
import type { CataloguePin, MarketCode } from "@workspace/pin-repository";
import type { MatchLang } from "./matching";
import type { ItemLocation } from "./region";

/** market_sources.market (same as market_valuations.market). */
export type Market = MarketCode;

/** market_sources.evidence_type. */
export type EvidenceType = "sold" | "active";

/**
 * market_listings.price_kind.
 * - `sold`: a completed sale at `price` (Soldgraph says it was not a Best Offer).
 * - `sold_possible_offer`: a completed sale that was, or may have been, a
 *   Best Offer. When `bestOfferAccepted` is true, `price` is null because the
 *   accepted price is unknown.
 * - `active`: a current asking price.
 */
export type PriceKind = "sold" | "sold_possible_offer" | "active";

export interface NormalisedListing {
  /** market_sources.id, e.g. "soldgraph:ebay_gb_sold". */
  sourceId: string;
  /** The marketplace's own item id (1–200 chars). */
  externalId: string;
  /** Listing title (at most 500 chars). */
  title: string;
  /**
   * The price this row is evidence for, in `currency`, or null when unknown.
   * Never the listed price of an accepted Best Offer.
   */
  price: number | null;
  /**
   * Only for sold rows with `bestOfferAccepted === true`: the listed price,
   * which is NOT the sale price. Never use it as sold-price evidence.
   */
  listedPrice: number | null;
  /** Shipping in `currency`; null when unknown (never assumed free). */
  shipping: number | null;
  /** ISO 4217, always the source's currency (other currencies are rejected). */
  currency: string;
  /** ISO timestamp of the sale; null for active rows. */
  soldDate: string | null;
  priceKind: PriceKind;
  /** Sold rows: Soldgraph's best_offer_accepted. Null when not reported or active. */
  bestOfferAccepted: boolean | null;
  /** Sold rows: Soldgraph's best_offer_accepted_count, when reported. */
  bestOfferAcceptedCount: number | null;
  /** Sold rows: Soldgraph's median_excluding_best_offer (in `currency`), when reported. */
  medianExcludingBestOffer: number | null;
  /** https link on the marketplace's own domain, query string removed; null otherwise. */
  url: string | null;
  condition: string | null;
  /**
   * Region provenance (SG-13, #450; columns from migration 054). Set by the
   * eBay sold adapter; other adapters leave them out (stored as null).
   *   site              Soldgraph `country` searched: "uk" | "fr" | "us"
   *   locationFilter    `item_location` sent; null = none sent
   *   itemCountry       ISO-2 country parsed from the location text; null = unsure
   *   displayedCurrency currency the row itself stated for its price
   *   priceIsConverted  only when the provider says so; null = unknown
   */
  site?: string | null;
  locationFilter?: ItemLocation | null;
  itemCountry?: string | null;
  displayedCurrency?: string | null;
  priceIsConverted?: boolean | null;
  /**
   * Active eBay Browse rows: eBay `buyingOptions` (e.g. ["FIXED_PRICE",
   * "BEST_OFFER"]), column buying_options (095). Null or missing = not
   * reported. Valuation v2.2 counts a listing with BEST_OFFER 15% below its
   * asking price (pricing design §3.1, #820).
   */
  buyingOptions?: string[] | null;
  /**
   * Opaque per-seller key (a hash of the seller's username), set only by the
   * eBay Browse adapter with `oneListingPerSeller`. In memory only: never
   * stored, logged or returned. Used after matching to keep one accepted
   * listing per seller (pricing design §2.2).
   */
  sellerKey?: string | null;
  /**
   * Soldgraph active rows (eBay active, Vinted): extra in-memory detail for
   * de-duplication, the private experiment and later display decisions. No
   * market_listings column holds them (toListingRow copies an explicit field
   * list), so none of these is stored by the refresh.
   *   imageUrl            the listing's own image link (eBay i.ebayimg.com,
   *                       Vinted signed URL that expires)
   *   locationText        the row's location text as shown (eBay only)
   *   buyerProtectionFee  Vinted buyer-protection fee, in `currency`
   *   totalWithFee        Vinted item price + fee (no shipping), in `currency`
   *   originalPrice       Vinted price before a cut, in `currency`
   *   priceCut            originalPrice > price
   *   promoted            the provider marked the row as promoted
   */
  imageUrl?: string | null;
  locationText?: string | null;
  buyerProtectionFee?: number | null;
  totalWithFee?: number | null;
  originalPrice?: number | null;
  priceCut?: boolean | null;
  promoted?: boolean | null;
}

/**
 * Why an adapter dropped a provider row before matching. These are
 * adapter-level (data quality) reasons, separate from the title-matching
 * `REJECTION_REASONS` in matching.ts. Never rename one; add new values.
 */
export const ADAPTER_REJECTION_REASONS = [
  "missing_external_id",  // no usable item id
  "missing_title",        // no usable title
  "missing_sold_date",    // sold row without a parseable sold date (049 requires one)
  "currency_mismatch",    // price in a currency other than the source's
  "not_active",           // active-only source returned a sold/ended listing
  "not_buy_it_now",       // Buy-It-Now-only source returned an auction
  "duplicate",            // same external id twice in one search
  "same_seller",          // another accepted listing of the same seller for one pin and source (the cheapest is kept)
  "invalid_row",          // not an object
  "variation",            // multi-variation listing with a price range, not one price
  "for_parts",            // condition says for parts / not working
] as const;
export type AdapterRejectionReason = (typeof ADAPTER_REJECTION_REASONS)[number];

export type AdapterRejectionCounts = Partial<Record<AdapterRejectionReason, number>>;

export interface AdapterSearchResult {
  sourceId: string;
  query: string;
  listings: NormalisedListing[];
  /** Rows the adapter dropped, by reason. */
  rejected: AdapterRejectionCounts;
  /** Rows the provider returned, before any were dropped. */
  received: number;
  /** The provider had more pages than the page cap allowed. */
  truncated: boolean;
}

export interface AdapterSearchOptions {
  /** pins.id, passed through to provider usage records. */
  pinId?: string;
}

export interface MarketplaceAdapter {
  /** market_sources.id. Unique across the registry. */
  readonly sourceId: string;
  /** market_sources.provider, e.g. "soldgraph", "ebay_browse". */
  readonly provider: string;
  readonly market: Market;
  /** ISO 4217 currency of the source; rows in another currency are rejected. */
  readonly currency: string;
  readonly evidenceType: EvidenceType;
  /** Title language hint for matchListing v2. */
  readonly lang: MatchLang;
  /** Credits one search() costs (0 for free APIs). Used for planning only. */
  readonly creditsPerSearch: number;
  /**
   * Environment variable that must equal "true" for this adapter to run
   * (provider kill switch). Undefined = no kill switch.
   */
  readonly killSwitchEnv?: string;
  /** Search strings for a pin, most specific first, already capped. */
  buildQueries(pin: CataloguePin): string[];
  /**
   * Optional (#1118, enriched query strategy): searches to run only when
   * every buildQueries search of this adapter for the pin returned no rows.
   * Planned (and budgeted) as a worst case; undefined = no fallback (today).
   */
  fallbackQueries?(pin: CataloguePin): string[];
  /**
   * Identifies the billable call `search(query)` would make. Two queries with
   * the same key are the same paid search and are only run once per pin.
   */
  searchKey(query: string): string;
  search(query: string, opts?: AdapterSearchOptions): Promise<AdapterSearchResult>;
}

/** Normalise a query for de-duplication: case and whitespace insensitive. */
export function normaliseQueryKey(query: string): string {
  return query.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * Keep each seller's cheapest item (first one on a tie), in the original
 * order. Items with no seller are all kept. Pure.
 */
export function keepOneListingPerSeller<T>(
  rows: readonly T[],
  sellerOf: (row: T) => string | null | undefined,
  priceOf: (row: T) => number | null | undefined,
): { kept: T[]; dropped: number } {
  const best = new Map<string, number>();
  const price = (row: T) => priceOf(row) ?? Number.POSITIVE_INFINITY;
  rows.forEach((row, i) => {
    const key = sellerOf(row);
    if (!key) return;
    const cur = best.get(key);
    if (cur === undefined || price(row) < price(rows[cur])) best.set(key, i);
  });
  const kept = rows.filter((row, i) => {
    const key = sellerOf(row);
    return !key || best.get(key) === i;
  });
  return { kept, dropped: rows.length - kept.length };
}

/** Increment a rejection counter. */
export function countRejection(counts: AdapterRejectionCounts, reason: AdapterRejectionReason): void {
  counts[reason] = (counts[reason] ?? 0) + 1;
}
