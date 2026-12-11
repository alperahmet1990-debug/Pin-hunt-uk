/**
 * Demand-led asking refresh: the run around the pure planner (demand.ts).
 * Called only from scripts/market-demand-refresh.mjs, behind the staging or
 * production guard. OFF by default.
 *
 *   dry run (default)  load demand signals (read-only), plan, and price the
 *                      plan through the market refresh's own dry run (cache,
 *                      dedupe, budget): prints the searches and the worst-case
 *                      credits. Nothing is searched or written.
 *   --apply            refuses unless MARKET_DEMAND_REFRESH_ENABLED is exactly
 *                      "true", and unless the market refresh's applyBlockers
 *                      pass for the whole plan: Soldgraph kill switch and key,
 *                      the month's budget, --confirm-credits equal to the
 *                      total worst case, market_sources rows enabled, the
 *                      active opt-in and the ingest source controls. Then
 *                      each source's group runs through runRefresh with that
 *                      group's worst case as its ceiling (its own blockers
 *                      apply again), stopping at the first refusal or stop.
 *
 * The dry run plans as if the flag and the active opt-in were on for the
 * requested sources (so the maintainer can see the cost before switching
 * anything on); it says which of them are off. --apply plans with the real
 * environment only.
 */
import { ACTIVE_OPT_IN_ENV, sourceAllowed } from "../active-sources";
import { askingSourceInfo } from "../asking-config";
import {
  DEMAND_REFRESH_FLAG_ENV,
  DEMAND_REFRESH_SOURCES_ENV,
  demandRefreshEnabled,
  demandRefreshMax,
  planDemandRefresh,
  type PlannedAskingSearch,
} from "./demand";
import type { DemandLoad } from "./demand-store";
import {
  DEFAULT_ACTIVE_TTL_DAYS,
  DEFAULT_QUERIES_PER_SOURCE,
  DEFAULT_SOLD_TTL_DAYS,
  MAX_PINS,
  RefreshUsageError,
  applyBlockers,
  type RefreshOptions,
  type RefreshPlan,
  type RefreshResult,
} from "./refresh";
import { refreshSource } from "./sources";

export interface DemandCliOptions {
  command: "demand";
  production?: string;
  /** Overrides MARKET_DEMAND_REFRESH_SOURCES. */
  sources?: string[];
  maxSearches?: number;
  apply: boolean;
  confirmCredits: number | null;
}

export function parseDemandArgs(argv: readonly string[]): DemandCliOptions {
  const out: DemandCliOptions = { command: "demand", apply: false, confirmCredits: null };
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (!flag.startsWith("--")) throw new RefreshUsageError(`Unexpected argument "${flag}".`);
    if (seen.has(flag)) throw new RefreshUsageError(`${flag} given twice.`);
    seen.add(flag);
    if (flag === "--apply") {
      out.apply = true;
      continue;
    }
    if (flag === "--dry-run") continue; // the default; accepted for clarity
    const v = argv[++i];
    if (v === undefined || v.startsWith("--")) throw new RefreshUsageError(`${flag} needs a value.`);
    if (flag === "--sources") {
      out.sources = [...new Set(v.split(",").map(s => s.trim().toLowerCase()).filter(Boolean))];
      if (!out.sources.length) throw new RefreshUsageError("--sources needs at least one source id.");
    } else if (flag === "--max") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > 1000) throw new RefreshUsageError("--max must be a whole number from 1 to 1000.");
      out.maxSearches = n;
    } else if (flag === "--confirm-credits") {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 0 || n > 10_000) throw new RefreshUsageError("--confirm-credits must be a whole number from 0 to 10000.");
      out.confirmCredits = n;
    } else if (flag === "--production") {
      if (!/^[a-z0-9]{20}$/.test(v)) throw new RefreshUsageError("--production needs the 20-character production project ref, typed exactly.");
      out.production = v;
    } else {
      throw new RefreshUsageError(`Unknown flag ${flag}.`);
    }
  }
  return out;
}

export interface DemandRunDeps {
  env: NodeJS.ProcessEnv;
  now: () => number;
  /** Read-only signal loader (demand-store.ts). */
  load: (sources: readonly string[]) => Promise<DemandLoad>;
  /** The market refresh (runRefresh with its store and client factory). */
  refresh: (opts: RefreshOptions) => Promise<RefreshResult>;
}

export interface DemandGroup {
  sourceId: string;
  pinhuntIds: string[];
  plan: RefreshPlan;
}

