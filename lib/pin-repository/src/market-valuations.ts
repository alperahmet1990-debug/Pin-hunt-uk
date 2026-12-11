/**
 * Read access to market_valuations (migration 049, #404): one derived
 * Low/Fair/High row per (pin, market), readable by signed-in users.
 *
 * Only derived values are exposed. Raw listing evidence (market_listings),
 * provider usage and budgets are service-role only and have no client reads.
 * Values here are never written into pins.estimated_value_gbp or
 * user_pins.current_value_gbp.
 */
/**
 * The slice of a Supabase client this module uses. Structural, so a client
 * from any supabase-js version (app or API server) can be passed.
 */
export interface MarketValuationsClient {
  from(table: 'market_valuations'): {
    select(columns: string): {
      eq(column: 'pin_id', value: string): PromiseLike<{ data: unknown; error: unknown }>;
    };
  };
}

export type MarketCode = 'UK' | 'US' | 'FR';
export type MarketConfidenceBand = 'insufficient' | 'low' | 'medium' | 'high';

export interface MarketValuationSource {
  /** market_sources.id, e.g. "soldgraph:ebay_gb_sold". */
  sourceId: string;
  count: number;
  latestDate?: string;
}

/**
 * Derived per-source figures (migration 055, #446). One entry per source id:
 * sources are never merged. Sold sources carry latestDate and median; active
 * (asking-price) sources also low and high. No listing detail.
 */
export interface MarketValuationSourceSummary {
  sourceId: string;
  provider: string;
  evidenceType: 'sold' | 'active';
  count: number;
  latestDate?: string;
  median?: number;
  low?: number;
  high?: number;
}

/** Valuation basis (121): sold, legacy blend, asking estimate / indicative, none. */
export type MarketValuationBasis = 'sold' | 'listings' | 'asking_estimate' | 'asking_indicative' | 'none';
export type MarketDiscountPolicy = 'all' | 'best_offer_only';

/** One provenance entry (121): which source, marketplace and market, sold or asking, how many, how fresh. */
export interface MarketEvidenceSource {
  sourceId: string;
  marketplace: string;
  market: MarketCode;
  evidenceType: 'sold' | 'asking';
  count: number;
  newestObservedAt?: string;
}

export interface MarketValuation {
  /** pins.id (internal UUID). */
  pinId: string;
  market: MarketCode;
  currency: string;
  low?: number;
  fair?: number;
  high?: number;
  soldCount: number;
  activeCount: number;
  /** 0–100. */
  confidenceScore: number;
  confidenceBand: MarketConfidenceBand;
  sources: MarketValuationSource[];
  /** Present only when read with `withSummaries` (055 applied). */
  sourceSummaries?: MarketValuationSourceSummary[];
  /** Provenance (121); present only when read with `withProvenance` and the columns exist. */
  basis?: MarketValuationBasis;
  nSupporting?: number;
  offerDiscount?: number;
  discountPolicy?: MarketDiscountPolicy;
  evidenceSources?: MarketEvidenceSource[];
  evidenceRefreshedAt?: string;
  methodVersion: string;
  calculatedAt: string;
  expiresAt: string;
}

/** Explicit column list: never select('*') from market tables. */
export const MARKET_VALUATION_COLUMNS =
  'pin_id, market, currency, low, fair, high, sold_count, active_count, confidence_score, confidence_band, sources, method_version, calculated_at, expires_at';

/** MARKET_VALUATION_COLUMNS plus the 055 per-source summaries. */
export const MARKET_VALUATION_COLUMNS_WITH_SUMMARIES = `${MARKET_VALUATION_COLUMNS}, source_summaries`;

/** Plus the 121 provenance columns. */
export const MARKET_VALUATION_COLUMNS_WITH_PROVENANCE =
  `${MARKET_VALUATION_COLUMNS_WITH_SUMMARIES}, basis, n_supporting, offer_discount, discount_policy, evidence_sources, evidence_refreshed_at`;

const BASES: readonly MarketValuationBasis[] = ['sold', 'listings', 'asking_estimate', 'asking_indicative', 'none'];

const MARKETS: readonly MarketCode[] = ['UK', 'US', 'FR'];
const BANDS: readonly MarketConfidenceBand[] = ['insufficient', 'low', 'medium', 'high'];

