/**
 * Valuation v2 wiring (SG-05, #408): evidence in, market_valuations rows out.
 *
 * - Behind MARKET_VALUATION_V2_ENABLED (server-side, off unless "true").
 * - Writes ONLY market_valuations (upsert on pin_id, market) and, for each
 *   recalculation, one append-only market_valuation_history row per market
 *   (055, #446). Never writes
 *   pins.estimated_value_gbp, user_pins.*, pin_market_estimates or
 *   ebay_listing_snapshots; v1 (services/valuation.ts) is untouched.
 * - No route can start a paid search. collectPinEvidence is for the
 *   maintainer-run refresh (SG-06, #409); it always plans with a credit limit,
 *   and Soldgraph clients come only from createSoldgraphClientFromEnv, which
 *   refuses to run without the Supabase-backed usage store.
 * - Storing raw listing rows (market_listings upsert, dedupe, near-misses,
 *   retention) belongs to SG-06; this module only reads them. Freshness is
 *   by sold date / last-seen date (VALUATION_V2_CONFIG), never by stored
 *   expiry: Soldgraph rows have no age-based expiry (055).
 * - Source controls (pending licence clarification, RIGHTS.md §3a): rows of a
 *   source disabled for 'valuation' (MARKET_SOURCES_DISABLED_VALUATION) are
 *   not read as evidence. Before a recompute replaces a current value whose
 *   recorded sources include such a source, that value is made sure to be in
 *   market_valuation_history (copied there if it isn't), so nothing is lost.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { CataloguePin, MarketCode } from "@workspace/pin-repository";
import { BudgetExceededError, ProviderDisabledError, ProviderUnavailableError } from "../soldgraph/errors";
import type { EvidenceType, MarketplaceAdapter, NormalisedListing, PriceKind } from "./adapter";
import { keepOneListingPerSeller } from "./adapter";
import { imageKey, normaliseTitleKey } from "./asking-estimate";
import type { DiscountPolicy } from "./asking-config";
import { matchListing, type MatchResult } from "./matching";
import { planPinSearches } from "./queries";
import {
  MARKET_PRIORITY,
  VALUATION_V2_CONFIG,
  computePinValuations,
  type MarketValuationV2,
  type ValuationEvidence,
  type ValuationSourceSummary,
} from "./valuation-v2";
import { isSourceEnabled, sourceControlsSummary } from "./source-controls";

export const VALUATION_V2_FLAG_ENV = "MARKET_VALUATION_V2_ENABLED";
/** How long a stored v2 valuation is considered fresh (matches SG-06's sold cache TTL). */
export const VALUATION_V2_TTL_DAYS = 7;

export function valuationV2Enabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[VALUATION_V2_FLAG_ENV] === "true";
}

/** Generic, safe-to-log error for this module. Never carries database detail. */
export class ValuationV2Error extends Error {
  constructor(public readonly operation: string) {
    super(`valuation v2: ${operation} failed`);
    this.name = "ValuationV2Error";
  }
}

// ─── Evidence collection (paid searches: maintainer-run refresh only) ───────

export interface CollectOptions {
  /**
   * Required: the most credits this pin may plan. planPinSearches treats a
   * missing limit as "no limit", so this wrapper never lets it be omitted.
   */
  creditLimit: number;
  /** pins.id, passed to provider usage records. */
  pinId?: string;
}

export interface CollectedListing {
  listing: NormalisedListing;
  market: MarketCode;
  evidenceType: EvidenceType;
  match: MatchResult;
}

export interface CollectResult {
  /** Accepted matches as valuation evidence. */
  evidence: ValuationEvidence[];
  accepted: CollectedListing[];
  /** Near-miss rejections, for SG-06 to store (SG-10 leads). */
  rejected: CollectedListing[];
  plannedCredits: number;
  searchesRun: number;
  searchesFailed: number;
  /** Listings the searches returned (after adapter mapping, before matching). */
  listingsFound: number;
  /** Why the unmatched listings were turned down, by rejection reason. */
  rejectedReasons: Record<string, number>;
  /** Set when a budget, kill-switch or provider limit stopped the remaining searches. */
  stoppedBy?: "budget" | "disabled" | "unavailable";
}

