/**
 * Demand-led asking refresh (planner only). OFF by default.
 *
 * Active (asking) searches are a FALLBACK: a pin+market is a candidate only
 * when it has no medium/high sold value there. Candidates are ranked by the
 * 19f demand score and by how overdue their asking evidence is:
 *
 *   D = 5·ln(1+price_requests) + 4·ln(1+iso) + 3·ln(1+for_trade) + 3·ln(1+scans)
 *     + 2·ln(1+owned) + 1·ln(1+views) + 2·[UK seller stock] + 2·ln(1+live_UK)
 *     + 1·ln(1+live_US) + 1·[recent] + 1·[DLP/DS UK origin]
 *   counts decay with a 30-day half-life (decayedCount);
 *   priority = D / max(D) × (days since last asking refresh / interval)
 *              × (1 + 0.5·[current band is low]).
 *
 * Interval: 30 days by default, 14 for pins someone wants, has for trade or
 * viewed (views aren't logged yet, so today that means ISO / For Trade).
 * A pin+market is due when never refreshed or older than its interval.
 *
 * Coalescing: one in-flight search per pin+market+source (`SearchCoalescer`);
 * the planner also never emits the same key twice.
 *
 * Pure: signals are passed in (the caller loads user_pins statuses, scan
 * outcomes, price requests and seller stock); nothing here reads the database
 * or calls a provider. Flags (all default off / empty):
 *   MARKET_DEMAND_REFRESH_ENABLED   exactly "true" to plan anything
 *   MARKET_DEMAND_REFRESH_SOURCES   comma list of asking source ids to plan for;
 *                                   each must also pass sourceAllowed(id, "ingest")
 *   MARKET_DEMAND_REFRESH_MAX       searches per run (default 50, max 1000)
 */
import type { MarketCode } from "@workspace/pin-repository";
import { sourceAllowed } from "../active-sources";
import { askingSourceInfo } from "../asking-config";

export const DEMAND_REFRESH_FLAG_ENV = "MARKET_DEMAND_REFRESH_ENABLED";
export const DEMAND_REFRESH_SOURCES_ENV = "MARKET_DEMAND_REFRESH_SOURCES";
export const DEMAND_REFRESH_MAX_ENV = "MARKET_DEMAND_REFRESH_MAX";

export const DEMAND_CONFIG = {
  halfLifeDays: 30,
  defaultIntervalDays: 30,
  engagedIntervalDays: 14,
  lowBandBoost: 0.5,
  defaultMaxSearches: 50,
  maxSearchesCap: 1000,
} as const;

const DAY_MS = 86_400_000;

export interface DemandSignals {
  /** All counts already decayed (decayedCount). */
  priceRequests: number;
  iso: number;
  forTrade: number;
  scans: number;
  owned: number;
  views: number;
  liveUk: number;
  liveUs: number;
  ukSellerStock: boolean;
  recent: boolean;
  dlpOrUkOrigin: boolean;
}

export const NO_SIGNALS: DemandSignals = {
  priceRequests: 0, iso: 0, forTrade: 0, scans: 0, owned: 0, views: 0, liveUk: 0, liveUs: 0,
  ukSellerStock: false, recent: false, dlpOrUkOrigin: false,
};

/** Σ 0.5^(age/halfLife) over event times; future or invalid times count as now / not at all. */
export function decayedCount(eventTimes: readonly (string | number | Date)[], now: number, halfLifeDays: number = DEMAND_CONFIG.halfLifeDays): number {
  let sum = 0;
  for (const t of eventTimes) {
    const ms = t instanceof Date ? t.getTime() : typeof t === "number" ? t : Date.parse(t);
    if (!Number.isFinite(ms)) continue;
    const ageDays = Math.max(0, (now - ms) / DAY_MS);
    sum += Math.pow(0.5, ageDays / halfLifeDays);
  }
  return sum;
}

const ln1 = (x: number) => Math.log(1 + Math.max(0, x));

/** The 19f demand score. */
export function demandScore(s: DemandSignals): number {
  return 5 * ln1(s.priceRequests) + 4 * ln1(s.iso) + 3 * ln1(s.forTrade) + 3 * ln1(s.scans)
    + 2 * ln1(s.owned) + 1 * ln1(s.views) + 2 * (s.ukSellerStock ? 1 : 0) + 2 * ln1(s.liveUk)
    + 1 * ln1(s.liveUs) + 1 * (s.recent ? 1 : 0) + 1 * (s.dlpOrUkOrigin ? 1 : 0);
}

/** 14 days for wanted / for-trade / viewed pins, else 30. */
export function askingRefreshIntervalDays(s: DemandSignals): number {
  return s.iso > 0 || s.forTrade > 0 || s.views > 0 ? DEMAND_CONFIG.engagedIntervalDays : DEMAND_CONFIG.defaultIntervalDays;
}

