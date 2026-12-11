/**
 * The Soldgraph sources the refresh can run, with the route and `country`
 * each one sends (the same values the adapters use), so the single probe can
 * call the client directly and the refresh can build adapters with a chosen
 * number of queries per source.
 *
 * eBay Browse (live asking prices, #856) is offered too: free (no Soldgraph
 * credits), searched through services/ebay.ts with the marketplace's own
 * itemLocationCountry filter, one accepted listing per seller. Its specs have
 * no raw route, so the single probe (Soldgraph only) refuses them.
 */
import type { CataloguePin } from "@workspace/pin-repository";
import type { SoldgraphClient } from "../../soldgraph/client";
import type { AdapterRejectionReason, MarketplaceAdapter, NormalisedListing } from "../adapter";
import type { RawRow } from "../adapters/normalise";
import {
  COUNTRY_MARKET,
  type RowContext,
  type SoldgraphCountry,
} from "../adapters/soldgraph-common";
import type { ItemLocation } from "../region";
import { createEbayBrowseAdapter } from "../adapters/ebay-browse";
import {
  EBAY_SOLD_ITEM_LOCATION,
  SOLDGRAPH_EBAY_SOLD_ROUTE,
  createSoldgraphEbaySoldAdapter,
  mapEbaySoldRow,
} from "../adapters/soldgraph-ebay-sold";
import {
  EBAY_ACTIVE_PARAMS,
  SOLDGRAPH_EBAY_ACTIVE_ROUTE,
  createSoldgraphEbayActiveAdapter,
  mapEbayActiveRow,
  sellerHashSalt,
} from "../adapters/soldgraph-ebay-active";
import {
  SOLDGRAPH_VINTED_ROUTE,
  createSoldgraphVintedAdapter,
  mapVintedRow,
} from "../adapters/soldgraph-vinted-active";
import {
  SOLDGRAPH_WHATNOT_ROUTE,
  createSoldgraphWhatnotAdapter,
  mapWhatnotRow,
} from "../adapters/soldgraph-whatnot-active";
import { createAdapterRegistry } from "../registry";
import type { MarketSearchConfig } from "../search-config";

export interface RefreshSourceSpec {
  id: string;
  /** "soldgraph" (paid, probe-able) or "ebay_browse" (free live listings). */
  provider: "soldgraph" | "ebay_browse";
  route: string;
  country: SoldgraphCountry;
  mapRow: (row: RawRow, ctx: RowContext) => NormalisedListing | AdapterRejectionReason;
  /** `item_location` every search of this source sends (#450); null = none. */
  itemLocation: ItemLocation | null;
  /** `search` (#1118): rows per page and query strategy; undefined = read from process.env. */
  build(client: SoldgraphClient, maxQueries: number, clock?: () => number, search?: MarketSearchConfig): MarketplaceAdapter;
}

/** Label for eBay Browse searches (they don't go through the Soldgraph client). */
export const EBAY_BROWSE_ROUTE = "ebay_browse";

/** eBay rows are mapped by the adapter itself; the probe never reaches this. */
const noRawRows = (): AdapterRejectionReason => "invalid_row";

/** eBay Browse live listings, at most `maxQueries` searches per pin. */
function ebayBrowse(marketplace: "EBAY_GB" | "EBAY_US", maxQueries: number): MarketplaceAdapter {
  const a = createEbayBrowseAdapter({ marketplace, oneListingPerSeller: true });
  return { ...a, buildQueries: (pin: CataloguePin) => a.buildQueries(pin).slice(0, maxQueries) };
}

/** True when every source is free (eBay Browse): no Soldgraph client or credits. */
export function allFreeSources(ids: readonly string[]): boolean {
  return ids.length > 0 && ids.every(id => refreshSource(id)?.provider === "ebay_browse");
}

