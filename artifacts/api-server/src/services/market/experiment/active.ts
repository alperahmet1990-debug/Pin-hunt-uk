/**
 * Active-listing valuation experiment (offer-adjusted asking estimate).
 * Pure: planning, the run gate, Browse item sanitising and mapping, the
 * estimators and the comparison with the Soldgraph experiment's sold truth.
 * No I/O, no network. The gated runner is active-run.ts; the commands are
 * `active-plan`, `active-run`, `active-analyse` in
 * scripts/valuation-experiment/experiment.mjs. Assessment and rationale:
 * docs/launch-audit/19g-active-listing-valuation.md (private).
 *
 * Scenarios (each per market):
 *   L1  v1 Browse query (buildSearchQueries[0], what the refresh sends) + limit 50 (today)
 *   L2  same query + limit 200
 *   L3  title query (buildEnglishQueries[0]; French for FR) + limit 200
 *   L4  enriched query + limit 200, + title fallback when q1 returns nothing
 * Markets: the pin's sample market (where sold truth exists), UK for every
 * pin (the primary market), FR for Paris-related pins.
 * Filter: buyingOptions:{FIXED_PRICE} + itemLocationCountry (as production).
 */
import { createHash } from "node:crypto";
import type { CataloguePin, MarketCode } from "@workspace/pin-repository";
import { normaliseQueryKey } from "../adapter";
import { matchListing, recordEditionKind, type MatchLang, type MatchResult, buildSearchQueries } from "../matching";
import { buildEnglishQueries, buildEnrichedEnglishQueries, buildFrenchQueries, enrichedFallbackQueries, inferMaker } from "../queries";
import { isParis } from "./sample";
import type { SamplePin } from "./core";
import { roundEstimate } from "./rounding";

// ─── Markets and scenarios ───────────────────────────────────────────────────

export type ActiveMarket = Extract<MarketCode, "UK" | "US" | "FR">;
export type BrowseMarketplaceId = "EBAY_GB" | "EBAY_US" | "EBAY_FR";
/** Call label: a Browse marketplace, or a Vinted site for the Soldgraph experiment (sg-active.ts). */
export type ActiveMarketplace = BrowseMarketplaceId | "VINTED_GB" | "VINTED_FR";

export const ACTIVE_MARKETS: Readonly<Record<ActiveMarket, { marketplace: BrowseMarketplaceId; country: string; currency: string; lang: MatchLang | "auto" }>> = {
  UK: { marketplace: "EBAY_GB", country: "GB", currency: "GBP", lang: "en" },
  US: { marketplace: "EBAY_US", country: "US", currency: "USD", lang: "en" },
  FR: { marketplace: "EBAY_FR", country: "FR", currency: "EUR", lang: "auto" },
};

export const ACTIVE_SCENARIOS = ["L1", "L2", "L3", "L4"] as const;
export type ActiveScenario = (typeof ACTIVE_SCENARIOS)[number];
export type ActiveStrategy = "v1" | "title" | "enriched";

export const ACTIVE_SCENARIO_DEFS: Readonly<Record<ActiveScenario, { strategy: ActiveStrategy; limit: 50 | 200; label: string }>> = {
  L1: { strategy: "v1", limit: 50, label: "v1 Browse query, 50 rows (today)" },
  L2: { strategy: "v1", limit: 200, label: "v1 Browse query, 200 rows" },
  L3: { strategy: "title", limit: 200, label: "title query, 200 rows" },
  L4: { strategy: "enriched", limit: 200, label: "enriched query (+ title fallback), 200 rows" },
};

/** eBay's default Browse allowance for an application (calls a day, all methods but getItems). */
export const EBAY_BROWSE_DAILY_LIMIT = 5000;
/** The experiment's share of a UTC day, leaving the rest for the live app's v1 pin-page searches. */
export const ACTIVE_DAILY_SHARE = 3000;
/** Most calls any active run may ever be approved for (cumulative on one --out ledger). */
export const ACTIVE_HARD_CALL_CEILING = 4000;
/** Pacing: one call at a time, at most this many a second. */
export const ACTIVE_CALLS_PER_SECOND = 2;

