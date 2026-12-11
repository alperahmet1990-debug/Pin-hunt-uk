/**
 * Valuation v2 read route (SG-05, #408).
 *
 * GET /api/pins/:pinId/market-valuations
 *   Signed-in users only. Behind MARKET_VALUATION_V2_ENABLED (404 when off).
 *   :pinId is the public pinhunt id, as in the v1 market-value routes.
 *   Returns the stored per-market v2 values (UK, FR, US), confidence,
 *   attribution and method version. Read-only: no route can start a paid
 *   refresh; refreshes run only from the maintainer's SG-06 script.
 *
 * Reads use a client scoped to the caller's own token, so RLS applies
 * (market_valuations is signed-in read; pins are read as the caller sees
 * them). The response is built field by field from a whitelist: derived
 * values and source ids, counts and latest dates only. No listing titles,
 * links, images, sellers or prices of individual listings.
 *
 * Publication (SG-12, #446; docs/market-data/RIGHTS.md §3):
 *   - only markets in MARKET_VALUATION_PUBLISHED_MARKETS are returned
 *     (default: none);
 *   - only values built from region-verified evidence (054, #450) are
 *     returned: rows from an older method version are left out;
 *   - values whose recorded sources include one disabled for 'valuation'
 *     (MARKET_SOURCES_DISABLED_VALUATION, RIGHTS.md §3a) are left out;
 *   - each value carries per-source summaries (count, latest date, median,
 *     asking range), one per source id. Derived figures only;
 *   - provenance (migration 121, backwards-compatible: absent fields are
 *     derived or null): the stored `basis` (sold | listings | asking_estimate
 *     | asking_indicative | none; older rows: from the counts), nSupporting,
 *     offerDiscount, discountPolicy, evidenceSources, evidenceRefreshedAt,
 *     and a confidenceLabel that keeps asking labels apart from sold bands;
 *   - asking-based values (asking_estimate / asking_indicative) are returned
 *     only for markets in MARKET_ASKING_ESTIMATE_MARKETS (default none) and
 *     only when every source behind them may be displayed
 *     (active-sources.ts `sourceAllowed(id, "display")`); the sold
 *     minimum-band rule doesn't apply to them (their bands are a separate
 *     scale). Sold values are unchanged.
 * Comparable listings are a separate endpoint behind its own flag
 * (market-comps.ts); nothing here returns listing rows or links.
 *
 * POST /api/pins/sold-values (#915)
 *   Body { pinIds: string[] (1–100 public ids), market: "UK" | "US" }.
 *   One batched read for a list of pin tiles: per pin, the published sold
 *   value for that market (fair, currency, sold count), or nothing. Same
 *   rules as above: v2 flag, published markets, region-verified methods;
 *   only values with sold evidence. Responds { market, values: { [id]: … } }.
 *   429 after SOLD_VALUES_PER_MINUTE requests a minute from one user.
 *
 * The v1 routes in market-value.ts are unchanged.
 *
 * GET /api/pins/:pinId/asking-prices (LW-P03, #912)
 *   Signed-in users only. The current eBay asking-price range per market
 *   (UK in GBP, US in USD, never converted), only where there are 4 or more
 *   current listings: { pinId, asking: [{ kind: "asking", market, currency,
 *   sourceId, sourceIds, sources: [{ sourceId, marketplace, label ("Listed
 *   on eBay UK"), count }], low, median, high, count, latestSeenDate }] }. A
 *   separate route so asking figures can never be read as a sold value; not
 *   behind the v2 flag or the published-markets list, which stay rules for
 *   sold values. Reads stored rows with the service role (market_listings
 *   has no client grants) after the pin is resolved as the caller sees it;
 *   only derived figures and source labels leave, plus, only when
 *   MARKET_COMPS_PUBLIC_ENABLED is exactly "true" (the public raw-listing
 *   flag, RIGHTS.md §2/§3), `listings`: price, currency, last seen date,
 *   source label and a link to the original listing on the marketplace's
 *   own website.
 *   Pending licence clarification (RIGHTS.md §3a): off unless
 *   MARKET_ASKING_RANGE_ENABLED is exactly "true". Off answers 200
 *   { pinId, asking: [] } without reading anything, which the app treats as
 *   "no range" (no error, and no fallback to the v1 eBay estimate). On, only
 *   sources enabled for 'display' (MARKET_SOURCES_DISABLED_DISPLAY) count.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  getMarketValuations,
  mapMarketValuationRow,
  MARKET_VALUATION_COLUMNS,
  type MarketCode,
  type MarketValuation,
  type MarketValuationSourceSummary,
  type MarketValuationsClient,
  type MarketDiscountPolicy,
} from "@workspace/pin-repository";
import { askingEstimateMarkets, sourceLabel } from "../services/market/asking-config";
import { sourceAllowed } from "../services/market/active-sources";
import { formatEstimate } from "../services/market/rounding";
import { valuationV2Enabled } from "../services/market/valuation-v2-service";
import { VALUATION_BASES, basisForCounts, primaryMarket, providerOf, type ValuationBasis } from "../services/market/valuation-v2";
import { builtFromValuationEnabledSources, isRegionVerifiedMethod, meetsMinBand, publishedMarkets } from "../services/market/publication";
import { askingEstimatesForPin, askingRangeEnabled, askingRangesForPin } from "../services/market/asking";
import { createRateLimiter, type RateLimiter } from "../services/market/price-request/rate-limit";

const router: IRouter = Router();

export const PIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SOURCE_ID_RE = /^[a-z0-9_]+:[a-z0-9_]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}/;

export interface AuthedRequest extends Request {
  supabaseToken?: string;
  /** The signed-in user's id (auth.users.id), set by requireUser. */
  userId?: string;
}

