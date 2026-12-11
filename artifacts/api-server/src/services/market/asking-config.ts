/**
 * Asking-price evidence: which sources may feed it, and the methodology
 * settings. One place for both the asking range (asking.ts) and valuation
 * v2's asking tier (valuation-v2.ts), so a provider can be swapped without
 * changing the method.
 *
 * Sources (allow-list). Default: every source in ASKING_SOURCE_REGISTRY;
 * MARKET_ASKING_SOURCES (comma-separated ids) replaces the list. A listed
 * source is then used at a stage only when `sourceAllowed(id, stage)` holds
 * (active-sources.ts): the source-controls lists
 * (MARKET_SOURCES_DISABLED_{INGEST,VALUATION,DISPLAY}) and, for Soldgraph
 * active sources, MARKET_SOURCES_ENABLED_ACTIVE (empty by default). So with
 * no configuration only the existing eBay Browse sources are used, exactly
 * as before; nothing Soldgraph-active turns on by itself.
 *
 * Methodology (maintainer, 11 Dec 2026; experiment PR #1133):
 *   MARKET_ASKING_OFFER_DISCOUNT    default 0.15 (0 – 0.5)
 *   MARKET_ASKING_DISCOUNT_POLICY   "all" (default, maintainer's proposal) or
 *                                   "best_offer_only" (#820's earlier decision:
 *                                   only Best Offer listings are discounted;
 *                                   Vinted listings always count as offer-able)
 *   MARKET_ASKING_SPREAD_RATIO      default 2: two listings further apart than
 *                                   this give an indicative result, not an estimate
 *   MARKET_ASKING_MIN_LISTINGS      default 2 independent listings for an estimate
 *   MARKET_ASKING_RANGE_MIN         default 4 listings for Low/High
 *   MARKET_ASKING_MAX_AGE_DAYS      default 7: listings seen longer ago are stale
 */
import type { MarketCode } from "@workspace/pin-repository";
import { sourceAllowed } from "./active-sources";
import type { SourceStage } from "./source-controls";

export type DiscountPolicy = "all" | "best_offer_only";

export interface AskingSourceInfo {
  sourceId: string;
  provider: string;
  /** Marketplace the listing lives on (ebay, vinted): item ids are unique per marketplace. */
  marketplace: string;
  market: MarketCode;
  currency: string;
  /**
   * Every listing accepts offers (Vinted's "Make an offer"), so the
   * best_offer_only policy discounts all of them. eBay: only Best Offer rows.
   */
  offerAlways: boolean;
  /** Rows carry a seller key (eBay) or never do (Vinted search rows). */
  hasSeller: boolean;
}

export const ASKING_SOURCE_REGISTRY: readonly AskingSourceInfo[] = [
  // Soldgraph eBay active (adapters/soldgraph-ebay-active.ts).
  { sourceId: "soldgraph:ebay_gb_active", provider: "soldgraph", marketplace: "ebay", market: "UK", currency: "GBP", offerAlways: false, hasSeller: true },
  { sourceId: "soldgraph:ebay_us_active", provider: "soldgraph", marketplace: "ebay", market: "US", currency: "USD", offerAlways: false, hasSeller: true },
  { sourceId: "soldgraph:ebay_fr_active", provider: "soldgraph", marketplace: "ebay", market: "FR", currency: "EUR", offerAlways: false, hasSeller: true },
  // Soldgraph Vinted active (adapters/soldgraph-vinted-active.ts).
  { sourceId: "soldgraph:vinted_gb_active", provider: "soldgraph", marketplace: "vinted", market: "UK", currency: "GBP", offerAlways: true, hasSeller: false },
  { sourceId: "soldgraph:vinted_fr_active", provider: "soldgraph", marketplace: "vinted", market: "FR", currency: "EUR", offerAlways: true, hasSeller: false },
  // Our own eBay Browse rows (098). Kept so today's behaviour is unchanged;
  // the asking-safeguards work switches them off with
  // MARKET_SOURCES_DISABLED_{VALUATION,DISPLAY}=ebay_browse:* (eBay API
  // licence §9.5, 19g/19h).
  { sourceId: "ebay_browse:ebay_gb_active", provider: "ebay_browse", marketplace: "ebay", market: "UK", currency: "GBP", offerAlways: false, hasSeller: true },
  { sourceId: "ebay_browse:ebay_us_active", provider: "ebay_browse", marketplace: "ebay", market: "US", currency: "USD", offerAlways: false, hasSeller: true },
];

const BY_ID = new Map(ASKING_SOURCE_REGISTRY.map(s => [s.sourceId, s]));

export function askingSourceInfo(sourceId: string): AskingSourceInfo | undefined {
  return BY_ID.get(sourceId);
}

/** Marketplace of any source id ("soldgraph:vinted_gb_active" → "vinted"). */
export function marketplaceOf(sourceId: string): string {
  const known = BY_ID.get(sourceId)?.marketplace;
  if (known) return known;
  const tail = sourceId.includes(":") ? sourceId.slice(sourceId.indexOf(":") + 1) : sourceId;
  return tail.split("_")[0] || tail;
}