export interface DemandCandidate {
  pinId: string;
  market: MarketCode;
  signals: DemandSignals;
  /** Current published-quality sold band in this market (null = no value). */
  soldBand: "high" | "medium" | "low" | "insufficient" | null;
  /** Last asking refresh per source id (ISO), if any. */
  lastAskingRefresh?: Readonly<Record<string, string | null | undefined>>;
}

export interface PlannedAskingSearch {
  key: string;
  pinId: string;
  market: MarketCode;
  sourceId: string;
  priority: number;
  demand: number;
  intervalDays: number;
  daysSince: number | null;
}

export interface DemandPlanOptions {
  now: number;
  env?: NodeJS.ProcessEnv;
  /** Override MARKET_DEMAND_REFRESH_SOURCES (tests). */
  sources?: readonly string[];
  maxSearches?: number;
  /** Keys already in flight (coalescing across runs). */
  inFlight?: ReadonlySet<string>;
}

export function demandRefreshEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[DEMAND_REFRESH_FLAG_ENV] === "true";
}

/** Configured sources that are known asking sources and allowed to ingest. */
export function demandRefreshSources(env: NodeJS.ProcessEnv = process.env, override?: readonly string[]): string[] {
  const raw = override ?? String(env[DEMAND_REFRESH_SOURCES_ENV] ?? "").split(",");
  return [...new Set(raw.map(s => s.trim().toLowerCase()).filter(Boolean))]
    .filter(id => askingSourceInfo(id) && sourceAllowed(id, "ingest", env));
}

export function demandRefreshMax(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env[DEMAND_REFRESH_MAX_ENV]);
  return Number.isInteger(n) && n > 0 ? Math.min(n, DEMAND_CONFIG.maxSearchesCap) : DEMAND_CONFIG.defaultMaxSearches;
}

export const searchKey = (pinId: string, market: MarketCode, sourceId: string) => `${pinId}|${market}|${sourceId}`;

/**
 * Plan asking searches, highest priority first. Empty unless the flag is on
 * and at least one source is configured and allowed.
 */
export function planDemandRefresh(candidates: readonly DemandCandidate[], opts: DemandPlanOptions): PlannedAskingSearch[] {
  const env = opts.env ?? process.env;
  if (!demandRefreshEnabled(env)) return [];
  const sources = demandRefreshSources(env, opts.sources);
  if (sources.length === 0) return [];
  const max = Math.min(opts.maxSearches ?? demandRefreshMax(env), DEMAND_CONFIG.maxSearchesCap);

  const eligible = candidates.filter(c => c.soldBand !== "high" && c.soldBand !== "medium");
  const scores = new Map(eligible.map(c => [c, demandScore(c.signals)]));
  const maxD = Math.max(0, ...scores.values());
  const seen = new Set<string>(opts.inFlight ?? []);
  const out: PlannedAskingSearch[] = [];

  for (const c of eligible) {
    const d = scores.get(c) as number;
    const interval = askingRefreshIntervalDays(c.signals);
    for (const sourceId of sources) {
      if (askingSourceInfo(sourceId)?.market !== c.market) continue;
      const key = searchKey(c.pinId, c.market, sourceId);
      if (seen.has(key)) continue;
      const last = c.lastAskingRefresh?.[sourceId];
      const lastMs = last ? Date.parse(last) : NaN;
      const daysSince = Number.isFinite(lastMs) ? Math.max(0, (opts.now - lastMs) / DAY_MS) : null;
      if (daysSince !== null && daysSince < interval) continue;
      seen.add(key);
      // Never refreshed counts as two intervals overdue.
      const overdue = daysSince === null ? 2 : daysSince / interval;
      const dNorm = maxD > 0 ? d / maxD : 0;
      const priority = dNorm * overdue * (1 + DEMAND_CONFIG.lowBandBoost * (c.soldBand === "low" ? 1 : 0));
      out.push({ key, pinId: c.pinId, market: c.market, sourceId, priority, demand: d, intervalDays: interval, daysSince });
    }
  }
  return out
    .filter(p => p.demand > 0)
    .sort((a, b) => b.priority - a.priority || a.key.localeCompare(b.key))
    .slice(0, max);
}

/** One in-flight search per pin+market+source: a second caller gets the same promise. */
export class SearchCoalescer<T> {
  private readonly inFlight = new Map<string, Promise<T>>();

  run(key: string, search: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const p = (async () => {
      try {
        return await search();
      } finally {
        this.inFlight.delete(key);
      }
    })();
    this.inFlight.set(key, p);
    return p;
  }

  keys(): Set<string> {
    return new Set(this.inFlight.keys());
  }
}