export interface ActiveSearch {
  q1: string | null;
  fallback: string | null;
}

/** The queries a scenario sends for a pin in a market. */
export function activeSearch(pin: CataloguePin, strategy: ActiveStrategy, market: ActiveMarket): ActiveSearch {
  if (strategy === "v1") return { q1: buildSearchQueries(pin)[0] ?? null, fallback: null };
  const title = market === "FR" ? buildFrenchQueries(pin, 1)[0] ?? null : buildEnglishQueries(pin, 1)[0] ?? null;
  if (strategy === "title") return { q1: title, fallback: null };
  const q1 = buildEnrichedEnglishQueries(pin, 1)[0] ?? null;
  const fb = market === "FR" ? title : enrichedFallbackQueries(pin)[0] ?? null;
  return { q1, fallback: q1 && fb && normaliseQueryKey(fb) !== normaliseQueryKey(q1) ? fb : null };
}

/** Markets searched for a sample pin. */
export function marketsFor(p: SamplePin, opts: { ukForAll?: boolean; fr?: boolean } = {}): ActiveMarket[] {
  const out = new Set<ActiveMarket>([p.market]);
  if (opts.ukForAll ?? true) out.add("UK");
  if ((opts.fr ?? true) && (isParis({ origin: p.pin.origin ?? "" }) || p.tags.some(t => /paris/.test(t)))) out.add("FR");
  return (["UK", "US", "FR"] as const).filter(m => out.has(m));
}

// ─── Planner ─────────────────────────────────────────────────────────────────

export const activeCallKey = (marketplace: ActiveMarketplace, limit: number, q: string) => `${marketplace}|${limit}|${normaliseQueryKey(q)}`;

export interface ActivePlannedCall {
  key: string;
  market: ActiveMarket;
  marketplace: ActiveMarketplace;
  q: string;
  limit: 50 | 200;
  rank: 1 | 2;
  conditional: boolean;
  scenarios: ActiveScenario[];
  pinhuntIds: string[];
}

export interface ActivePinPlan {
  pinhuntId: string;
  market: ActiveMarket;
  scenario: ActiveScenario;
  q1Key: string | null;
  fallbackKey: string | null;
}

export interface ActivePlan {
  kind: "active";
  seed: string;
  pins: number;
  calls: ActivePlannedCall[];
  pinPlans: ActivePinPlan[];
  totals: {
    worstCase: number;
    unconditional: number;
    conditional: number;
    shared: number;
    byMarket: Record<ActiveMarket, { pins: number; worstCase: number; conditional: number }>;
    /** Calls each scenario would make on its own (worst case, no sharing). */
    standalone: Record<ActiveScenario, number>;
    standaloneByMarket: Record<ActiveMarket, Record<ActiveScenario, number>>;
  };
}

export interface PlanActiveOptions {
  seed: string;
  ukForAll?: boolean;
  fr?: boolean;
  scenarios?: readonly ActiveScenario[];
  /** Markets per pin (default marketsFor). */
  markets?: (p: SamplePin) => ActiveMarket[];
  /** Rewrite a query before it is keyed and sent (e.g. Vinted strips minus words). */
  query?: (q: string) => string;
  /** Marketplace label per market (default the Browse marketplace). */
  marketplace?: (m: ActiveMarket) => ActiveMarketplace;
}