/** Require a valid signed-in Supabase user (Bearer token). */
export async function requireUser(req: AuthedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization ?? "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  if (!token) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  try {
    const client = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);
    const { data: { user }, error } = await client.auth.getUser(token);
    if (error || !user) {
      res.status(401).json({ error: "Invalid or expired session" });
      return;
    }
    req.supabaseToken = token;
    req.userId = user.id;
    next();
  } catch {
    res.status(401).json({ error: "Authentication failed" });
  }
}

/** A client that acts as the caller, so RLS decides what is visible. */
export function userClient(token: string): SupabaseClient {
  return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** One source's derived figures. Sold and asking-price sources have different shapes. */
export type SourceSummaryResponse =
  | { sourceId: string; provider: string; evidenceType: "sold"; count: number; latestSoldDate: string | null; median: number | null }
  | {
      sourceId: string;
      provider: string;
      evidenceType: "active";
      count: number;
      latestSeenDate: string | null;
      low: number | null;
      high: number | null;
      median: number | null;
    };

export interface MarketValuationResponseItem {
  market: MarketCode;
  currency: string;
  basis: ValuationBasis;
  low: number | null;
  fair: number | null;
  high: number | null;
  soldCount: number;
  activeCount: number;
  confidence: { score: number; band: string };
  sources: Array<{ sourceId: string; count: number; latestDate: string | null }>;
  sourceSummaries: SourceSummaryResponse[];
  /** "sold_high" | "sold_medium" | "sold_low" | "listings_low" | "asking_estimated" | "asking_indicative" | "insufficient". */
  confidenceLabel: ConfidenceLabel;
  nSupporting: number | null;
  offerDiscount: number | null;
  discountPolicy: MarketDiscountPolicy | null;
  /** Per source, with its collector-facing label ("Listed on eBay UK", "Sold on eBay US"). Derived: not gated by the raw-listing flag. */
  evidenceSources: Array<{ sourceId: string; marketplace: string; market: MarketCode; evidenceType: "sold" | "asking"; count: number; newestObservedAt: string | null; label: string }>;
  evidenceRefreshedAt: string | null;
  /** asking_estimate only: the rounded "~£20" form of fair (shared rounding policy). */
  fairDisplay: string | null;
  methodVersion: string;
  calculatedAt: string;
  stale: boolean;
}

export type ConfidenceLabel =
  | "sold_high" | "sold_medium" | "sold_low" | "listings_low" | "asking_estimated" | "asking_indicative" | "insufficient";

/** A label per basis, so an asking estimate is never read as a sold confidence band. */
export function confidenceLabel(basis: ValuationBasis, band: string): ConfidenceLabel {
  if (basis === "asking_estimate") return "asking_estimated";
  if (basis === "asking_indicative") return "asking_indicative";
  if (basis === "none" || band === "insufficient") return "insufficient";
  if (basis === "listings") return "listings_low";
  return band === "high" ? "sold_high" : band === "medium" ? "sold_medium" : "sold_low";
}

/** The stored basis when it is a known value (121), else the one the counts imply (older rows). */
export function basisOf(v: Pick<MarketValuation, "basis" | "soldCount" | "activeCount">): ValuationBasis {
  return v.basis && (VALUATION_BASES as readonly string[]).includes(v.basis) ? v.basis : basisForCounts(v.soldCount, v.activeCount);
}

export const isAskingBasis = (b: ValuationBasis) => b === "asking_estimate" || b === "asking_indicative";

/**
 * Asking-based values: only for markets in MARKET_ASKING_ESTIMATE_MARKETS and
 * only when every recorded source may be displayed. Others: true.
 */
export function askingValuePublishable(v: MarketValuation, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!isAskingBasis(basisOf(v))) return true;
  if (!askingEstimateMarkets(env).has(v.market)) return false;
  const ids = [...v.sources.map(s => s.sourceId), ...(v.evidenceSources ?? []).map(s => s.sourceId)];
  return ids.length > 0 && ids.every(id => sourceAllowed(id, "display", env));
}