export interface DemandRunResult {
  enabled: boolean;
  requestedSources: string[];
  /** Requested sources that can't be planned or applied, with the reason. */
  sourceNotes: Array<{ sourceId: string; note: string }>;
  load: Omit<DemandLoad, "candidates"> & { candidates: number };
  searches: PlannedAskingSearch[];
  groups: DemandGroup[];
  worstCaseCredits: number;
  remainingCredits: number | null;
  blockers: string[];
  applied: boolean;
  results: RefreshResult[];
  creditsSpent: number;
  stoppedEarly: string | null;
}

const requested = (opts: DemandCliOptions, env: NodeJS.ProcessEnv) =>
  opts.sources ?? [...new Set(String(env[DEMAND_REFRESH_SOURCES_ENV] ?? "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean))];

function sourceNotes(ids: readonly string[], env: NodeJS.ProcessEnv): DemandRunResult["sourceNotes"] {
  const out: DemandRunResult["sourceNotes"] = [];
  for (const id of ids) {
    if (!askingSourceInfo(id) || !refreshSource(id)) out.push({ sourceId: id, note: "not a known asking source the refresh can search; left out" });
    else if (!sourceAllowed(id, "ingest", env)) out.push({ sourceId: id, note: `not allowed to ingest now (${ACTIVE_OPT_IN_ENV} / MARKET_SOURCES_DISABLED_INGEST); --apply will refuse` });
  }
  return out;
}

/** The environment the dry run plans with: flag on, requested sources opted in. Source controls still apply. */
export function previewEnv(env: NodeJS.ProcessEnv, sources: readonly string[]): NodeJS.ProcessEnv {
  const optIn = [String(env[ACTIVE_OPT_IN_ENV] ?? ""), ...sources].filter(Boolean).join(",");
  return { ...env, [DEMAND_REFRESH_FLAG_ENV]: "true", [ACTIVE_OPT_IN_ENV]: optIn };
}

export async function runDemandRefresh(opts: DemandCliOptions, deps: DemandRunDeps): Promise<DemandRunResult> {
  const now = deps.now();
  const env = deps.env;
  const ids = requested(opts, env);
  const usable = ids.filter(id => askingSourceInfo(id) && refreshSource(id));
  const planEnv = opts.apply ? env : previewEnv(env, usable);
  const loaded = usable.length ? await deps.load(usable) : { candidates: [], pinsWithSignals: 0, truncated: [], notLoaded: [] };
  const searches = planDemandRefresh(loaded.candidates, { now, env: planEnv, sources: usable, maxSearches: opts.maxSearches ?? demandRefreshMax(env) });

  // One refresh per source, at most MAX_PINS pins each, in plan order.
  const bySource = new Map<string, string[]>();
  for (const s of searches) {
    const list = bySource.get(s.sourceId) ?? [];
    if (!list.includes(s.pinId)) list.push(s.pinId);
    bySource.set(s.sourceId, list);
  }
  const base = (sourceId: string, pinhuntIds: string[]): RefreshOptions => ({
    command: "refresh",
    ...(opts.production ? { production: opts.production } : {}),
    pinhuntIds,
    sources: [sourceId],
    queriesPerSource: DEFAULT_QUERIES_PER_SOURCE,
    soldTtlDays: DEFAULT_SOLD_TTL_DAYS,
    activeTtlDays: DEFAULT_ACTIVE_TTL_DAYS,
    apply: false,
    confirmCredits: null,
  });
  const groups: DemandGroup[] = [];
  for (const [sourceId, pins] of bySource) {
    for (let i = 0; i < pins.length; i += MAX_PINS) {
      const pinhuntIds = pins.slice(i, i + MAX_PINS);
      const r = await deps.refresh(base(sourceId, pinhuntIds));
      groups.push({ sourceId, pinhuntIds, plan: r.plan });
    }
  }
  const worstCaseCredits = groups.reduce((n, g) => n + g.plan.worstCaseCredits, 0);
  const remainingCredits = groups.length ? groups[0].plan.remainingCredits : null;
  const result: DemandRunResult = {
    enabled: demandRefreshEnabled(env),
    requestedSources: ids,
    sourceNotes: sourceNotes(ids, env),
    load: { candidates: loaded.candidates.length, pinsWithSignals: loaded.pinsWithSignals, truncated: loaded.truncated, notLoaded: loaded.notLoaded },
    searches,
    groups,
    worstCaseCredits,
    remainingCredits,
    blockers: [],
    applied: false,
    results: [],
    creditsSpent: 0,
    stoppedEarly: null,
  };
  if (!opts.apply) return result;

  const blockers: string[] = [];
  if (!demandRefreshEnabled(env)) blockers.push(`${DEMAND_REFRESH_FLAG_ENV} is not "true"`);
  if (!groups.length) blockers.push("nothing is planned (no demand, no allowed source, or everything is fresh)");
  const union = (f: (p: RefreshPlan) => string[]) => [...new Set(groups.flatMap(g => f(g.plan)))];
  blockers.push(...applyBlockers(
    {
      missingSources: union(p => p.missingSources),
      disabledSources: union(p => p.disabledSources),
      worstCaseCredits,
      remainingCredits,
      overBudget: remainingCredits !== null && worstCaseCredits > remainingCredits,
    },
    { confirmCredits: opts.confirmCredits, sources: [...new Set(groups.map(g => g.sourceId))] },
    env,
  ));
  if (blockers.length) return { ...result, blockers };

  const results: RefreshResult[] = [];
  let stoppedEarly: string | null = null;
  for (const g of groups) {
    const r = await deps.refresh({ ...base(g.sourceId, g.pinhuntIds), apply: true, creditCeiling: g.plan.worstCaseCredits });
    results.push(r);
    if (!r.applied) {
      stoppedEarly = `${g.sourceId}: not applied (${r.blockers.join("; ")})`;
      break;
    }
    if (r.stoppedBy) {
      stoppedEarly = `${g.sourceId}: stopped (${r.stoppedBy})`;
      break;
    }
  }
  return {
    ...result,
    applied: results.some(r => r.applied),
    results,
    creditsSpent: results.reduce((n, r) => n + r.creditsSpent, 0),
    stoppedEarly,
  };
}

export function formatDemand(r: DemandRunResult, opts: DemandCliOptions): string[] {
  const out: string[] = [];
  out.push(opts.apply ? "Demand-led asking refresh: APPLY" : "Demand-led asking refresh: dry run (reads only; no provider calls, nothing written)");
  out.push(`${DEMAND_REFRESH_FLAG_ENV}: ${r.enabled ? "on" : "off (default)"}${!opts.apply && !r.enabled ? "; planned as if on, --apply will refuse" : ""}`);
  out.push(`Sources: ${r.requestedSources.length ? r.requestedSources.join(", ") : `none (set ${DEMAND_REFRESH_SOURCES_ENV} or --sources)`}`);
  for (const n of r.sourceNotes) out.push(`  ${n.sourceId}: ${n.note}`);
  out.push(`Demand signals: ${r.load.pinsWithSignals} pin(s), ${r.load.candidates} pin+market candidate(s)${r.load.truncated.length ? `; PARTIAL, cap reached: ${r.load.truncated.join(", ")}` : ""}`);
  if (r.load.notLoaded.length) out.push(`  Not recorded yet (counted as 0): ${r.load.notLoaded.join(", ")}`);
  out.push(`Planned searches: ${r.searches.length} (highest priority first)`);
  for (const s of r.searches.slice(0, 25)) {
    out.push(`  ${s.pinId} ${s.market} ${s.sourceId}  priority ${s.priority.toFixed(3)}  demand ${s.demand.toFixed(2)}  ${s.daysSince === null ? "never refreshed" : `${Math.round(s.daysSince)}d since last`} (interval ${s.intervalDays}d)`);
  }
  if (r.searches.length > 25) out.push(`  … and ${r.searches.length - 25} more`);
  for (const g of r.groups) {
    const cached = g.plan.pins.filter(p => p.cachedSources.length).length;
    out.push(`Refresh ${g.sourceId}: ${g.pinhuntIds.length} pin(s), ${g.plan.uniqueSearches} search(es), worst case ${g.plan.worstCaseCredits} credit(s)${cached ? `, ${cached} still fresh (cached)` : ""}`);
    if (g.plan.missingSources.length) out.push(`  no market_sources row (migration not applied?): ${g.plan.missingSources.join(", ")}; not priced`);
    if (g.plan.disabledSources.length) out.push(`  market_sources not enabled: ${g.plan.disabledSources.join(", ")}; --apply will refuse`);
  }
  out.push(`Worst case: ${r.worstCaseCredits} credit(s) in total${r.remainingCredits !== null ? `; ${r.remainingCredits} left this month (hard stop)` : ""}.`);
  if (r.blockers.length) {
    out.push("Not applied:");
    for (const b of r.blockers) out.push(`  - ${b}`);
  }
  if (!opts.apply) out.push(`To run it: ${DEMAND_REFRESH_FLAG_ENV}=true … --apply --confirm-credits ${r.worstCaseCredits} (the market refresh's own checks apply).`);
  if (r.applied) out.push(`Done: ${r.creditsSpent} paid search(es) sent across ${r.results.length} refresh run(s).`);
  if (r.stoppedEarly) out.push(`Stopped early: ${r.stoppedEarly}`);
  return out;
}