/** eBay sold adapter options from a search config; none (read process.env) when undefined. */
function ebaySoldSearch(search: MarketSearchConfig | undefined): Pick<Partial<MarketSearchConfig>, "soldCount" | "queryStrategy"> {
  return search ? { soldCount: search.soldCount, queryStrategy: search.queryStrategy } : {};
}

export const REFRESH_SOURCES: readonly RefreshSourceSpec[] = [
  {
    provider: "soldgraph",
    id: "soldgraph:ebay_gb_sold", route: SOLDGRAPH_EBAY_SOLD_ROUTE, country: "uk", mapRow: mapEbaySoldRow,
    itemLocation: EBAY_SOLD_ITEM_LOCATION.uk,
    build: (c, maxQueries, clock, search) => createSoldgraphEbaySoldAdapter(c, { country: "uk", itemLocation: EBAY_SOLD_ITEM_LOCATION.uk, maxQueries, maxPages: 1, clock, ...ebaySoldSearch(search) }),
  },
  {
    provider: "soldgraph",
    id: "soldgraph:ebay_fr_sold", route: SOLDGRAPH_EBAY_SOLD_ROUTE, country: "fr", mapRow: mapEbaySoldRow,
    itemLocation: EBAY_SOLD_ITEM_LOCATION.fr,
    build: (c, maxQueries, clock, search) => createSoldgraphEbaySoldAdapter(c, { country: "fr", itemLocation: EBAY_SOLD_ITEM_LOCATION.fr, maxQueries, maxPages: 1, clock, ...ebaySoldSearch(search) }),
  },
  {
    provider: "soldgraph",
    id: "soldgraph:ebay_us_sold", route: SOLDGRAPH_EBAY_SOLD_ROUTE, country: "us", mapRow: mapEbaySoldRow,
    itemLocation: EBAY_SOLD_ITEM_LOCATION.us,
    build: (c, maxQueries, clock, search) => createSoldgraphEbaySoldAdapter(c, { country: "us", itemLocation: EBAY_SOLD_ITEM_LOCATION.us, maxQueries, maxPages: 1, clock, ...ebaySoldSearch(search) }),
  },
  // Soldgraph eBay active listings (asking prices). Off unless the source's
  // market_sources row is enabled AND it is listed in
  // MARKET_SOURCES_ENABLED_ACTIVE (applyBlockers refuses otherwise).
  ...(["uk", "fr", "us"] as const).map((country): RefreshSourceSpec => ({
    provider: "soldgraph",
    id: `soldgraph:ebay_${country === "uk" ? "gb" : country}_active`,
    route: SOLDGRAPH_EBAY_ACTIVE_ROUTE,
    country,
    mapRow: (row, ctx) => mapEbayActiveRow(row, { ...ctx, sellerSalt: sellerHashSalt() }),
    itemLocation: EBAY_ACTIVE_PARAMS.item_location as ItemLocation,
    build: (c, maxQueries, clock, search) =>
      createSoldgraphEbayActiveAdapter(c, { country, maxQueries, maxPages: 1, clock, ...(search ? { queryStrategy: search.queryStrategy } : {}) }),
  })),
  {
    provider: "soldgraph",
    id: "soldgraph:vinted_gb_active", route: SOLDGRAPH_VINTED_ROUTE, country: "uk", mapRow: mapVintedRow, itemLocation: null,
    build: (c, maxQueries, clock) => createSoldgraphVintedAdapter(c, { country: "uk", maxQueries, maxPages: 1, clock }),
  },
  {
    provider: "soldgraph",
    id: "soldgraph:vinted_fr_active", route: SOLDGRAPH_VINTED_ROUTE, country: "fr", mapRow: mapVintedRow, itemLocation: null,
    build: (c, maxQueries, clock) => createSoldgraphVintedAdapter(c, { country: "fr", maxQueries, maxPages: 1, clock }),
  },
  {
    provider: "soldgraph",
    id: "soldgraph:whatnot_us_active", route: SOLDGRAPH_WHATNOT_ROUTE, country: "us", mapRow: mapWhatnotRow, itemLocation: null,
    build: (c, maxQueries, clock) => createSoldgraphWhatnotAdapter(c, { maxQueries, maxPages: 1, clock }),
  },
  {
    provider: "ebay_browse",
    id: "ebay_browse:ebay_gb_active", route: EBAY_BROWSE_ROUTE, country: "uk", mapRow: noRawRows, itemLocation: null,
    build: (_c, maxQueries) => ebayBrowse("EBAY_GB", maxQueries),
  },
  {
    provider: "ebay_browse",
    id: "ebay_browse:ebay_us_active", route: EBAY_BROWSE_ROUTE, country: "us", mapRow: noRawRows, itemLocation: null,
    build: (_c, maxQueries) => ebayBrowse("EBAY_US", maxQueries),
  },
];