export function toEvidence(c: CollectedListing): ValuationEvidence {
  return {
    sourceId: c.listing.sourceId,
    market: c.market,
    evidenceType: c.evidenceType,
    priceKind: c.listing.priceKind,
    price: c.listing.price,
    currency: c.listing.currency,
    soldDate: c.listing.soldDate,
    bestOfferAccepted: c.listing.bestOfferAccepted,
    matchScore: c.match.score,
    medianExcludingBestOffer: c.listing.medianExcludingBestOffer,
    seenAt: null,
    externalId: c.listing.externalId,
    locationFilter: c.listing.locationFilter ?? null,
    itemCountry: c.listing.itemCountry ?? null,
    priceIsConverted: c.listing.priceIsConverted ?? null,
    bestOfferEnabled: bestOfferEnabledOf(c.listing.buyingOptions),
    // In memory only (never stored): independence checks across sources.
    sellerKey: c.listing.sellerKey ?? null,
    titleKey: normaliseTitleKey(c.listing.title),
    imageKey: imageKey(c.listing.imageUrl),
  };
}

/** true / false from reported eBay buying options; null when none were reported. */
export function bestOfferEnabledOf(options: unknown): boolean | null {
  if (!Array.isArray(options)) return null;
  return options.includes("BEST_OFFER");
}

/**
 * Plan (with a mandatory credit limit), run and match every search for one
 * pin across `adapters` (already filtered by the registry). Listings are
 * matched with matchListing v2 and de-duplicated per (source, item),
 * keeping the best match.
 */
export async function collectPinEvidence(
  pin: CataloguePin,
  adapters: readonly MarketplaceAdapter[],
  opts: CollectOptions,
  now: () => number = Date.now,
): Promise<CollectResult> {
  if (!Number.isInteger(opts?.creditLimit) || opts.creditLimit < 0) {
    throw new TypeError("collectPinEvidence: creditLimit must be a non-negative integer");
  }
  const plan = planPinSearches(pin, adapters, { creditLimit: opts.creditLimit });
  const best = new Map<string, CollectedListing>();
  let searchesRun = 0;
  let searchesFailed = 0;
  let listingsFound = 0;
  let stoppedBy: CollectResult["stoppedBy"];

  // Rows each adapter's primary searches returned; a fallback runs only after
  // they all completed with none (#1118). Undefined = no primary completed.
  const primaryRows = new Map<MarketplaceAdapter, number>();
  for (const { adapter, query, fallback } of plan.searches) {
    if (fallback && primaryRows.get(adapter) !== 0) continue;
    let res;
    try {
      res = await adapter.search(query, { pinId: opts.pinId });
      searchesRun += 1;
      if (!fallback) primaryRows.set(adapter, (primaryRows.get(adapter) ?? 0) + res.received);
    } catch (err) {
      searchesFailed += 1;
      if (err instanceof BudgetExceededError) stoppedBy = "budget";
      else if (err instanceof ProviderDisabledError) stoppedBy = "disabled";
      else if (err instanceof ProviderUnavailableError) stoppedBy = "unavailable";
      if (stoppedBy) break;
      continue;
    }
    listingsFound += res.listings.length;
    for (const listing of res.listings) {
      const match = matchListing(pin, listing.title, { mode: "v2", lang: adapter.lang });
      const key = `${listing.sourceId}|${listing.externalId}`;
      const prev = best.get(key);
      const better = !prev || (match.accepted && !prev.match.accepted) ||
        (match.accepted === prev.match.accepted && match.score > prev.match.score);
      if (better) best.set(key, { listing, market: adapter.market, evidenceType: adapter.evidenceType, match });
    }
  }

  const all = [...best.values()];
  const rejectedReasons: Record<string, number> = {};
  for (const c of all) {
    if (c.match.accepted) continue;
    const r = c.match.rejectionReason ?? "unknown";
    rejectedReasons[r] = (rejectedReasons[r] ?? 0) + 1;
  }
  // One accepted listing per seller, per source (pricing design §2.2), applied
  // AFTER matching so a seller's other pins never knock out this one. Only
  // listings carrying a sellerKey (eBay Browse with oneListingPerSeller) are affected.
  const accepted: CollectedListing[] = [];
  const bySource = new Map<string, CollectedListing[]>();
  for (const c of all) {
    if (!c.match.accepted) continue;
    const list = bySource.get(c.listing.sourceId) ?? [];
    list.push(c);
    bySource.set(c.listing.sourceId, list);
  }
  for (const list of bySource.values()) {
    const r = keepOneListingPerSeller(list, c => c.listing.sellerKey, c => c.listing.price);
    accepted.push(...r.kept);
    if (r.dropped) rejectedReasons.same_seller = (rejectedReasons.same_seller ?? 0) + r.dropped;
  }
  const seenAt = new Date(now()).toISOString();
  return {
    evidence: accepted.map(c => ({ ...toEvidence(c), seenAt: c.evidenceType === "active" ? seenAt : null })),
    accepted,
    rejected: all.filter(c => !c.match.accepted),
    plannedCredits: plan.credits,
    searchesRun,
    searchesFailed,
    listingsFound,
    rejectedReasons,
    ...(stoppedBy ? { stoppedBy } : {}),
  };
}

