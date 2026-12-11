/**
 * Valuation search experiment (#1118 part 3): scenarios, the credit planner,
 * the run gate and the 40-from-200 derivation. Pure: no I/O, no network.
 * Driven by artifacts/api-server/scripts/valuation-experiment/experiment.mjs.
 *
 *   A  title query     + 40 rows (today)
 *   B  title query     + 200 rows
 *   C  enriched query  + 40 rows  (+ title fallback when q1 finds nothing)
 *   D  enriched query  + 200 rows (+ fallback)
 */
import type { CataloguePin } from "@workspace/pin-repository";
import { normaliseQueryKey } from "../adapter";
import { buildEnglishQueries, buildEnrichedEnglishQueries, enrichedFallbackQueries } from "../queries";
import type { MarketQueryStrategy } from "../search-config";

export const SCENARIOS = ["A", "B", "C", "D"] as const;
export type Scenario = (typeof SCENARIOS)[number];

export interface ScenarioDef {
  strategy: MarketQueryStrategy;
  /** `count` sent; null = none (Soldgraph's default 40, today's request). */
  count: 200 | null;
  /** Rows the scenario sees (for truncation). */
  rows: 40 | 200;
  label: string;
}

export const SCENARIO_DEFS: Readonly<Record<Scenario, ScenarioDef>> = {
  A: { strategy: "title", count: null, rows: 40, label: "title query, 40 rows (today)" },
  B: { strategy: "title", count: 200, rows: 200, label: "title query, 200 rows" },
  C: { strategy: "enriched", count: null, rows: 40, label: "enriched query, 40 rows" },
  D: { strategy: "enriched", count: 200, rows: 200, label: "enriched query, 200 rows" },
};

/** In derive mode, the 40-row scenario each is truncated from. */
export const DERIVED_FROM: Readonly<Partial<Record<Scenario, Scenario>>> = { A: "B", C: "D" };

/** Absolute most credits any run may be approved for. */
export const HARD_CREDIT_CEILING = 1500;
/** Assumed share of enriched q1 searches that find nothing (19e §1.3), for the "expected" figure only. */
export const EXPECTED_FALLBACK_RATE = 0.4;
export const DEFAULT_VERIFY_PINS = 25;
/** Derived A/C are flagged invalid above this truncation mismatch rate. */
export const MAX_DERIVE_MISMATCH = 0.05;
/** Same (country, q) with a different count waits this long, in case Soldgraph's 15-minute cache ignores count. */
export const SAME_QUERY_SPACING_MS = 16 * 60_000;
export const USAGE_MAX_AGE_MS = 60 * 60_000;
export const MAX_CONCURRENCY = 2;
export const MAX_CALLS_PER_MINUTE = 50;

/**
 * Soldgraph pricing (docs read 11 Dec 2026). Plans are monthly; the allowance
 * is a rolling 30 days. PAYG top-ups never expire: $3 per 1,000 on any paid
 * plan (minimum 5,000), $10 per 1,000 without a plan. A cache hit costs 1.
 */
export const SOLDGRAPH_PLANS: Readonly<Record<string, { requests: number; usd: number }>> = {
  lite: { requests: 2_000, usd: 9 },
  starter: { requests: 5_000, usd: 19 },
  pro: { requests: 20_000, usd: 49 },
  business: { requests: 100_000, usd: 149 },
  scale: { requests: 350_000, usd: 499 },
};
export const PAYG_USD_PER_CREDIT_WITH_PLAN = 3 / 1000;
export const PAYG_USD_PER_CREDIT_NO_PLAN = 10 / 1000;