export const REFRESH_SOURCE_IDS: readonly string[] = REFRESH_SOURCES.map(s => s.id);

export function refreshSource(id: string): RefreshSourceSpec | undefined {
  return REFRESH_SOURCES.find(s => s.id === id);
}

/** Row context for mapping one source's raw rows (probe only). */
export function rowContext(spec: RefreshSourceSpec, now: number): RowContext {
  const { market, currency, lang } = COUNTRY_MARKET[spec.country];
  return { sourceId: spec.id, market, currency, lang, now, country: spec.country, locationFilter: spec.itemLocation };
}

/** The query parameters a search of this source sends besides `q` (probe). */
export function sourceParams(spec: RefreshSourceSpec): { country: SoldgraphCountry; item_location?: ItemLocation } {
  return spec.itemLocation ? { country: spec.country, item_location: spec.itemLocation } : { country: spec.country };
}

/** The `item_location` filter for each requested source that sends one (cache matching, output). */
export function locationFilters(sourceIds: readonly string[]): Map<string, ItemLocation> {
  const out = new Map<string, ItemLocation>();
  for (const id of sourceIds) {
    const spec = refreshSource(id);
    if (spec?.itemLocation) out.set(id, spec.itemLocation);
  }
  return out;
}

/** "item_location=domestic" or "no item_location filter", for terminal output. */
export function describeFilter(spec: Pick<RefreshSourceSpec, "itemLocation" | "route"> & Partial<Pick<RefreshSourceSpec, "provider" | "country">>): string {
  if (spec.provider === "ebay_browse") return `eBay seller country filter (itemLocationCountry=${spec.country === "uk" ? "GB" : "US"}), Buy It Now only`;
  if (spec.itemLocation) return `item_location=${spec.itemLocation}`;
  return spec.route === SOLDGRAPH_EBAY_SOLD_ROUTE ? "no item_location filter (rows will not count as regional evidence)" : "no item_location filter";
}

/**
 * Adapters for the requested sources, in registry priority order (sold
 * before asking prices, UK > FR > US). Every adapter makes at most
 * `maxQueries` one-page searches per pin.
 */
export function buildRefreshAdapters(
  client: SoldgraphClient,
  sourceIds: readonly string[],
  maxQueries: number,
  clock?: () => number,
  search?: MarketSearchConfig,
): MarketplaceAdapter[] {
  const wanted = new Set(sourceIds);
  const adapters = REFRESH_SOURCES.filter(s => wanted.has(s.id)).map(s => s.build(client, maxQueries, clock, search));
  return createAdapterRegistry(adapters).list();
}

/** Planning only: a client that refuses every call, so a dry run can never spend. */
export const PLANNING_CLIENT: SoldgraphClient = {
  async search() {
    throw new Error("planning client: no searches in a dry run");
  },
};

/** The first query the adapter would send for this pin (probe). */
export function firstQuery(adapter: MarketplaceAdapter, pin: CataloguePin): string | null {
  return adapter.buildQueries(pin)[0] ?? null;
}
