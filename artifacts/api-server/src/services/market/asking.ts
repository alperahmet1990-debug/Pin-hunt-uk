/**
 * Asking-price range per market (LW-P03, #912), now source-agnostic.
 *
 * The pin page's fallback when there's no sold price: the range of current
 * asking prices, kept apart per market and always labelled as asking prices.
 * Nothing here mixes in sold evidence, and nothing converts currencies.
 *
 * Reads stored rows only (market_listings); it never calls a provider. A
 * listing counts when it is:
 *   - from an asking source allowed at the "display" stage
 *     (asking-config.ts: MARKET_ASKING_SOURCES ∩ source controls ∩
 *     MARKET_SOURCES_ENABLED_ACTIVE for Soldgraph active sources). With no
 *     configuration that is ebay_browse:ebay_gb_active / ebay_us_active only,
 *     exactly as before;
 *   - an accepted match for the pin, price_kind 'active', with a price in the
 *     market's own currency (any other currency is left out, not converted);
 *   - current: not past expires_at, and not seen to have ended (end_state
 *     null or 'active', no ended_at).
 * Sources of the SAME market are pooled, with the same item, the same
 * seller-less near-duplicate (title + price within 2%) counted once
 * (asking-estimate.ts). A market needs MIN_ASKING_LISTINGS (4) such listings
 * for its range, else it's left out of `asking` (unchanged contract).
 * Item price only: shipping isn't added.
 *
 * The range is never an estimate. Asking ESTIMATES (basis, estimate,
 * nSupporting, offerDiscount, discountPolicy, evidenceSources,
 * evidenceRefreshedAt) are separate (`askingEstimatesForPin`), for markets in
 * MARKET_ASKING_ESTIMATE_MARKETS only (default none).
 *
 * Pending licence clarification (11 Dec 2026, docs/market-data/RIGHTS.md §3a):
 * ranges and estimates are shown only when MARKET_ASKING_RANGE_ENABLED is
 * exactly "true" (default off), and then only for sources enabled at the
 * 'display' stage (MARKET_SOURCES_DISABLED_DISPLAY, composed with the asking
 * allow-list above). Off changes what is shown, never what is stored.
 *
 * Source attribution (11 Dec 2026, RIGHTS.md §1a): every range and estimate
 * names its sources per marketplace and market ("Listed on eBay UK",
 * "Listed on Vinted FR") with counts. Those labels and counts are derived
 * and are not gated by the raw-listing flag. The supporting listings
 * themselves (price, last seen date, marketplace and a link to the original
 * listing on the marketplace's own website) are individual listings, so they
 * are returned only when MARKET_COMPS_PUBLIC_ENABLED (the existing public
 * raw-listing flag, RIGHTS.md §2/§3) is exactly "true"; otherwise the
 * `listings` field is absent and listing links are not even read.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { MarketCode } from "@workspace/pin-repository";
import { askingEstimateMarkets, askingPolicy, askingSources, marketplaceOf, sourceLabel, type AskingPolicy, type AskingSourceInfo, type DiscountPolicy } from "./asking-config";
import { estimateAsking, independentListings, normaliseTitleKey, type AskingBasis, type AskingListing, type EvidenceSource } from "./asking-estimate";
import { formatEstimate } from "./rounding";
import { isSourceEnabled } from "./source-controls";
import { ASKING_LISTING_SITES, compsPublicEnabled, sanitiseListingLink } from "./publication";

export const ASKING_RANGE_FLAG_ENV = "MARKET_ASKING_RANGE_ENABLED";

/**
 * Source id the controls use for the v1 eBay estimate (pin_market_estimates
 * and ebay_listing_snapshots, migration 016: our own eBay Browse key). It
 * has no market_sources row; `ebay_browse:*` covers it.
 */
export const V1_EBAY_ESTIMATE_SOURCE_ID = "ebay_browse:v1_estimate";

/**
 * Whether the v1 eBay asking estimate ("Typical UK price", "UK asking ~£x")
 * may be shown: the same flag as the asking range, and the v1 source enabled
 * for display and for valuation (the estimate is a calculated value).
 */
export function v1EstimateDisplayEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return askingRangeEnabled(env)
    && isSourceEnabled(V1_EBAY_ESTIMATE_SOURCE_ID, "display", env)
    && isSourceEnabled(V1_EBAY_ESTIMATE_SOURCE_ID, "valuation", env);
}

/** Asking ranges are shown only when the flag is exactly "true". Default off. */
export function askingRangeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[ASKING_RANGE_FLAG_ENV] === "true";
}