export function planActive(pins: readonly SamplePin[], opts: PlanActiveOptions): ActivePlan {
  const scenarios = opts.scenarios ?? ACTIVE_SCENARIOS;
  const calls = new Map<string, ActivePlannedCall>();
  const pinPlans: ActivePinPlan[] = [];
  const zero = () => ({ L1: 0, L2: 0, L3: 0, L4: 0 });
  const standalone: Record<ActiveScenario, number> = zero();
  const standaloneByMarket: Record<ActiveMarket, Record<ActiveScenario, number>> = { UK: zero(), US: zero(), FR: zero() };
  const marketPins: Record<ActiveMarket, Set<string>> = { UK: new Set(), US: new Set(), FR: new Set() };
  let uses = 0;
  const add = (market: ActiveMarket, q: string, limit: 50 | 200, rank: 1 | 2, s: ActiveScenario, id: string) => {
    uses += 1;
    const marketplace = opts.marketplace ? opts.marketplace(market) : ACTIVE_MARKETS[market].marketplace;
    const key = activeCallKey(marketplace, limit, q);
    const c = calls.get(key);
    if (!c) calls.set(key, { key, market, marketplace, q, limit, rank, conditional: rank === 2, scenarios: [s], pinhuntIds: [id] });
    else {
      if (rank === 1) {
        c.rank = 1;
        c.conditional = false;
      }
      if (!c.scenarios.includes(s)) c.scenarios.push(s);
      if (!c.pinhuntIds.includes(id)) c.pinhuntIds.push(id);
    }
    return key;
  };
  for (const p of pins) {
    for (const m of opts.markets ? opts.markets(p) : marketsFor(p, opts)) {
      marketPins[m].add(p.pinhuntId);
      for (const s of scenarios) {
        const def = ACTIVE_SCENARIO_DEFS[s];
        const raw = activeSearch(p.pin, def.strategy, m);
        const q1 = raw.q1 && opts.query ? opts.query(raw.q1) || null : raw.q1;
        const fb = raw.fallback && opts.query ? opts.query(raw.fallback) || null : raw.fallback;
        const search = { q1, fallback: q1 && fb && normaliseQueryKey(fb) !== normaliseQueryKey(q1) ? fb : null };
        const n = (search.q1 ? 1 : 0) + (search.fallback ? 1 : 0);
        standalone[s] += n;
        standaloneByMarket[m][s] += n;
        pinPlans.push({
          pinhuntId: p.pinhuntId, market: m, scenario: s,
          q1Key: search.q1 ? add(m, search.q1, def.limit, 1, s, p.pinhuntId) : null,
          fallbackKey: search.fallback ? add(m, search.fallback, def.limit, 2, s, p.pinhuntId) : null,
        });
      }
    }
  }
  const list = [...calls.values()];
  const byMarket = Object.fromEntries((["UK", "US", "FR"] as const).map(m => {
    const mc = list.filter(c => c.market === m);
    return [m, { pins: marketPins[m].size, worstCase: mc.length, conditional: mc.filter(c => c.conditional).length }];
  })) as ActivePlan["totals"]["byMarket"];
  const conditional = list.filter(c => c.conditional).length;
  return {
    kind: "active", seed: opts.seed, pins: pins.length, calls: list, pinPlans,
    totals: { worstCase: list.length, unconditional: list.length - conditional, conditional, shared: uses - list.length, byMarket, standalone, standaloneByMarket },
  };
}

/** The Browse query parameters for a call: production's filter, the scenario's limit. */
export function browseParams(c: Pick<ActivePlannedCall, "q" | "limit" | "market">): Record<string, string> {
  return { q: c.q, limit: String(c.limit), filter: `buyingOptions:{FIXED_PRICE},itemLocationCountry:${ACTIVE_MARKETS[c.market].country}` };
}