const MARKETPLACE_NAMES: Readonly<Record<string, string>> = { ebay: "eBay", vinted: "Vinted", whatnot: "Whatnot" };

/**
 * The collector-facing source label: "Listed on eBay UK", "Listed on Vinted
 * FR", or "Sold on eBay US" for sold evidence. One label per marketplace and
 * market; never a provider name (Soldgraph and our own Browse rows for the
 * same marketplace read the same).
 */
export function sourceLabel(marketplace: string, market: MarketCode, evidenceType: "asking" | "sold" | "active" = "asking"): string {
  const name = MARKETPLACE_NAMES[marketplace] ?? (marketplace ? marketplace[0].toUpperCase() + marketplace.slice(1) : "Marketplace");
  return `${evidenceType === "sold" ? "Sold on" : "Listed on"} ${name} ${market}`;
}

export const ASKING_SOURCES_ENV = "MARKET_ASKING_SOURCES";

/** The configured allow-list, before stage controls (registry order). */
export function configuredAskingSources(env: NodeJS.ProcessEnv = process.env): AskingSourceInfo[] {
  const raw = String(env[ASKING_SOURCES_ENV] ?? "").trim();
  if (!raw) return [...ASKING_SOURCE_REGISTRY];
  const wanted = new Set(raw.split(",").map(s => s.trim().toLowerCase()).filter(Boolean));
  // Only known sources: an id must have a market and currency to be pooled safely.
  return ASKING_SOURCE_REGISTRY.filter(s => wanted.has(s.sourceId));
}

/** Asking sources usable at `stage` (allow-list ∩ source controls ∩ active opt-in). */
export function askingSources(stage: SourceStage, env: NodeJS.ProcessEnv = process.env): AskingSourceInfo[] {
  return configuredAskingSources(env).filter(s => sourceAllowed(s.sourceId, stage, env));
}

export function askingSourceIds(stage: SourceStage, env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(askingSources(stage, env).map(s => s.sourceId));
}

export interface AskingPolicy {
  offerDiscount: number;
  discountPolicy: DiscountPolicy;
  /** Two listings with max/min above this → indicative only. */
  spreadRatio: number;
  minListings: number;
  rangeMinListings: number;
  maxAgeDays: number;
  /** 3–4 listings: drop prices above this × or below 1/this of the median. */
  smallSampleOutlierRatio: number;
  /** Near-duplicate price tolerance for listings with no seller (share of the lower price). */
  nearDuplicatePriceTolerance: number;
}

export const DEFAULT_ASKING_POLICY: Readonly<AskingPolicy> = {
  offerDiscount: 0.15,
  discountPolicy: "all",
  spreadRatio: 2,
  minListings: 2,
  rangeMinListings: 4,
  maxAgeDays: 7,
  smallSampleOutlierRatio: 3,
  nearDuplicatePriceTolerance: 0.02,
};

function numEnv(env: NodeJS.ProcessEnv, name: string, min: number, max: number, fallback: number, integer = false): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) return fallback;
  return n;
}

/** The methodology settings from env; invalid values fall back to the defaults. */
export function askingPolicy(env: NodeJS.ProcessEnv = process.env): AskingPolicy {
  const d = DEFAULT_ASKING_POLICY;
  const p = String(env.MARKET_ASKING_DISCOUNT_POLICY ?? "").trim();
  return {
    ...d,
    offerDiscount: numEnv(env, "MARKET_ASKING_OFFER_DISCOUNT", 0, 0.5, d.offerDiscount),
    discountPolicy: p === "best_offer_only" || p === "all" ? p : d.discountPolicy,
    spreadRatio: numEnv(env, "MARKET_ASKING_SPREAD_RATIO", 1.1, 10, d.spreadRatio),
    minListings: numEnv(env, "MARKET_ASKING_MIN_LISTINGS", 2, 10, d.minListings, true),
    rangeMinListings: numEnv(env, "MARKET_ASKING_RANGE_MIN", 2, 50, d.rangeMinListings, true),
    maxAgeDays: numEnv(env, "MARKET_ASKING_MAX_AGE_DAYS", 1, 60, d.maxAgeDays, true),
  };
}

export const ASKING_ESTIMATE_MARKETS_ENV = "MARKET_ASKING_ESTIMATE_MARKETS";

/** Markets whose asking estimates may be shown (per-market flag, default none; FR stays off until decided). */
export function askingEstimateMarkets(env: NodeJS.ProcessEnv = process.env): Set<MarketCode> {
  const out = new Set<MarketCode>();
  for (const m of String(env[ASKING_ESTIMATE_MARKETS_ENV] ?? "").split(",")) {
    const t = m.trim().toUpperCase();
    if (t === "UK" || t === "US" || t === "FR") out.add(t);
  }
  return out;
}