export const MIN_ASKING_LISTINGS = 4;

/**
 * The sources the range reads: the asking allow-list (asking-config.ts)
 * filtered by the 'display' source controls and the Soldgraph active opt-in.
 */
export function askingDisplaySources(env: NodeJS.ProcessEnv = process.env): AskingSourceInfo[] {
  return askingSources("display", env);
}

/** Same as askingDisplaySources (name used by the asking-safeguards work, #1142). */
export const displayableAskingSources = askingDisplaySources;

/** One source behind a range or estimate: derived (label + count), never gated by the raw-listing flag. */
export interface LabelledSource {
  sourceId: string;
  marketplace: string;
  /** "Listed on eBay UK", "Listed on Vinted FR", … */
  label: string;
  count: number;
}

export type LabelledEvidenceSource = EvidenceSource & { label: string };

/**
 * A listing behind a range or estimate. Individual listing data: only
 * returned when the public raw-listing flag (MARKET_COMPS_PUBLIC_ENABLED) is on.
 * No titles, images, sellers or item ids; the link is reduced to https on the
 * marketplace's own website for that market (or null).
 */
export interface SupportingListing {
  sourceId: string;
  marketplace: string;
  label: string;
  price: number;
  currency: string;
  lastSeenDate: string | null;
  link: string | null;
}

/** Most supporting listings returned per range or estimate (cheapest first). */
export const MAX_SUPPORTING_LISTINGS = 50;

export interface AskingEstimate {
  basis: AskingBasis;
  /** Offer-adjusted estimate (asking_estimate only), unrounded. */
  estimate: number | null;
  /** The rounded "~£20" form of `estimate` (shared rounding policy). */
  estimateDisplay: string | null;
  /** asking_indicative: the asking figure ("listed at"). */
  indicative: number | null;
  nSupporting: number;
  offerDiscount: number | null;
  discountPolicy: DiscountPolicy | null;
  evidenceSources: LabelledEvidenceSource[];
  evidenceRefreshedAt: string | null;
  /** Only with MARKET_COMPS_PUBLIC_ENABLED=true: the listings behind the result. */
  listings?: SupportingListing[];
}

export interface AskingRange {
  kind: "asking";
  market: MarketCode;
  currency: string;
  /** First source of the pooled listings (compatibility); see sourceIds. */
  sourceId: string;
  sourceIds: string[];
  /** Per source: "Listed on eBay UK" and its count (same order as sourceIds). */
  sources: LabelledSource[];
  low: number;
  median: number;
  high: number;
  count: number;
  /** Newest last_seen_at among the counted listings (YYYY-MM-DD). */
  latestSeenDate: string | null;
  /** Only with MARKET_COMPS_PUBLIC_ENABLED=true: the listings counted. */
  listings?: SupportingListing[];
}

export interface MarketAskingEstimate extends AskingEstimate {
  kind: "asking_estimate";
  market: MarketCode;
  currency: string;
  count: number;
}