export function formatActivePlan(plan: ActivePlan, sampleSource: string): string[] {
  const t = plan.totals;
  const sc = (r: Record<ActiveScenario, number>) => ACTIVE_SCENARIOS.map(s => `${s} ${r[s]}`).join("  ");
  const days = Math.ceil(t.worstCase / ACTIVE_DAILY_SHARE);
  return [
    `Active-listing experiment: plan (${plan.pins} pins, sample: ${sampleSource}, seed "${plan.seed}")`,
    "Scenarios:",
    ...ACTIVE_SCENARIOS.map(s => `  ${s}  ${ACTIVE_SCENARIO_DEFS[s].label}`),
    "",
    "eBay Browse calls (item_summary/search; free; 1 call per search at any limit ≤ 200; every fallback assumed to run):",
    `  total worst case ${t.worstCase}  (unconditional ${t.unconditional}, fallbacks ${t.conditional}; shared/deduped ${t.shared})`,
    ...(["UK", "US", "FR"] as const).map(m => `  ${m.padEnd(2)} (${ACTIVE_MARKETS[m].marketplace}, itemLocationCountry:${ACTIVE_MARKETS[m].country}): ${t.byMarket[m].pins} pins, ${t.byMarket[m].worstCase} calls (fallbacks ${t.byMarket[m].conditional}); on its own: ${sc(t.standaloneByMarket[m])}`),
    `  per scenario on its own (all markets, no sharing): ${sc(t.standalone)}`,
    `  plus OAuth token requests (identity API, ~1 per 2 hours, not Browse calls).`,
    "",
    `Allowance: eBay's default Browse limit is ${EBAY_BROWSE_DAILY_LIMIT.toLocaleString("en-GB")} calls a day for the whole application (shared with the live app's`,
    `  pin-page searches). The run takes at most ${ACTIVE_DAILY_SHARE.toLocaleString("en-GB")} a UTC day → ${days} day(s); it stops at the share and resumes from the ledger.`,
    `  Pacing: one call at a time, ≤ ${ACTIVE_CALLS_PER_SECOND} a second (≈ ${Math.ceil(t.worstCase / ACTIVE_CALLS_PER_SECOND / 60)} min of calls).`,
    "",
    "Approval gate (active-run refuses unless all hold):",
    `  --execute, --approved-by <name>, --max-calls N with N ≥ calls already on the ledger + worst case still to send, and ≤ ${ACTIVE_HARD_CALL_CEILING},`,
    "  EBAY_CLIENT_ID and EBAY_CLIENT_SECRET set (production keyset; EBAY_ENVIRONMENT not 'sandbox'),",
    "  --out a private folder outside the repository. No database is read or written; seller usernames are",
    "  hashed with a per-folder salt in memory and never written; listing data stays in --out.",
  ];
}

// ─── Gate ────────────────────────────────────────────────────────────────────

export interface ActiveGateInput {
  execute: boolean;
  approvedBy?: string | null;
  maxCalls?: number | null;
  plannedWorstCase: number;
  alreadyCalled?: number;
  remainingWorstCase?: number;
  credentialsPresent: boolean;
  sandbox: boolean;
  outInsideRepo: boolean;
}