/** The two cost lines for the report: PAYG on a paid plan, and the plan's own effective rate. */
export function costRates(planName: string | null | undefined, overrideUsdPerCredit?: number | null): Array<{ label: string; usdPerCredit: number }> {
  const out = [{ label: "$3 / 1,000 (PAYG on a paid plan)", usdPerCredit: PAYG_USD_PER_CREDIT_WITH_PLAN }];
  if (overrideUsdPerCredit && overrideUsdPerCredit > 0) {
    out.push({ label: `$${overrideUsdPerCredit} per credit (given)`, usdPerCredit: overrideUsdPerCredit });
    return out;
  }
  const key = String(planName ?? "lite").toLowerCase().replace(/[^a-z]/g, "");
  const plan = SOLDGRAPH_PLANS[key] ?? SOLDGRAPH_PLANS.lite;
  const name = SOLDGRAPH_PLANS[key] ? key : "lite";
  out.push({ label: `${name[0].toUpperCase()}${name.slice(1)} plan $${plan.usd} / ${plan.requests.toLocaleString("en-GB")}`, usdPerCredit: plan.usd / plan.requests });
  return out;
}

export type SampleMarket = "US" | "UK";

export interface SamplePin {
  pinhuntId: string;
  /** pins.id; "" for fixture pins. */
  uuid: string;
  market: SampleMarket;
  /** The stratum the pin was drawn for. */
  stratum: string;
  /** Every stratum the pin belongs to. */
  tags: string[];
  /** Searched on Soldgraph before (market_price_requests or stored Soldgraph rows). */
  searchedBefore: boolean;
  pin: CataloguePin;
  /** Pin & Pop reference image (pin_images, source pin_and_pop), for the private validation page only. Absent in samples made before 11 Dec. */
  referenceImageUrl?: string;
}

export interface SampleFile {
  version: 1;
  seed: string;
  createdAt: string;
  /** "production" | "staging" | "fixture". */
  source: string;
  pins: SamplePin[];
}

// ─── Seeded randomness ───────────────────────────────────────────────────────