const dateOrNull = (d: string | undefined) => (d && DATE_RE.test(d) ? d.slice(0, 10) : null);

/**
 * Whitelist mapping of per-source summaries. One entry per source id, never
 * merged; the provider must match the source id's own prefix.
 */
export function toSourceSummaries(list: readonly MarketValuationSourceSummary[] | undefined): SourceSummaryResponse[] {
  const out: SourceSummaryResponse[] = [];
  const seen = new Set<string>();
  for (const s of list ?? []) {
    if (!SOURCE_ID_RE.test(s.sourceId) || s.provider !== providerOf(s.sourceId) || seen.has(s.sourceId)) continue;
    seen.add(s.sourceId);
    const base = { sourceId: s.sourceId, provider: s.provider, count: s.count, median: s.median ?? null };
    if (s.evidenceType === "sold") {
      out.push({ ...base, evidenceType: "sold", latestSoldDate: dateOrNull(s.latestDate) });
    } else if (s.evidenceType === "active") {
      out.push({ ...base, evidenceType: "active", latestSeenDate: dateOrNull(s.latestDate), low: s.low ?? null, high: s.high ?? null });
    }
  }
  return out;
}

/** Whitelist mapping: only these fields ever leave the server. */
export function toResponseItem(v: MarketValuation, now: number): MarketValuationResponseItem {
  const expires = Date.parse(v.expiresAt);
  return {
    market: v.market,
    currency: v.currency,
    basis: basisOf(v),
    low: v.low ?? null,
    fair: v.fair ?? null,
    high: v.high ?? null,
    soldCount: v.soldCount,
    activeCount: v.activeCount,
    confidence: { score: v.confidenceScore, band: v.confidenceBand },
    sources: v.sources
      .filter(s => SOURCE_ID_RE.test(s.sourceId))
      .map(s => ({
        sourceId: s.sourceId,
        count: s.count,
        latestDate: dateOrNull(s.latestDate),
      })),
    sourceSummaries: toSourceSummaries(v.sourceSummaries),
    confidenceLabel: confidenceLabel(basisOf(v), v.confidenceBand),
    nSupporting: v.nSupporting ?? null,
    offerDiscount: v.offerDiscount ?? null,
    discountPolicy: v.discountPolicy ?? null,
    evidenceSources: (v.evidenceSources ?? [])
      .filter(e => SOURCE_ID_RE.test(e.sourceId))
      .map(e => ({ sourceId: e.sourceId, marketplace: e.marketplace, market: e.market, evidenceType: e.evidenceType, count: e.count, newestObservedAt: dateOrNull(e.newestObservedAt), label: sourceLabel(e.marketplace, e.market, e.evidenceType) })),
    evidenceRefreshedAt: v.evidenceRefreshedAt && !Number.isNaN(Date.parse(v.evidenceRefreshedAt)) ? new Date(Date.parse(v.evidenceRefreshedAt)).toISOString() : null,
    fairDisplay: basisOf(v) === "asking_estimate" && v.fair != null ? formatEstimate(v.fair, v.currency) : null,
    methodVersion: v.methodVersion,
    calculatedAt: v.calculatedAt,
    stale: Number.isNaN(expires) || expires < now,
  };
}