export function activeGateRefusals(g: ActiveGateInput): string[] {
  const out: string[] = [];
  if (!g.execute) out.push("--execute is required (without it nothing is sent)");
  if (!g.approvedBy || !/^[\p{L}][\p{L} .'-]{1,59}$/u.test(g.approvedBy.trim())) out.push("--approved-by <name> is required: the maintainer who approved this run");
  const spent = g.alreadyCalled ?? 0;
  const toSend = g.remainingWorstCase ?? g.plannedWorstCase;
  const max = g.maxCalls;
  if (max === null || max === undefined || !Number.isInteger(max) || max <= 0) out.push("--max-calls <N> is required (a whole number)");
  else {
    if (max < spent + toSend) out.push(spent > 0 ? `--max-calls ${max} is below ${spent} already called (ledger) + ${toSend} still to send` : `--max-calls ${max} is below the plan's worst case of ${g.plannedWorstCase}`);
    if (max > ACTIVE_HARD_CALL_CEILING) out.push(`--max-calls ${max} is above the hard ceiling of ${ACTIVE_HARD_CALL_CEILING}`);
  }
  if (g.plannedWorstCase > ACTIVE_HARD_CALL_CEILING) out.push(`the plan's worst case ${g.plannedWorstCase} is above the hard ceiling of ${ACTIVE_HARD_CALL_CEILING}`);
  if (!g.credentialsPresent) out.push("EBAY_CLIENT_ID and EBAY_CLIENT_SECRET are not set");
  if (g.sandbox) out.push("EBAY_ENVIRONMENT=sandbox: the experiment needs the production keyset (sandbox has no real listings)");
  if (g.outInsideRepo) out.push("--out must be a private folder outside the repository");
  return out;
}

// ─── Browse items: sanitise (at run time) and map (at analysis) ──────────────

export interface ActiveItem {
  itemId: string;
  legacyId: string | null;
  title: string;
  price: number | null;
  currency: string | null;
  shipping: number | null;
  shippingCurrency: string | null;
  buyingOptions: string[];
  condition: string | null;
  conditionId: string | null;
  country: string | null;
  imageUrl: string | null;
  url: string | null;
  variation: boolean;
  bidCount: number | null;
  /** sha256(salt + lower(username)), 16 hex; null when eBay didn't report a seller. */
  sellerKey: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

export function sellerHash(username: string | null, salt: string): string | null {
  return username ? createHash("sha256").update(`${salt}|${username.toLowerCase()}`).digest("hex").slice(0, 16) : null;
}

/**
 * A raw Browse ItemSummary reduced to the fields the experiment uses. The
 * seller username is replaced by a salted hash; feedback and every other
 * seller field are dropped. This is what is written to the ledger.
 */
export function sanitiseBrowseItem(raw: unknown, salt: string): ActiveItem | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const itemId = str(r.itemId);
  const title = str(r.title);
  if (!itemId || !title) return null;
  const price = (r.price ?? {}) as Record<string, unknown>;
  const ship = Array.isArray(r.shippingOptions) ? (r.shippingOptions as Array<Record<string, unknown>>) : [];
  const costs = ship.map(o => (o?.shippingCost ?? {}) as Record<string, unknown>).map(c => ({ v: num(c.value), cur: str(c.currency) })).filter(c => c.v !== null);
  const cheapest = costs.sort((a, b) => (a.v as number) - (b.v as number))[0];
  const seller = (r.seller ?? {}) as Record<string, unknown>;
  const image = (r.image ?? {}) as Record<string, unknown>;
  const loc = (r.itemLocation ?? {}) as Record<string, unknown>;
  const legacy = str(r.legacyItemId) ?? (/^v1\|(\d+)\|/.exec(itemId)?.[1] ?? null);
  const url = str(r.itemWebUrl);
  const img = str(image.imageUrl);
  return {
    itemId, legacyId: legacy, title: title.slice(0, 300),
    price: num(price.value), currency: str(price.currency),
    shipping: cheapest ? cheapest.v : null, shippingCurrency: cheapest ? cheapest.cur : null,
    buyingOptions: Array.isArray(r.buyingOptions) ? (r.buyingOptions as unknown[]).filter((o): o is string => typeof o === "string").slice(0, 6) : [],
    condition: str(r.condition), conditionId: str(r.conditionId), country: str(loc.country),
    imageUrl: img && /^https:\/\/[^\s"'<>]+$/i.test(img) ? img : null,
    url: url && /^https:\/\/[^\s"'<>]+$/i.test(url) ? url : null,
    variation: Boolean(str(r.itemGroupHref) || str(r.itemGroupType)),
    bidCount: num(r.bidCount),
    sellerKey: sellerHash(str(seller.username), salt),
  };
}

export const ACTIVE_EXCLUSIONS = ["auction", "variation", "no_price", "currency_mismatch", "region", "for_parts", "duplicate"] as const;
export type ActiveExclusion = (typeof ACTIVE_EXCLUSIONS)[number];

/** Why an item can't be asking evidence for the market, before matching; null = usable. */
export function activeExclusion(it: ActiveItem, market: ActiveMarket): ActiveExclusion | null {
  const cfg = ACTIVE_MARKETS[market];
  if (it.buyingOptions.includes("AUCTION") || (it.bidCount ?? 0) > 0) return "auction";
  if (it.variation) return "variation";
  if (it.price === null || it.price <= 0) return "no_price";
  if (it.currency !== cfg.currency) return "currency_mismatch";
  if (it.country && it.country !== cfg.country) return "region";
  if (it.conditionId === "7000" || /for parts|not working/i.test(it.condition ?? "")) return "for_parts";
  return null;
}

export interface MatchedItem {
  item: ActiveItem;
  match: MatchResult;
}

export interface ActiveOutcome {
  pinhuntId: string;
  market: ActiveMarket;
  scenario: ActiveScenario;
  status: "ok" | "failed" | "missing";
  rawRows: number;
  calls: number;
  usedFallback: boolean;
  excluded: Partial<Record<ActiveExclusion, number>>;
  accepted: MatchedItem[];
  rejected: MatchedItem[];
  rejectedReasons: Record<string, number>;
  /** Accepted listings after one-per-seller (cheapest kept; unknown sellers each count). */
  independent: MatchedItem[];
  bestOfferShare: number | null;
}

/** Match one pin's rows in one market and scenario. */
export function evaluateActive(pin: SamplePin, market: ActiveMarket, scenario: ActiveScenario, rows: { status: ActiveOutcome["status"]; items: ActiveItem[]; calls: number; usedFallback: boolean }): ActiveOutcome {
  const excluded: ActiveOutcome["excluded"] = {};
  const rejectedReasons: Record<string, number> = {};
  const seen = new Set<string>();
  const accepted: MatchedItem[] = [];
  const rejected: MatchedItem[] = [];
  for (const it of rows.items) {
    const key = it.legacyId ?? it.itemId;
    if (seen.has(key)) {
      excluded.duplicate = (excluded.duplicate ?? 0) + 1;
      continue;
    }
    seen.add(key);
    const ex = activeExclusion(it, market);
    if (ex) {
      excluded[ex] = (excluded[ex] ?? 0) + 1;
      continue;
    }
    const match = matchListing(pin.pin, it.title, { mode: "v2", lang: ACTIVE_MARKETS[market].lang });
    if (match.accepted) accepted.push({ item: it, match });
    else {
      rejected.push({ item: it, match });
      const r = match.rejectionReason ?? "unknown";
      rejectedReasons[r] = (rejectedReasons[r] ?? 0) + 1;
    }
  }
  const independent = onePerSeller(accepted);
  return {
    pinhuntId: pin.pinhuntId, market, scenario, status: rows.status, rawRows: rows.items.length, calls: rows.calls, usedFallback: rows.usedFallback,
    excluded, accepted, rejected, rejectedReasons, independent,
    bestOfferShare: independent.length ? independent.filter(m => m.item.buyingOptions.includes("BEST_OFFER")).length / independent.length : null,
  };
}

/** One listing per seller: each seller's cheapest (item price). Listings with no seller each count once. */
export function onePerSeller<T extends { item: Pick<ActiveItem, "sellerKey" | "price"> }>(rows: readonly T[]): T[] {
  const best = new Map<string, T>();
  const anon: T[] = [];
  for (const r of rows) {
    const k = r.item.sellerKey;
    if (!k) {
      anon.push(r);
      continue;
    }
    const cur = best.get(k);
    if (!cur || (r.item.price ?? Infinity) < (cur.item.price ?? Infinity)) best.set(k, r);
  }
  return [...best.values(), ...anon];
}

// ─── Estimators ──────────────────────────────────────────────────────────────

export const DISCOUNTS = [0, 0.1, 0.15, 0.2, 0.25] as const;
/** proposal: n=2 mean, n≥3 median, discount on every listing (maintainer, 11 Dec). v22: today's valuation-v2.2 tier C (mean; discount only on Best Offer listings). */
export type EstimatorMethod = "proposal" | "v22";
export type SpreadRule = "none" | "ratio2" | "ratio3";
export type PostageRule = "exclude" | "include";

export interface EstimatorConfig {
  method: EstimatorMethod;
  discount: number;
  spread: SpreadRule;
  postage: PostageRule;
}

export const PRIMARY_CONFIG: EstimatorConfig = { method: "proposal", discount: 0.15, spread: "ratio2", postage: "exclude" };

export interface AskingPoint {
  price: number;
  shipping: number | null;
  bestOffer: boolean;
}

export type AskingBasis = "asking_estimate" | "asking_indicative" | "insufficient";

export interface AskingEstimate {
  basis: AskingBasis;
  /** Independent listings before / after the outlier rules. */
  n: number;
  kept: number;
  trimmed: number;
  /** Two listings too far apart: no estimate, asking prices shown instead. */
  spreadConflict: boolean;
  /** The offer-adjusted estimate (asking_estimate only). */
  value: number | null;
  /** The asking figure behind an indicative result (the price, or the median of the kept prices). */
  indicative: number | null;
  /** Listings whose postage was unknown (counted at 0 when postage is included). */
  unknownPostage: number;
}

function quant(sorted: readonly number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
const medianOf = (v: readonly number[]) => quant([...v].sort((a, b) => a - b), 0.5);
const meanOf = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;

/**
 * Outliers on the raw figures: ≥5 points 1.5×IQR; 3–4 points drop > 3× or
 * < ⅓ of the median (v2.2 / community rule). Two points are left to the
 * spread rule.
 */
export function trimAsking<T extends { figure: number }>(pts: readonly T[]): T[] {
  if (pts.length >= 5) {
    const s = pts.map(p => p.figure).sort((a, b) => a - b);
    const q1 = quant(s, 0.25);
    const q3 = quant(s, 0.75);
    const iqr = q3 - q1;
    const kept = pts.filter(p => p.figure >= q1 - 1.5 * iqr && p.figure <= q3 + 1.5 * iqr);
    return kept.length ? kept : [...pts];
  }
  if (pts.length >= 3) {
    const m = medianOf(pts.map(p => p.figure));
    return pts.filter(p => p.figure <= m * 3 && p.figure >= m / 3);
  }
  return [...pts];
}

export function spreadConflict(prices: readonly number[], rule: SpreadRule): boolean {
  if (rule === "none" || prices.length !== 2) return false;
  const [a, b] = [...prices].sort((x, y) => x - y);
  return b > a * (rule === "ratio2" ? 2 : 3);
}

/** The asking estimate from independent listings (one per seller already applied). */
export function estimateAsking(points: readonly AskingPoint[], cfg: EstimatorConfig): AskingEstimate {
  const unknownPostage = cfg.postage === "include" ? points.filter(p => p.shipping === null).length : 0;
  const pts = points
    .filter(p => Number.isFinite(p.price) && p.price > 0)
    .map(p => ({ ...p, figure: cfg.postage === "include" ? p.price + (p.shipping ?? 0) : p.price }));
  const n = pts.length;
  const base = { n, unknownPostage };
  if (n === 0) return { ...base, basis: "insufficient", kept: 0, trimmed: 0, spreadConflict: false, value: null, indicative: null };
  if (n === 1) return { ...base, basis: "asking_indicative", kept: 1, trimmed: 0, spreadConflict: false, value: null, indicative: pts[0].figure };
  const kept = trimAsking(pts);
  const trimmed = n - kept.length;
  const conflict = spreadConflict(kept.map(p => p.figure), cfg.spread);
  if (kept.length < 2 || conflict) {
    return { ...base, basis: "asking_indicative", kept: kept.length, trimmed, spreadConflict: conflict, value: null, indicative: medianOf(kept.length ? kept.map(p => p.figure) : pts.map(p => p.figure)) };
  }
  const d = cfg.discount;
  let value: number;
  if (cfg.method === "proposal") {
    const figs = kept.map(p => p.figure);
    value = (figs.length === 2 ? meanOf(figs) : medianOf(figs)) * (1 - d);
  } else {
    value = meanOf(kept.map(p => (p.bestOffer ? p.figure * (1 - d) : p.figure)));
  }
  return { ...base, basis: "asking_estimate", kept: kept.length, trimmed, spreadConflict: false, value: Math.round(value * 100) / 100, indicative: null };
}

export function askingPoints(o: Pick<ActiveOutcome, "independent">): AskingPoint[] {
  return o.independent.map(m => ({ price: m.item.price as number, shipping: m.item.shipping, bestOffer: m.item.buyingOptions.includes("BEST_OFFER") }));
}

// ─── Error against sold truth ────────────────────────────────────────────────

export interface SoldTruth {
  market: MarketCode;
  currency: string;
  fair: number;
  band: string;
  soldCount: number;
}

export interface ErrorSummary {
  n: number;
  /** Median |estimate − sold| / sold. */
  medianAbsPct: number | null;
  /** Median (estimate − sold) / sold: positive = estimates above sold. */
  medianSignedPct: number | null;
  meanAbsPct: number | null;
  /** Share within ±25% of sold. */
  within25: number | null;
}

export function errorSummary(pairs: ReadonlyArray<{ est: number; sold: number }>): ErrorSummary {
  const ok = pairs.filter(p => p.sold > 0 && Number.isFinite(p.est));
  if (!ok.length) return { n: 0, medianAbsPct: null, medianSignedPct: null, meanAbsPct: null, within25: null };
  const signed = ok.map(p => (p.est - p.sold) / p.sold);
  const abs = signed.map(Math.abs);
  return { n: ok.length, medianAbsPct: medianOf(abs), medianSignedPct: medianOf(signed), meanAbsPct: meanOf(abs), within25: abs.filter(a => a <= 0.25).length / abs.length };
}

// ─── Categories ──────────────────────────────────────────────────────────────

export function yearBucket(y: number | null | undefined): string {
  if (!y) return "unknown";
  if (y <= 2009) return "≤2009";
  if (y <= 2019) return "2010–19";
  if (y <= 2024) return "2020–24";
  return "2025+";
}

/** Category labels for one pin (a pin is in several dimensions, one label each). */
export function pinCategories(p: SamplePin): Record<string, string> {
  const pin = p.pin;
  const popular = p.tags.some(t => t === "popular" || t === "popular_uk");
  const rare = p.stratum === "older_2019_or_before" || p.tags.includes("older") || (pin.limitedEditionSize != null && pin.limitedEditionSize <= 500);
  return {
    sample_market: p.market,
    maker: inferMaker(pin) ?? "Disney (no maker word)",
    release_year: yearBucket(pin.releaseYear),
    edition: recordEditionKind(pin) ?? "unknown",
    stratum: p.stratum,
    demand: popular ? "popular" : rare ? "older / rare" : "other",
  };
}

// ─── Refresh cost model ──────────────────────────────────────────────────────

/** Browse calls a month to keep `pins` refreshed, at `callsPerRefresh` per pin and market, with a refresh mix (share → days). */
export function refreshCallsPerMonth(pins: number, markets: number, callsPerRefresh: number, mix: ReadonlyArray<{ share: number; days: number }>): number {
  const perPin = mix.reduce((s, m) => s + m.share * (30 / m.days), 0);
  return Math.round(pins * markets * callsPerRefresh * perPin);
}

/** Display figure (rounded) for an estimate, for the rounding impact. */
export const displayed = (v: number) => roundEstimate(v);