export interface AskingRow {
  source_id: string;
  external_id?: string | null;
  title?: string | null;
  price: number | string | null;
  currency: string;
  price_kind: string;
  accepted: boolean;
  expires_at: string | null;
  last_seen_at: string | null;
  end_state?: string | null;
  ended_at?: string | null;
  buying_options?: unknown;
  /** Read only when the raw-listing flag is on. */
  listing_url?: string | null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Whether a stored row is a current, usable asking price for one of `sources`. */
export function isCurrentAsking(row: AskingRow, now: number, sources: readonly AskingSourceInfo[] = askingDisplaySources()): boolean {
  const source = sources.find(s => s.sourceId === row.source_id);
  if (!source) return false;
  if (row.price_kind !== "active" || row.accepted !== true) return false;
  if (row.currency !== source.currency) return false;
  const price = Number(row.price);
  if (row.price === null || row.price === "" || !Number.isFinite(price) || price <= 0) return false;
  // Soldgraph sources may have no age-based expiry (055): a null expiry is current.
  if (row.expires_at !== null) {
    const expires = Date.parse(row.expires_at);
    if (!Number.isFinite(expires) || expires <= now) return false;
  }
  if (row.ended_at) return false;
  if (row.end_state && row.end_state !== "active") return false;
  return true;
}

interface Pooled extends AskingListing {
  seen: string | null;
  link: string | null;
}

const labelOf = (sourceId: string, market: MarketCode) => sourceLabel(marketplaceOf(sourceId), market, "asking");

/** Labelled per-source counts, in the given source order. */
export function labelledSources(rows: ReadonlyArray<{ sourceId: string; market: MarketCode }>, order: readonly string[] = []): LabelledSource[] {
  const by = new Map<string, LabelledSource>();
  for (const r of rows) {
    const cur = by.get(r.sourceId) ?? { sourceId: r.sourceId, marketplace: marketplaceOf(r.sourceId), label: labelOf(r.sourceId, r.market), count: 0 };
    cur.count += 1;
    by.set(r.sourceId, cur);
  }
  const rank = (id: string) => (order.indexOf(id) === -1 ? order.length : order.indexOf(id));
  return [...by.values()].sort((a, b) => rank(a.sourceId) - rank(b.sourceId) || a.sourceId.localeCompare(b.sourceId));
}

/** The supporting listings, cheapest first, capped. Individual listing data: call only with the flag on. */
export function supportingListings(rows: readonly Pooled[]): SupportingListing[] {
  return [...rows]
    .sort((a, b) => (a.price as number) - (b.price as number) || a.sourceId.localeCompare(b.sourceId))
    .slice(0, MAX_SUPPORTING_LISTINGS)
    .map(r => ({
      sourceId: r.sourceId,
      marketplace: marketplaceOf(r.sourceId),
      label: labelOf(r.sourceId, r.market),
      price: round2(r.price as number),
      currency: r.currency,
      lastSeenDate: r.seen && /^\d{4}-\d{2}-\d{2}/.test(r.seen) ? r.seen.slice(0, 10) : null,
      link: r.link,
    }));
}

function pooled(rows: readonly AskingRow[], now: number, sources: readonly AskingSourceInfo[]): Map<MarketCode, Pooled[]> {
  const by = new Map<MarketCode, Pooled[]>();
  for (const r of rows) {
    if (!isCurrentAsking(r, now, sources)) continue;
    const src = sources.find(s => s.sourceId === r.source_id) as AskingSourceInfo;
    const list = by.get(src.market) ?? [];
    list.push({
      sourceId: r.source_id,
      market: src.market,
      currency: r.currency,
      price: Number(r.price),
      externalId: r.external_id ?? null,
      titleKey: normaliseTitleKey(r.title ?? null),
      bestOfferEnabled: Array.isArray(r.buying_options) ? r.buying_options.includes("BEST_OFFER") : null,
      observedAt: r.last_seen_at,
      seen: r.last_seen_at,
      link: sanitiseListingLink(r.listing_url, src.marketplace, src.market, ASKING_LISTING_SITES),
    });
    by.set(src.market, list);
  }
  return by;
}

function estimateFields(market: MarketCode, list: Pooled[], policy: AskingPolicy, currency: string, rawListings: boolean): AskingEstimate {
  const e = estimateAsking(market, list, policy);
  return {
    basis: e.basis,
    estimate: e.value,
    estimateDisplay: e.value === null ? null : formatEstimate(e.value, currency),
    indicative: e.indicative,
    nSupporting: e.nSupporting,
    offerDiscount: e.offerDiscount,
    discountPolicy: e.discountPolicy,
    evidenceSources: e.evidenceSources.map(s => ({ ...s, label: sourceLabel(s.marketplace, s.market, s.evidenceType) })),
    evidenceRefreshedAt: e.evidenceRefreshedAt,
    ...(rawListings ? { listings: supportingListings(e.kept) } : {}),
  };
}

const ORDER: Record<MarketCode, number> = { UK: 0, FR: 1, US: 2 };

/** Ranges per market from stored rows. Pure; markets with too few listings are left out. */
export function summariseAsking(
  rows: readonly AskingRow[],
  now: number,
  env: NodeJS.ProcessEnv = process.env,
  opts: { sources?: readonly AskingSourceInfo[]; policy?: AskingPolicy; rawListings?: boolean } = {},
): AskingRange[] {
  const sources = opts.sources ?? askingDisplaySources(env);
  const policy = opts.policy ?? askingPolicy(env);
  const rawListings = opts.rawListings ?? compsPublicEnabled(env);
  const out: AskingRange[] = [];
  for (const [market, all] of pooled(rows, now, sources)) {
    // The same item / seller-less near-duplicate counts once in the range too.
    const list = independentListings(all, policy.nearDuplicatePriceTolerance).kept;
    if (list.length < MIN_ASKING_LISTINGS) continue;
    const prices = list.map(r => r.price as number).sort((a, b) => a - b);
    const seen = list.map(r => r.seen ?? "").filter(d => /^\d{4}-\d{2}-\d{2}/.test(d)).sort();
    const ids = [...new Set(list.map(r => r.sourceId))].sort((a, b) => sources.findIndex(s => s.sourceId === a) - sources.findIndex(s => s.sourceId === b));
    const currency = list[0].currency;
    out.push({
      kind: "asking",
      market,
      currency,
      sourceId: ids[0],
      sourceIds: ids,
      sources: labelledSources(list, ids),
      low: round2(prices[0]),
      median: round2(median(prices)),
      high: round2(prices[prices.length - 1]),
      count: prices.length,
      latestSeenDate: seen.length ? seen[seen.length - 1].slice(0, 10) : null,
      ...(rawListings ? { listings: supportingListings(list) } : {}),
    });
  }
  return out.sort((a, b) => ORDER[a.market] - ORDER[b.market]);
}

/** Asking estimates per market (any number of listings ≥ 1). Pure. */
export function summariseAskingEstimates(
  rows: readonly AskingRow[],
  now: number,
  env: NodeJS.ProcessEnv = process.env,
  opts: { sources?: readonly AskingSourceInfo[]; policy?: AskingPolicy; rawListings?: boolean } = {},
): MarketAskingEstimate[] {
  const sources = opts.sources ?? askingDisplaySources(env);
  const policy = opts.policy ?? askingPolicy(env);
  const rawListings = opts.rawListings ?? compsPublicEnabled(env);
  const out: MarketAskingEstimate[] = [];
  for (const [market, list] of pooled(rows, now, sources)) {
    const currency = list[0].currency;
    const fields = estimateFields(market, list, policy, currency, rawListings);
    if (fields.basis === "none") continue;
    out.push({ kind: "asking_estimate", market, currency, count: fields.nSupporting, ...fields });
  }
  return out.sort((a, b) => ORDER[a.market] - ORDER[b.market]);
}

/** Most rows read for one pin (one market rarely has more than a few dozen). */
const READ_CAP = 500;

/** Read one pin's current asking rows (service role). */
export async function loadAskingRows(
  db: SupabaseClient, pinUuid: string, now = Date.now(), sources: readonly AskingSourceInfo[] = askingDisplaySources(),
  opts: { links?: boolean } = {},
): Promise<AskingRow[]> {
  if (sources.length === 0) return [];
  const nowIso = new Date(now).toISOString();
  // Listing links are read only when they may be shown (raw-listing flag on).
  const columns = "source_id, external_id, title, price, currency, price_kind, accepted, expires_at, last_seen_at, end_state, ended_at, buying_options" + (opts.links ? ", listing_url" : "");
  const base = db
    .from("market_listings")
    .select(columns)
    .eq("pin_id", pinUuid)
    .in("source_id", sources.map(s => s.sourceId))
    .eq("price_kind", "active")
    .eq("accepted", true);
  // eBay Browse rows always carry an expiry (098); Soldgraph rows may not (055).
  const current = sources.every(s => s.provider === "ebay_browse")
    ? base.gt("expires_at", nowIso)
    : base.or(`expires_at.is.null,expires_at.gt.${nowIso}`);
  const { data, error } = await current
    .is("ended_at", null)
    .order("last_seen_at", { ascending: false })
    .limit(READ_CAP);
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as AskingRow[];
}

/** Read one pin's current asking rows and summarise them into ranges (no read when no source may be displayed). */
export async function askingRangesForPin(db: SupabaseClient, pinUuid: string, now = Date.now(), env: NodeJS.ProcessEnv = process.env): Promise<AskingRange[]> {
  if (!askingRangeEnabled(env)) return [];
  const sources = askingDisplaySources(env);
  if (sources.length === 0) return [];
  const rawListings = compsPublicEnabled(env);
  return summariseAsking(await loadAskingRows(db, pinUuid, now, sources, { links: rawListings }), now, env, { sources, rawListings });
}

/**
 * Asking estimates for the markets in MARKET_ASKING_ESTIMATE_MARKETS only
 * (default none: nothing is read or returned), and only with the range flag on.
 */
export async function askingEstimatesForPin(db: SupabaseClient, pinUuid: string, now = Date.now(), env: NodeJS.ProcessEnv = process.env): Promise<MarketAskingEstimate[]> {
  if (!askingRangeEnabled(env)) return [];
  const markets = askingEstimateMarkets(env);
  const sources = askingDisplaySources(env).filter(s => markets.has(s.market));
  if (sources.length === 0) return [];
  const rawListings = compsPublicEnabled(env);
  return summariseAskingEstimates(await loadAskingRows(db, pinUuid, now, sources, { links: rawListings }), now, env, { sources, rawListings });
}