router.get("/pins/:pinId/market-valuations", requireUser, async (req: AuthedRequest, res) => {
  if (!valuationV2Enabled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const pinhuntId = String(req.params.pinId);
  if (!PIN_ID_RE.test(pinhuntId)) {
    res.status(404).json({ error: "Pin not found" });
    return;
  }
  try {
    const db = userClient(req.supabaseToken!);
    const { data: pin, error: pinErr } = await db
      .from("pins")
      .select("id")
      .eq("pinhunt_id", pinhuntId)
      .maybeSingle();
    if (pinErr) throw new Error("pin lookup failed");
    if (!pin?.id) {
      res.status(404).json({ error: "Pin not found" });
      return;
    }
    const rows = await getMarketValuations(db as unknown as MarketValuationsClient, String(pin.id), { withSummaries: true, withProvenance: true });
    const now = Date.now();
    const published = new Set<string>(publishedMarkets());
    const valuations = rows
      .filter(v => published.has(v.market) && isRegionVerifiedMethod(v.methodVersion)
        && (isAskingBasis(basisOf(v)) ? askingValuePublishable(v) : meetsMinBand(v.confidenceBand))
        && builtFromValuationEnabledSources(v))
      .map(v => toResponseItem(v, now));
    res.json({ pinId: pinhuntId, primaryMarket: primaryMarket(valuations), valuations });
  } catch (err) {
    req.log.error({ err: err instanceof Error ? err.message : "unknown" }, "market-valuations read failed");
    res.status(500).json({ error: "Failed to load market valuations" });
  }
});

export const SOLD_VALUES_MAX_PINS = 100;
/** Per user: a list screen asks once per 100 pins, so this leaves plenty for normal browsing. */
export const SOLD_VALUES_PER_MINUTE = 60;
let soldValuesLimit: RateLimiter = createRateLimiter(SOLD_VALUES_PER_MINUTE, 60_000);

/** Tests: start the per-user limit afresh. */
export function resetSoldValuesLimitForTests() {
  soldValuesLimit = createRateLimiter(SOLD_VALUES_PER_MINUTE, 60_000);
}

export interface TileSoldValue { currency: string; fair: number; soldCount: number }

router.post("/pins/sold-values", requireUser, async (req: AuthedRequest, res) => {
  if (!valuationV2Enabled()) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  if (!soldValuesLimit.take(req.userId ?? "")) {
    res.status(429).json({ error: "too_many_requests" });
    return;
  }
  const body = (req.body ?? {}) as { pinIds?: unknown; market?: unknown };
  const market = body.market;
  if (market !== "UK" && market !== "US") {
    res.status(400).json({ error: "market must be UK or US" });
    return;
  }
  if (!Array.isArray(body.pinIds) || body.pinIds.length === 0 || body.pinIds.length > SOLD_VALUES_MAX_PINS
    || !body.pinIds.every(id => typeof id === "string" && PIN_ID_RE.test(id))) {
    res.status(400).json({ error: `pinIds must be 1–${SOLD_VALUES_MAX_PINS} pin ids` });
    return;
  }
  const ids = [...new Set(body.pinIds as string[])];
  const values: Record<string, TileSoldValue> = {};
  if (!publishedMarkets().includes(market)) {
    res.json({ market, values });
    return;
  }
  try {
    const db = userClient(req.supabaseToken!);
    const { data: pins, error: pinErr } = await db.from("pins").select("id, pinhunt_id").in("pinhunt_id", ids);
    if (pinErr) throw new Error("pin lookup failed");
    const publicId = new Map<string, string>();
    for (const p of (pins ?? []) as Array<{ id: string; pinhunt_id: string }>) publicId.set(String(p.id), String(p.pinhunt_id));
    if (publicId.size > 0) {
      const { data: rows, error } = await db
        .from("market_valuations")
        .select(MARKET_VALUATION_COLUMNS)
        .in("pin_id", [...publicId.keys()])
        .eq("market", market);
      if (error) {
        const code = (error as { code?: string }).code;
        if (code !== "42P01" && code !== "PGRST205") throw new Error("valuations read failed");
      }
      for (const row of (rows ?? []) as unknown as Record<string, unknown>[]) {
        const v = mapMarketValuationRow(row);
        const id = v && publicId.get(v.pinId);
        if (!v || !id || v.market !== market || !isRegionVerifiedMethod(v.methodVersion) || !meetsMinBand(v.confidenceBand)) continue;
        if (!builtFromValuationEnabledSources(v)) continue;
        if (v.soldCount <= 0 || v.fair == null || !(v.fair > 0)) continue;
        values[id] = { currency: v.currency, fair: v.fair, soldCount: v.soldCount };
      }
    }
    res.json({ market, values });
  } catch (err) {
    req.log.error({ err: err instanceof Error ? err.message : "unknown" }, "sold-values read failed");
    res.status(500).json({ error: "Failed to load sold values" });
  }
});

let askingDb: SupabaseClient | null = null;
function askingServiceClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  askingDb ??= createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return askingDb;
}