function num(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function mapSources(v: unknown): MarketValuationSource[] {
  if (!Array.isArray(v)) return [];
  const out: MarketValuationSource[] = [];
  for (const s of v) {
    if (typeof s !== 'object' || s === null) continue;
    const o = s as Record<string, unknown>;
    if (typeof o.source_id !== 'string') continue;
    out.push({
      sourceId: o.source_id,
      count: num(o.count) ?? 0,
      ...(typeof o.latest_date === 'string' ? { latestDate: o.latest_date } : {}),
    });
  }
  return out;
}

function mapSourceSummaries(v: unknown): MarketValuationSourceSummary[] {
  if (!Array.isArray(v)) return [];
  const out: MarketValuationSourceSummary[] = [];
  for (const s of v) {
    if (typeof s !== 'object' || s === null) continue;
    const o = s as Record<string, unknown>;
    if (typeof o.source_id !== 'string' || typeof o.provider !== 'string') continue;
    if (o.evidence_type !== 'sold' && o.evidence_type !== 'active') continue;
    const median = num(o.median);
    const low = num(o.low);
    const high = num(o.high);
    out.push({
      sourceId: o.source_id,
      provider: o.provider,
      evidenceType: o.evidence_type,
      count: num(o.count) ?? 0,
      ...(typeof o.latest_date === 'string' ? { latestDate: o.latest_date } : {}),
      ...(median !== undefined ? { median } : {}),
      ...(o.evidence_type === 'active' && low !== undefined ? { low } : {}),
      ...(o.evidence_type === 'active' && high !== undefined ? { high } : {}),
    });
  }
  return out;
}

function mapEvidenceSources(v: unknown): MarketEvidenceSource[] {
  if (!Array.isArray(v)) return [];
  const out: MarketEvidenceSource[] = [];
  for (const s of v) {
    if (typeof s !== 'object' || s === null) continue;
    const o = s as Record<string, unknown>;
    if (typeof o.source_id !== 'string' || typeof o.marketplace !== 'string') continue;
    if (o.evidence_type !== 'sold' && o.evidence_type !== 'asking') continue;
    if (!MARKETS.includes(o.market as MarketCode)) continue;
    out.push({
      sourceId: o.source_id,
      marketplace: o.marketplace,
      market: o.market as MarketCode,
      evidenceType: o.evidence_type,
      count: num(o.count) ?? 0,
      ...(typeof o.newest_observed_at === 'string' ? { newestObservedAt: o.newest_observed_at } : {}),
    });
  }
  return out;
}

/** The 121 fields of a row, only those present. */
function mapProvenance(row: Record<string, unknown>): Partial<MarketValuation> {
  const out: Partial<MarketValuation> = {};
  if (BASES.includes(row.basis as MarketValuationBasis)) out.basis = row.basis as MarketValuationBasis;
  const n = num(row.n_supporting);
  if (n !== undefined) out.nSupporting = n;
  const d = num(row.offer_discount);
  if (d !== undefined) out.offerDiscount = d;
  if (row.discount_policy === 'all' || row.discount_policy === 'best_offer_only') out.discountPolicy = row.discount_policy;
  if (Array.isArray(row.evidence_sources)) out.evidenceSources = mapEvidenceSources(row.evidence_sources);
  if (typeof row.evidence_refreshed_at === 'string') out.evidenceRefreshedAt = row.evidence_refreshed_at;
  return out;
}

/** Maps one market_valuations row; returns null for a row with an unknown market or band. */
export function mapMarketValuationRow(row: Record<string, unknown>): MarketValuation | null {
  const market = row.market as MarketCode;
  const band = row.confidence_band as MarketConfidenceBand;
  if (!MARKETS.includes(market) || !BANDS.includes(band)) return null;
  if (typeof row.pin_id !== 'string' || typeof row.currency !== 'string') return null;
  const low = num(row.low);
  const fair = num(row.fair);
  const high = num(row.high);
  return {
    pinId: row.pin_id,
    market,
    currency: row.currency,
    ...(low !== undefined ? { low } : {}),
    ...(fair !== undefined ? { fair } : {}),
    ...(high !== undefined ? { high } : {}),
    soldCount: num(row.sold_count) ?? 0,
    activeCount: num(row.active_count) ?? 0,
    confidenceScore: num(row.confidence_score) ?? 0,
    confidenceBand: band,
    sources: mapSources(row.sources),
    ...(Array.isArray(row.source_summaries) ? { sourceSummaries: mapSourceSummaries(row.source_summaries) } : {}),
    ...mapProvenance(row),
    methodVersion: String(row.method_version ?? ''),
    calculatedAt: String(row.calculated_at ?? ''),
    expiresAt: String(row.expires_at ?? ''),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Valuations for one pin (by pins.id), UK first, then FR, then US.
 * Returns [] for a non-UUID id and when the table does not exist yet
 * (migration 049 not applied: PostgREST 42P01 / PGRST205). Other errors throw.
 * `withSummaries` also reads source_summaries (055); if that column does not
 * exist yet (42703), it reads again without it. `withProvenance` also
 * reads the 121 columns (and implies withSummaries); before 121 is applied
 * it falls back the same way, so the result is backwards-compatible.
 */
export async function getMarketValuations(
  client: MarketValuationsClient,
  pinId: string,
  opts: { withSummaries?: boolean; withProvenance?: boolean } = {},
): Promise<MarketValuation[]> {
  if (!UUID_RE.test(pinId)) return [];
  const read = (columns: string) => client.from('market_valuations').select(columns).eq('pin_id', pinId);
  const chain = [
    ...(opts.withProvenance ? [MARKET_VALUATION_COLUMNS_WITH_PROVENANCE] : []),
    ...(opts.withSummaries || opts.withProvenance ? [MARKET_VALUATION_COLUMNS_WITH_SUMMARIES] : []),
    MARKET_VALUATION_COLUMNS,
  ];
  let { data, error } = await read(chain[0]);
  for (let i = 1; i < chain.length && error && (error as { code?: string }).code === '42703'; i++) {
    ({ data, error } = await read(chain[i]));
  }
  if (error) {
    const code = (error as { code?: string }).code;
    if (code === '42P01' || code === 'PGRST205') return [];
    throw new Error('Could not load market valuations');
  }
  const order: Record<MarketCode, number> = { UK: 0, FR: 1, US: 2 };
  return ((data ?? []) as Record<string, unknown>[])
    .map(mapMarketValuationRow)
    .filter((v): v is MarketValuation => v !== null)
    .sort((a, b) => order[a.market] - order[b.market]);
}
