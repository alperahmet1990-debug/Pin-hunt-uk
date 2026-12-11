/**
 * Soldgraph Vinted active listings (UK and FR): `GET /v1/vinted/listings`
 * (docs read 11 Dec 2026, 19h §1). Asking-price evidence only: Vinted has
 * no verified sales, so any row that reports itself sold is dropped as
 * "not_active".
 *
 * Route: `vinted/listings` (the earlier provisional `vinted/search` does not
 * exist; every call would have failed). Page size is fixed by Vinted at 96
 * rows (`page` 1–10); no `count` is sent. One completed page = 1 credit.
 *
 * Prices (consistent with eBay: the item price, never postage):
 *   price               = `displayed_price`, the seller's asking price BEFORE
 *                         the buyer-protection fee and shipping
 *   buyerProtectionFee  = `buyer_protection_fee`   (in memory, recorded separately)
 *   totalWithFee        = `total_price` (item + fee, no shipping; in memory)
 *   originalPrice       = `original_price`; priceCut = original > price
 *   shipping            = a shipping field when one is present (Vinted search
 *                         rows usually have none: null, never "free")
 *
 * Sellers: Vinted search rows carry no seller name, so sellerKey is always
 * null. The one-listing-per-seller rule can't run on Vinted; independence is
 * decided later from the item id plus near-duplicate title/price/image
 * heuristics (asking-estimate.ts). The image link is kept in memory only
 * (Vinted's signed links expire).
 *
 * Queries: Vinted search is not known to support minus-words ("-lot"), so by
 * default they are stripped from every query (they would otherwise become
 * literal words). Configurable with `stripMinusWords` or
 * SOLDGRAPH_VINTED_STRIP_MINUS_WORDS=false once a probe shows they work.
 */
import type { CataloguePin } from "@workspace/pin-repository";
import type { SoldgraphClient, SoldgraphParams } from "../../soldgraph/client";
import type { AdapterRejectionReason, MarketplaceAdapter, NormalisedListing } from "../adapter";
import { buildEnglishQueries, buildEnrichedEnglishQueries, buildFrenchQueries, dedupeQueries } from "../queries";
import type { MarketQueryStrategy } from "../search-config";
import { cleanExternalId, cleanText, parseBool, parseMoney, pick, rowPrices, safeListingUrl, type RawRow } from "./normalise";
import { SOLDGRAPH_DEFAULT_MAX_QUERIES, createSoldgraphAdapter, type RowContext } from "./soldgraph-common";

/** Documented route. */
export const SOLDGRAPH_VINTED_ROUTE = "vinted/listings";

/** Vinted's fixed page size (not a parameter). */
export const VINTED_PAGE_ROWS = 96;

export const VINTED_HOSTS = ["vinted.co.uk", "vinted.fr", "vinted.com"] as const;

export type VintedCountry = "uk" | "fr";

export const VINTED_SOURCE_IDS: Readonly<Record<VintedCountry, string>> = {
  uk: "soldgraph:vinted_gb_active",
  fr: "soldgraph:vinted_fr_active",
};

const SOLD_STATUSES = new Set(["sold", "closed", "ended", "reserved", "hidden"]);

export const VINTED_STRIP_MINUS_WORDS_ENV = "SOLDGRAPH_VINTED_STRIP_MINUS_WORDS";

/** Default true (unverified support); only the literal "false" keeps minus-words. */
export function vintedStripMinusWords(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[VINTED_STRIP_MINUS_WORDS_ENV] !== "false";
}

/** Remove "-word" operators from a query ("Stitch pin -lot -jumbo" → "Stitch pin"). */
export function stripMinusWords(query: string): string {
  return query
    .split(/\s+/)
    .filter(w => w && !/^-\S/.test(w))
    .join(" ")
    .trim();
}

/** Map one Soldgraph Vinted row. Exported for fixture tests. */
export function mapVintedRow(row: RawRow, ctx: RowContext): NormalisedListing | AdapterRejectionReason {
  const externalId = cleanExternalId(pick(row, "id", "item_id", "listing_id", "external_id"));
  if (!externalId) return "missing_external_id";
  const title = cleanText(pick(row, "title", "name"), 500);
  if (!title) return "missing_title";
  const status = typeof row.status === "string" ? row.status.trim().toLowerCase() : "";
  if (parseBool(pick(row, "is_sold", "sold")) === true || SOLD_STATUSES.has(status)) return "not_active";
  // The item asking price, before the buyer-protection fee and shipping.
  const prices = rowPrices(row, ctx, ["displayed_price", "price", "asking_price"], ["shipping", "shipping_price", "displayed_shipping"]);
  if (prices === "currency_mismatch") return prices;

  const sameCurrency = (raw: unknown): number | null => {
    const m = parseMoney(raw, ctx.lang);
    return m.currency && m.currency !== ctx.currency ? null : m.amount;
  };
  const fee = sameCurrency(pick(row, "buyer_protection_fee"));
  const total = sameCurrency(pick(row, "total_price", "total_item_price"));
  const original = sameCurrency(pick(row, "original_price"));
  const image = pick(row, "image", "image_url");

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
    url: safeListingUrl(pick(row, "link", "url", "listing_url"), VINTED_HOSTS),
    condition: cleanText(pick(row, "condition", "status_label", "item_condition"), 100),
    // No seller on Vinted search rows: one-per-seller can't apply.
    sellerKey: null,
    buyerProtectionFee: fee,
    totalWithFee: total,
    originalPrice: original,
    priceCut: original !== null && prices.price !== null ? original > prices.price : null,
    imageUrl: typeof image === "string" && /^https:\/\/[^\s"'<>]+$/i.test(image) && image.length <= 2000 ? image : null,
    promoted: parseBool(pick(row, "promoted")),
  };
}

export interface VintedAdapterOptions {
  country: VintedCountry;
  maxQueries?: number;
  /** Pages per search (each completed page of 96 rows is one credit). Default 1. */
  maxPages?: number;
  params?: SoldgraphParams;
  /** English query builder: "title" (default) or "enriched". French never changes. */
  queryStrategy?: MarketQueryStrategy;
  /** Strip "-word" operators; undefined = vintedStripMinusWords(process.env) (default true). */
  stripMinusWords?: boolean;
  clock?: () => number;
}

export function createSoldgraphVintedAdapter(client: SoldgraphClient, opts: VintedAdapterOptions): MarketplaceAdapter {
  const max = opts.maxQueries ?? SOLDGRAPH_DEFAULT_MAX_QUERIES;
  const strip = opts.stripMinusWords ?? vintedStripMinusWords();
  const clean = (qs: string[]) => (strip ? dedupeQueries(qs.map(stripMinusWords), max) : qs);
  // `count` is never sent: Vinted pages are fixed at 96 rows.
  const { count: _ignored, ...params } = opts.params ?? {};
  return createSoldgraphAdapter(client, {
    sourceId: VINTED_SOURCE_IDS[opts.country],
    route: SOLDGRAPH_VINTED_ROUTE,
    country: opts.country,
    evidenceType: "active",
    params,
    maxPages: opts.maxPages,
    clock: opts.clock,
    buildQueries: (pin: CataloguePin) =>
      clean(
        opts.country === "fr"
          ? buildFrenchQueries(pin, max)
          : opts.queryStrategy === "enriched" ? buildEnrichedEnglishQueries(pin, max) : buildEnglishQueries(pin, max),
      ),
    mapRow: mapVintedRow,
  });
}