router.get("/pins/:pinId/asking-prices", requireUser, async (req: AuthedRequest, res) => {
  const pinhuntId = String(req.params.pinId);
  if (!PIN_ID_RE.test(pinhuntId)) {
    res.status(404).json({ error: "Pin not found" });
    return;
  }
  // Flag off: an empty answer, not an error. The app then shows no asking
  // row and doesn't fall back to the older v1 estimate (useAskingPrices).
  if (!askingRangeEnabled()) {
    res.json({ pinId: pinhuntId, asking: [] });
    return;
  }
  const service = askingServiceClient();
  if (!service) {
    res.status(503).json({ error: "Asking prices are unavailable right now." });
    return;
  }
  try {
    // The pin as the caller sees it (RLS): unpublished pins stay hidden.
    const { data: pin, error: pinErr } = await userClient(req.supabaseToken!)
      .from("pins").select("id").eq("pinhunt_id", pinhuntId).maybeSingle();
    if (pinErr) throw new Error("pin lookup failed");
    if (!pin?.id) {
      res.status(404).json({ error: "Pin not found" });
      return;
    }
    // `estimates` (asking estimate per market, any number of listings) only
    // for markets in MARKET_ASKING_ESTIMATE_MARKETS; absent (no read) by default.
    const asking = await askingRangesForPin(service, String(pin.id));
    const body: Record<string, unknown> = { pinId: pinhuntId, asking };
    if (askingEstimateMarkets().size > 0) body.estimates = await askingEstimatesForPin(service, String(pin.id));
    res.json(body);
  } catch (err) {
    req.log.error({ err: err instanceof Error ? err.message : "unknown" }, "asking-prices read failed");
    res.status(500).json({ error: "Failed to load asking prices" });
  }
});

/** Tests: forget the cached service client. */
export function resetAskingClientForTests() {
  askingDb = null;
}

export default router;