/** 32-bit FNV-1a of a string. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a small deterministic PRNG in [0, 1). */
export function seededRandom(seed: string): () => number {
  let a = hashString(seed);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates with a seeded generator; returns a new array. */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  const rnd = seededRandom(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ─── Queries per scenario ────────────────────────────────────────────────────

export const countryOf = (m: SampleMarket): "us" | "uk" => (m === "US" ? "us" : "uk");

export interface ScenarioSearch {
  q1: string | null;
  /** Run only when q1 returned no rows. */
  fallback: string | null;
}

/** The queries production would send for this pin and strategy (one query per source, as the refresh runs). */
export function scenarioSearch(pin: CataloguePin, strategy: MarketQueryStrategy): ScenarioSearch {
  if (strategy === "title") return { q1: buildEnglishQueries(pin, 1)[0] ?? null, fallback: null };
  const q1 = buildEnrichedEnglishQueries(pin, 1)[0] ?? null;
  const fb = enrichedFallbackQueries(pin)[0] ?? null;
  return { q1, fallback: q1 && fb && normaliseQueryKey(fb) !== normaliseQueryKey(q1) ? fb : null };
}

/** One billable Soldgraph request, identified the way Soldgraph's cache would see it. */
export function callKey(country: string, count: number | null, q: string): string {
  return `${country}|${count ?? "default"}|${normaliseQueryKey(q)}`;
}

/** The (country, q) part, shared by the 40- and 200-row versions of a search. */
export function queryKey(country: string, q: string): string {
  return `${country}|${normaliseQueryKey(q)}`;
}

// ─── Planner ─────────────────────────────────────────────────────────────────

export type PlanMode = "full" | "derived";

/** Soldgraph `country` values the experiments send. */
export type ExperimentCountry = "us" | "uk" | "fr";

export interface PlannedCall {
  key: string;
  country: ExperimentCountry;
  /** Soldgraph route; default the eBay sold route (#1118). */
  route?: string;
  /** Exact query params; default searchParams(call) for the eBay sold route. */
  params?: Record<string, string | number>;
  q: string;
  count: 200 | null;
  /** 1 if any pin uses it as its first search, else 2 (fallback only). */
  rank: 1 | 2;
  /** Runs only if a pin using it as a fallback had a first search with no rows. */
  conditional: boolean;
  scenarios: Scenario[];
  pinhuntIds: string[];
}

export interface PinScenarioPlan {
  pinhuntId: string;
  scenario: Scenario;
  /** Real searches (null key when the scenario has no query for the pin). */
  q1Key: string | null;
  fallbackKey: string | null;
  /** Derive mode: truncate this scenario's results instead of searching. */
  derivedFrom?: Scenario;
}

export interface PlanTotals {
  /** Unique requests if every fallback runs: what the gate checks. */
  worstCase: number;
  unconditional: number;
  conditional: number;
  /** unconditional + 40% of conditional (19e estimate). */
  expected: number;
  /** Credits each scenario would cost on its own, worst case, with no sharing (for cost per value). */
  standaloneWorstCase: Record<Scenario, number>;
  /** Requests shared between pins or scenarios (sent once). */
  shared: number;
}

export interface ExperimentPlan {
  mode: PlanMode;
  seed: string;
  pins: number;
  verifyPinIds: string[];
  calls: PlannedCall[];
  pinPlans: PinScenarioPlan[];
  totals: PlanTotals;
}

export interface PlanOptions {
  mode: PlanMode;
  seed: string;
  /** Derive mode: pins where A and C also run for real (default 25). */
  verifyPins?: number;
}

/** Pins (by id, seeded) whose A and C also run for real in derive mode. */
export function verifySubset(pins: readonly SamplePin[], n: number, seed: string): string[] {
  // Stratified by market so both arms are checked.
  const byMarket = new Map<string, SamplePin[]>();
  for (const p of pins) byMarket.set(p.market, [...(byMarket.get(p.market) ?? []), p]);
  const out: string[] = [];
  const total = pins.length || 1;
  for (const [m, list] of [...byMarket.entries()].sort()) {
    const take = Math.max(1, Math.round((n * list.length) / total));
    out.push(...seededShuffle(list.map(p => p.pinhuntId).sort(), `${seed}|verify|${m}`).slice(0, take));
  }
  return out.slice(0, Math.max(0, n));
}

export function planExperiment(pins: readonly SamplePin[], opts: PlanOptions): ExperimentPlan {
  const verifyPinIds = opts.mode === "derived" ? verifySubset(pins, opts.verifyPins ?? DEFAULT_VERIFY_PINS, opts.seed) : [];
  const verify = new Set(verifyPinIds);
  const calls = new Map<string, PlannedCall>();
  const pinPlans: PinScenarioPlan[] = [];
  const standalone: Record<Scenario, number> = { A: 0, B: 0, C: 0, D: 0 };
  let uses = 0;

  const add = (country: "us" | "uk", q: string, count: 200 | null, rank: 1 | 2, s: Scenario, pinhuntId: string): string => {
    uses += 1;
    const key = callKey(country, count, q);
    const c = calls.get(key);
    if (!c) {
      calls.set(key, { key, country, q, count, rank, conditional: rank === 2, scenarios: [s], pinhuntIds: [pinhuntId] });
    } else {
      if (rank === 1) {
        c.rank = 1;
        c.conditional = false;
      }
      if (!c.scenarios.includes(s)) c.scenarios.push(s);
      if (!c.pinhuntIds.includes(pinhuntId)) c.pinhuntIds.push(pinhuntId);
    }
    return key;
  };

  for (const p of pins) {
    const country = countryOf(p.market);
    for (const s of SCENARIOS) {
      const def = SCENARIO_DEFS[s];
      const search = scenarioSearch(p.pin, def.strategy);
      standalone[s] += (search.q1 ? 1 : 0) + (search.fallback ? 1 : 0);
      const runReal = opts.mode === "full" || !DERIVED_FROM[s] || verify.has(p.pinhuntId);
      if (runReal) {
        const q1Key = search.q1 ? add(country, search.q1, def.count, 1, s, p.pinhuntId) : null;
        const fallbackKey = search.fallback ? add(country, search.fallback, def.count, 2, s, p.pinhuntId) : null;
        pinPlans.push({ pinhuntId: p.pinhuntId, scenario: s, q1Key, fallbackKey });
      }
      if (opts.mode === "derived" && DERIVED_FROM[s]) {
        pinPlans.push({ pinhuntId: p.pinhuntId, scenario: s, q1Key: null, fallbackKey: null, derivedFrom: DERIVED_FROM[s] });
      }
    }
  }
  const list = [...calls.values()];
  const conditional = list.filter(c => c.conditional).length;
  const unconditional = list.length - conditional;
  return {
    mode: opts.mode,
    seed: opts.seed,
    pins: pins.length,
    verifyPinIds,
    calls: list,
    pinPlans,
    totals: {
      worstCase: list.length,
      unconditional,
      conditional,
      expected: Math.round(unconditional + EXPECTED_FALLBACK_RATE * conditional),
      standaloneWorstCase: standalone,
      shared: uses - list.length,
    },
  };
}

/** Plain-text planner summary for both modes, with the approval gate. */
export function formatPlanSummary(full: ExperimentPlan, derived: ExperimentPlan, sampleSource: string): string[] {
  const row = (p: ExperimentPlan) =>
    `  ${p.mode.padEnd(8)} worst case ${String(p.totals.worstCase).padStart(5)}  (unconditional ${p.totals.unconditional}, fallbacks ${p.totals.conditional}; expected ≈ ${p.totals.expected}; shared/deduped ${p.totals.shared})`;
  const s = full.totals.standaloneWorstCase;
  const us = full.calls.length ? new Set(full.calls.flatMap(c => (c.country === "us" ? c.pinhuntIds : []))).size : 0;
  return [
    `Valuation search experiment: plan (${full.pins} pins, sample: ${sampleSource}, seed "${full.seed}")`,
    `  US pins ${us}, UK pins ${full.pins - us}`,
    "",
    "FULL MODE (the default): all four scenarios searched independently.",
    "Credits (1 Soldgraph request per search at any count, cache hits included; every fallback assumed to run):",
    row(full),
    `Per scenario on its own (worst case, no sharing): A ${s.A}  B ${s.B}  C ${s.C}  D ${s.D}`,
    "",
    "Alternative, only with --derive-40-from-200 (A and C cut from B and D's first 40 rows):",
    row(derived),
    `  runs B and D for every pin, and A and C for real on ${derived.verifyPinIds.length} verification pins.`,
    "",
    "Approval gate (run refuses unless all hold):",
    `  --execute, --approved-by <name>, --max-credits N with N ≥ ledger spend + worst case still to send, and ≤ ${HARD_CREDIT_CEILING},`,
    `  a usage.json from the \`usage\` command less than 1 hour old with Soldgraph remaining + extra ≥ the worst case still to send,`,
    "  SOLDGRAPH_API_KEY set, and --out outside the repository. Nothing is written to any database.",
    "  Spend is counted on a crash-safe ledger in --out; it does not appear in the server's provider_usage until record-usage.",
  ];
}

// ─── Run gate ────────────────────────────────────────────────────────────────

export interface UsageSnapshot {
  checkedAt: string;
  plan?: string | null;
  used?: number | null;
  limit?: number | null;
  remaining?: number | null;
  extra_requests?: number | null;
  window?: string | null;
  error?: string;
}

/** Requests the account can still make: plan remaining + bought extra requests; null when unknown. */
export function availableRequests(u: UsageSnapshot | null | undefined): number | null {
  if (!u || u.error) return null;
  const r = typeof u.remaining === "number" && Number.isFinite(u.remaining) ? u.remaining : null;
  const x = typeof u.extra_requests === "number" && Number.isFinite(u.extra_requests) ? u.extra_requests : null;
  if (r === null && x === null) return null;
  return Math.max(0, r ?? 0) + Math.max(0, x ?? 0);
}

export interface GateInput {
  execute: boolean;
  approvedBy?: string | null;
  maxCredits?: number | null;
  plannedWorstCase: number;
  /** Credits already on the --out ledger (cumulative, unconfirmed intents included). Default 0. */
  alreadySpent?: number;
  /** Requests still to send if every fallback runs (calls with no ok result and not left unconfirmed). Default plannedWorstCase. */
  remainingWorstCase?: number;
  usage: UsageSnapshot | null;
  now: number;
  apiKeyPresent: boolean;
  /** True when --out resolves inside the repository. */
  outInsideRepo: boolean;
  /** Hard ceiling for this experiment (default HARD_CREDIT_CEILING). */
  ceiling?: number;
}

/** Every reason `run` must refuse, in order. Empty = allowed. */
export function runGateRefusals(g: GateInput): string[] {
  const out: string[] = [];
  if (!g.execute) out.push("--execute is required (without it nothing is sent)");
  if (!g.approvedBy || !/^[\p{L}][\p{L} .'-]{1,59}$/u.test(g.approvedBy.trim())) {
    out.push("--approved-by <name> is required: the maintainer who approved this spend");
  }
  const max = g.maxCredits;
  const ceiling = g.ceiling ?? HARD_CREDIT_CEILING;
  const spent = g.alreadySpent ?? 0;
  const toSend = g.remainingWorstCase ?? g.plannedWorstCase;
  if (max === null || max === undefined || !Number.isInteger(max) || max <= 0) {
    out.push("--max-credits <N> is required (a whole number)");
  } else {
    if (max < spent + toSend) {
      out.push(
        spent > 0
          ? `--max-credits ${max} is below ${spent} already spent (ledger) + ${toSend} still to send, worst case`
          : `--max-credits ${max} is below the plan's worst case of ${g.plannedWorstCase}`,
      );
    }
    if (max > ceiling) out.push(`--max-credits ${max} is above the hard ceiling of ${ceiling}`);
  }
  if (g.plannedWorstCase > ceiling) out.push(`the plan's worst case ${g.plannedWorstCase} is above the hard ceiling of ${ceiling}`);
  if (!g.usage) {
    out.push("no usage.json: run the `usage` command first (it checks the Soldgraph allowance)");
  } else {
    const at = Date.parse(g.usage.checkedAt);
    if (!Number.isFinite(at)) out.push("usage.json has no valid checkedAt time");
    else if (at > g.now + 60_000) out.push("usage.json is dated in the future");
    else if (g.now - at > USAGE_MAX_AGE_MS) out.push("usage.json is more than 1 hour old: run `usage` again");
    const avail = availableRequests(g.usage);
    if (avail === null) out.push("usage.json doesn't show the remaining allowance");
    else if (avail < toSend) out.push(`only ${avail} Soldgraph requests left (rolling 30 days + extra), the plan still needs up to ${toSend}`);
  }
  if (!g.apiKeyPresent) out.push("SOLDGRAPH_API_KEY is not set");
  if (g.outInsideRepo) out.push("--out must be a private folder outside the repository");
  return out;
}

// ─── Derive 40 from 200 ──────────────────────────────────────────────────────

/** The first `n` rows: what a 40-row page of the same search and sort should hold. */
export function truncateRows<T>(rows: readonly T[], n: number): T[] {
  return rows.slice(0, Math.max(0, n));
}

/** Item id of a raw Soldgraph row (same fields the adapter reads), or null. */
export function rawItemId(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return null;
  const r = row as Record<string, unknown>;
  for (const k of ["item_id", "id", "listing_id", "external_id"]) {
    const v = r[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

export interface TruncationCheck {
  pinhuntId: string;
  scenario: Scenario;
  /** The derived (truncated) and the real 40-row result list the same item ids. */
  same: boolean;
  /** |intersection| / |union| of item ids (1 when both empty). */
  overlap: number;
}

/** Compare a real 40-row result with the first 40 rows of the 200-row one. */
export function compareTruncation(real: readonly unknown[], derived: readonly unknown[]): { same: boolean; overlap: number } {
  const a = new Set(real.map(rawItemId).filter((x): x is string => x !== null));
  const b = new Set(derived.map(rawItemId).filter((x): x is string => x !== null));
  const inter = [...a].filter(x => b.has(x)).length;
  const union = new Set([...a, ...b]).size;
  return { same: inter === a.size && inter === b.size, overlap: union === 0 ? 1 : inter / union };
}

export function mismatchRate(checks: readonly TruncationCheck[]): { rate: number; checked: number; mismatched: number; meanOverlap: number; valid: boolean } {
  const mismatched = checks.filter(c => !c.same).length;
  const rate = checks.length ? mismatched / checks.length : 0;
  const meanOverlap = checks.length ? checks.reduce((n, c) => n + c.overlap, 0) / checks.length : 1;
  return { rate, checked: checks.length, mismatched, meanOverlap, valid: checks.length > 0 && rate <= MAX_DERIVE_MISMATCH };
}

// ─── Scheduling (cache hygiene) ──────────────────────────────────────────────

/**
 * Order: first searches before fallbacks, 200-row before 40-row. A call
 * whose (country, q) was sent with a different count less than
 * SAME_QUERY_SPACING_MS ago waits, so a 40-row search can never be served
 * from (or charged as) the 200-row one's cache entry.
 */
export function orderCalls(calls: readonly PlannedCall[]): PlannedCall[] {
  const rank = (c: PlannedCall) => (c.conditional ? 2 : 0) + (c.count === 200 ? 0 : 1);
  return [...calls].sort((a, b) => rank(a) - rank(b) || a.key.localeCompare(b.key));
}

/** Same route + (country, q): what Soldgraph's cache would share. */
const spacingKey = (c: Pick<PlannedCall, "route" | "country" | "q">) => `${c.route ?? ""}|${queryKey(c.country, c.q)}`;

export class CallScheduler {
  private queue: PlannedCall[];
  private sentAt = new Map<string, { count: number | null; at: number }[]>();

  constructor(calls: readonly PlannedCall[], private readonly spacingMs = SAME_QUERY_SPACING_MS) {
    this.queue = orderCalls(calls);
  }

  get pending(): number {
    return this.queue.length;
  }

  /** Earliest time `c` may be sent. */
  readyAt(c: PlannedCall): number {
    let t = 0;
    for (const s of this.sentAt.get(spacingKey(c)) ?? []) {
      if (s.count !== c.count) t = Math.max(t, s.at + this.spacingMs);
    }
    return t;
  }

  /** The next call ready at `now` (removed from the queue), or the time to wait until one is. */
  next(now: number): { call: PlannedCall } | { waitUntil: number } | null {
    if (!this.queue.length) return null;
    let earliest = Infinity;
    for (let i = 0; i < this.queue.length; i++) {
      const t = this.readyAt(this.queue[i]);
      if (t <= now) {
        const [call] = this.queue.splice(i, 1);
        this.markSent(call, now);
        return { call };
      }
      earliest = Math.min(earliest, t);
    }
    return { waitUntil: earliest };
  }

  /** Queue more calls (the fallbacks found to be needed after the first pass). */
  add(calls: readonly PlannedCall[]): void {
    this.queue = orderCalls([...this.queue, ...calls]);
  }

  /** Drop calls that turned out not to be needed (fallbacks after rows were found). */
  drop(pred: (c: PlannedCall) => boolean): number {
    const before = this.queue.length;
    this.queue = this.queue.filter(c => !pred(c));
    return before - this.queue.length;
  }

  markSent(c: PlannedCall, at: number): void {
    const k = spacingKey(c);
    this.sentAt.set(k, [...(this.sentAt.get(k) ?? []), { count: c.count, at }]);
  }
}