// ─── Stored evidence (market_listings, service role) ─────────────────────────

const SOURCE_COLUMNS = "id, market, currency, evidence_type, enabled";
const LISTING_COLUMNS = "source_id, external_id, title, price, currency, sold_date, price_kind, best_offer_accepted, match_score, last_seen_at, location_filter, item_country, price_is_converted, buying_options";
const MARKETS = new Set<string>(MARKET_PRIORITY);
const PRICE_KINDS = new Set<string>(["sold", "sold_possible_offer", "active"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const DAY_MS = 24 * 60 * 60 * 1000;

/** PostgREST `or` filter: sold within the sold window, or seen within the active window. */
export function freshnessFilter(now: number): string {
  const soldCutoff = new Date(now - VALUATION_V2_CONFIG.maxAgeDays * DAY_MS).toISOString();
  const seenCutoff = new Date(now - VALUATION_V2_CONFIG.activeMaxAgeDays * DAY_MS).toISOString();
  return `sold_date.gte.${soldCutoff},last_seen_at.gte.${seenCutoff}`;
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Accepted listing evidence for one pin from enabled sources, within the
 * freshness windows: sold in the last 365 days or seen in the last 30 days
 * (the exact rules are applied again in computeMarketValuation). Stored
 * expiry is not used: rows of a no-limit source have none (055).
 * Explicit columns only; links are never read. The title is read only to
 * build an in-memory near-duplicate key (titleKey) and is not kept. The item id
 * and region provenance (054) are read only so valuation can count one
 * transaction once and leave out rows whose region is unverified (#450).
 * Sources disabled for 'valuation' are treated like disabled sources: their
 * rows stay stored but are not read as evidence.
 */
export async function loadStoredEvidence(
  db: SupabaseClient,
  pinUuid: string,
  now: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ValuationEvidence[]> {
  if (!UUID_RE.test(pinUuid)) return [];
  const sourcesRes = await db.from("market_sources").select(SOURCE_COLUMNS);
  if (sourcesRes.error) throw new ValuationV2Error("load sources");
  const sources = new Map<string, { market: MarketCode; evidenceType: EvidenceType }>();
  for (const s of (sourcesRes.data ?? []) as Record<string, unknown>[]) {
    if (s.enabled !== true || typeof s.id !== "string" || !MARKETS.has(String(s.market))) continue;
    if (s.evidence_type !== "sold" && s.evidence_type !== "active") continue;
    if (!isSourceEnabled(s.id, "valuation", env)) continue;
    sources.set(s.id, { market: s.market as MarketCode, evidenceType: s.evidence_type });
  }
  if (sources.size === 0) return [];

  const listingsRes = await db
    .from("market_listings")
    .select(LISTING_COLUMNS)
    .eq("pin_id", pinUuid)
    .eq("accepted", true)
    .or(freshnessFilter(now));
  if (listingsRes.error) throw new ValuationV2Error("load listings");

  const out: ValuationEvidence[] = [];
  for (const r of (listingsRes.data ?? []) as Record<string, unknown>[]) {
    const src = typeof r.source_id === "string" ? sources.get(r.source_id) : undefined;
    if (!src || !PRICE_KINDS.has(String(r.price_kind)) || typeof r.currency !== "string") continue;
    out.push({
      sourceId: r.source_id as string,
      market: src.market,
      evidenceType: src.evidenceType,
      priceKind: r.price_kind as PriceKind,
      price: num(r.price),
      currency: r.currency,
      soldDate: typeof r.sold_date === "string" ? r.sold_date : null,
      bestOfferAccepted: typeof r.best_offer_accepted === "boolean" ? r.best_offer_accepted : null,
      matchScore: num(r.match_score),
      seenAt: typeof r.last_seen_at === "string" ? r.last_seen_at : null,
      externalId: typeof r.external_id === "string" ? r.external_id : null,
      locationFilter: typeof r.location_filter === "string" ? r.location_filter : null,
      itemCountry: typeof r.item_country === "string" ? r.item_country : null,
      priceIsConverted: typeof r.price_is_converted === "boolean" ? r.price_is_converted : null,
      bestOfferEnabled: bestOfferEnabledOf(r.buying_options),
      titleKey: typeof r.title === "string" ? normaliseTitleKey(r.title) : null,
    });
  }
  return out;
}

// ─── market_valuations rows ──────────────────────────────────────────────────

/** Exactly the market_valuations columns v2 writes (049). */
export interface MarketValuationRow {
  pin_id: string;
  market: MarketCode;
  currency: string;
  low: number | null;
  fair: number | null;
  high: number | null;
  sold_count: number;
  active_count: number;
  confidence_score: number;
  confidence_band: MarketValuationV2["confidence"]["band"];
  sources: Array<{ source_id: string; count: number; latest_date: string }>;
  /** Derived per-source figures (055 CHECK limits the keys). */
  source_summaries: ValuationSourceSummary[];
  /** Provenance (121). Not written when the columns don't exist yet (saveMarketValuations). */
  basis: MarketValuationV2["basis"];
  n_supporting: number;
  offer_discount: number | null;
  discount_policy: DiscountPolicy | null;
  evidence_sources: Array<{ source_id: string; marketplace: string; market: string; evidence_type: "sold" | "asking"; count: number; newest_observed_at: string | null }>;
  evidence_refreshed_at: string | null;
  method_version: string;
  calculated_at: string;
  expires_at: string;
  updated_at: string;
}

/** Exactly the market_valuation_history columns v2 writes (055). Append-only. */
export type MarketValuationHistoryRow = Omit<MarketValuationRow, "expires_at" | "updated_at">;

/** Rebuilt key by key so nothing but the 055-allowed keys can be stored. */
function toSummaryRows(list: readonly ValuationSourceSummary[]): ValuationSourceSummary[] {
  return list.map(s => ({
    source_id: s.source_id,
    provider: s.provider,
    evidence_type: s.evidence_type,
    count: s.count,
    latest_date: s.latest_date,
    median: s.median,
    ...(s.evidence_type === "active" ? { low: s.low ?? null, high: s.high ?? null } : {}),
  }));
}

export function toMarketValuationRow(pinUuid: string, v: MarketValuationV2, calculatedAt: number): MarketValuationRow {
  const at = new Date(calculatedAt).toISOString();
  return {
    pin_id: pinUuid,
    market: v.market,
    currency: v.currency,
    low: v.low,
    fair: v.fair,
    high: v.high,
    sold_count: v.soldCount,
    active_count: v.activeCount,
    confidence_score: v.confidence.score,
    confidence_band: v.confidence.band,
    // Rebuilt key by key: 049's CHECK allows only these three keys.
    sources: v.sources.map(s => ({ source_id: s.source_id, count: s.count, latest_date: s.latest_date })),
    source_summaries: toSummaryRows(v.sourceSummaries),
    basis: v.basis,
    n_supporting: v.nSupporting,
    offer_discount: v.offerDiscount,
    discount_policy: v.discountPolicy,
    // Rebuilt key by key: 121's CHECK allows only these keys.
    evidence_sources: v.evidenceSources.map(e => ({
      source_id: e.sourceId,
      marketplace: e.marketplace,
      market: e.market,
      evidence_type: e.evidenceType,
      count: e.count,
      newest_observed_at: e.newestObservedAt,
    })),
    evidence_refreshed_at: v.evidenceRefreshedAt,
    method_version: v.methodVersion,
    calculated_at: at,
    expires_at: new Date(calculatedAt + VALUATION_V2_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString(),
    updated_at: at,
  };
}

export function toHistoryRow(row: MarketValuationRow): MarketValuationHistoryRow {
  return {
    pin_id: row.pin_id,
    market: row.market,
    currency: row.currency,
    low: row.low,
    fair: row.fair,
    high: row.high,
    sold_count: row.sold_count,
    active_count: row.active_count,
    confidence_score: row.confidence_score,
    confidence_band: row.confidence_band,
    sources: row.sources,
    source_summaries: row.source_summaries,
    basis: row.basis,
    n_supporting: row.n_supporting,
    offer_discount: row.offer_discount,
    discount_policy: row.discount_policy,
    evidence_sources: row.evidence_sources,
    evidence_refreshed_at: row.evidence_refreshed_at,
    method_version: row.method_version,
    calculated_at: row.calculated_at,
  };
}

/** The 121 provenance columns, so they can be left out before 121 is applied. */
export const PROVENANCE_COLUMNS = ["basis", "n_supporting", "offer_discount", "discount_policy", "evidence_sources", "evidence_refreshed_at"] as const;

/** A row without the 121 columns (the shape 049/055 accept). */
export function withoutProvenance<T extends object>(row: T): Omit<T, (typeof PROVENANCE_COLUMNS)[number]> {
  const out = { ...row } as Record<string, unknown>;
  for (const c of PROVENANCE_COLUMNS) delete out[c];
  return out as Omit<T, (typeof PROVENANCE_COLUMNS)[number]>;
}

/** PostgREST / Postgres "column does not exist" (before 121 is applied). */
export function isMissingColumnError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === "42703" || code === "PGRST204";
}

/**
 * Save one recalculation: the ONLY place market_valuations is written (a
 * source-scan test enforces this). First, for every pin in `rows`, a current
 * value built from a valuation-disabled source is made sure to have its own
 * history row (preserveDisabledSourceValuations; no reads when no source is
 * disabled). Then one history row per market is appended, then the current
 * rows are upserted. History first, so a current value always has its
 * history row; if the upsert then fails, history simply holds one more
 * calculation than market_valuations shows. Any failure before the upsert
 * throws and nothing is overwritten.
 */
export async function saveMarketValuations(
  db: SupabaseClient,
  rows: MarketValuationRow[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  if (rows.length === 0) return;
  for (const pinUuid of new Set(rows.map(r => r.pin_id))) await preserveDisabledSourceValuations(db, pinUuid, env);
  // Provenance columns (121) are written when they exist; before 121 is
  // applied the same rows are saved without them (nothing else changes).
  let history = await db.from("market_valuation_history").insert(rows.map(toHistoryRow));
  if (history.error && isMissingColumnError(history.error)) {
    history = await db.from("market_valuation_history").insert(rows.map(r => withoutProvenance(toHistoryRow(r))));
  }
  if (history.error) throw new ValuationV2Error("save valuation history");
  let saved = await db.from("market_valuations").upsert(rows, { onConflict: "pin_id,market" });
  if (saved.error && isMissingColumnError(saved.error)) {
    saved = await db.from("market_valuations").upsert(rows.map(withoutProvenance), { onConflict: "pin_id,market" });
  }
  if (saved.error) throw new ValuationV2Error("save valuations");
}

/** Source ids a stored valuation row records (sources and source_summaries). */
export function recordedSourceIds(row: { sources?: unknown; source_summaries?: unknown }): string[] {
  const ids = new Set<string>();
  for (const list of [row.sources, row.source_summaries]) {
    if (!Array.isArray(list)) continue;
    for (const e of list) {
      const id = (e as { source_id?: unknown } | null)?.source_id;
      if (typeof id === "string" && id) ids.add(id);
    }
  }
  return [...ids];
}

/** True when a stored row records a source that is disabled for 'valuation'. */
export function usesValuationDisabledSource(row: { sources?: unknown; source_summaries?: unknown }, env: NodeJS.ProcessEnv = process.env): boolean {
  return recordedSourceIds(row).some(id => !isSourceEnabled(id, "valuation", env));
}

const CURRENT_COLUMNS = "pin_id, market, currency, low, fair, high, sold_count, active_count, confidence_score, confidence_band, sources, source_summaries, method_version, calculated_at, expires_at, updated_at";

/**
 * Before a recompute replaces this pin's current values: any current value
 * whose recorded sources include a valuation-disabled source is made sure to
 * have its own row in market_valuation_history (same market and
 * calculated_at). Since 055 every save appends history first, so this
 * normally writes nothing; it copies a row only when its history is missing
 * (e.g. calculated before 055). Append-only: it never updates or deletes.
 * Does nothing (no reads) when no source is disabled for valuation.
 * Returns how many rows it copied. Throws, so the recompute stops and
 * overwrites nothing, if it can't confirm or copy.
 */
export async function preserveDisabledSourceValuations(
  db: SupabaseClient,
  pinUuid: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  if (sourceControlsSummary(env).valuation.disabled.length === 0) return 0;
  const current = await db.from("market_valuations").select(CURRENT_COLUMNS).eq("pin_id", pinUuid);
  if (current.error) throw new ValuationV2Error("read current valuations");
  const affected = ((current.data ?? []) as unknown as MarketValuationRow[]).filter(r => usesValuationDisabledSource(r, env));
  if (affected.length === 0) return 0;
  const history = await db.from("market_valuation_history").select("market, calculated_at").eq("pin_id", pinUuid);
  if (history.error) throw new ValuationV2Error("read valuation history");
  const kept = new Set(
    ((history.data ?? []) as Array<{ market?: unknown; calculated_at?: unknown }>)
      .map(h => `${String(h.market)}|${Date.parse(String(h.calculated_at))}`),
  );
  const missing = affected.filter(r => !kept.has(`${r.market}|${Date.parse(String(r.calculated_at))}`));
  if (missing.length === 0) return 0;
  const copied = await db.from("market_valuation_history").insert(missing.map(toHistoryRow));
  if (copied.error) throw new ValuationV2Error("preserve previous valuation");
  return missing.length;
}

export type RevalueResult =
  | { status: "disabled" }
  | { status: "saved"; valuations: MarketValuationV2[] };

/**
 * Recompute and save one pin's v2 valuations from stored evidence. Makes no
 * provider calls. Every market (UK, FR, US) gets a row, so a market whose
 * evidence has expired is overwritten as "insufficient" rather than left stale.
 */
export async function revaluePinFromStoredEvidence(
  db: SupabaseClient,
  pinUuid: string,
  opts: { now?: number; env?: NodeJS.ProcessEnv } = {},
): Promise<RevalueResult> {
  if (!valuationV2Enabled(opts.env)) return { status: "disabled" };
  if (!UUID_RE.test(pinUuid)) throw new ValuationV2Error("pin id");
  const now = opts.now ?? Date.now();
  const env = opts.env ?? process.env;
  const evidence = await loadStoredEvidence(db, pinUuid, now, env);
  const valuations = computePinValuations(evidence, { now, env });
  await saveMarketValuations(db, valuations.map(v => toMarketValuationRow(pinUuid, v, now)), env);
  return { status: "saved", valuations };
}
