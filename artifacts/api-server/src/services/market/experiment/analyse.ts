/**
 * Offline analysis of the valuation search experiment (#1118 part 3).
 *
 * Every raw row goes through the production path: mapEbaySoldRow (adapter
 * checks, region provenance), per-item dedupe, matchListing v2 against the
 * pin's catalogue record, then valuation v2 (computeMarketValuation) on the
 * accepted rows. No network, no database.
 */
import type { CataloguePin } from "@workspace/pin-repository";
import type { NormalisedListing } from "../adapter";
import { isRawRow } from "../adapters/normalise";
import { EBAY_SOLD_SOURCE_IDS, mapEbaySoldRow } from "../adapters/soldgraph-ebay-sold";
import { COUNTRY_MARKET } from "../adapters/soldgraph-common";
import { matchListing, type MatchResult } from "../matching";
import { NEAR_MISS_REASONS } from "../refresh/refresh";
import { nearMissCap } from "../search-config";
import { computeMarketValuation, type ConfidenceBand, type MarketValuationV2 } from "../valuation-v2";
import { toEvidence } from "../valuation-v2-service";
import {
  MAX_DERIVE_MISMATCH,
  SCENARIOS,
  SCENARIO_DEFS,
  compareTruncation,
  countryOf,
  mismatchRate,
  seededRandom,
  seededShuffle,
  truncateRows,
  type ExperimentPlan,
  type PinScenarioPlan,
  type SamplePin,
  type Scenario,
  type TruncationCheck,
} from "./core";
import type { CallResult } from "./runner";

// ─── Per pin and scenario ────────────────────────────────────────────────────

export interface ScenarioRows {
  status: "ok" | "failed" | "missing";
  rows: unknown[];
  /** The first search found nothing and the fallback's rows are used. */
  usedFallback: boolean;
  /** Credits this scenario costs for the pin on its own (1, or 2 with a fallback). */
  credits: number;
  /** Real calls behind it (none when derived). */
  latencies: number[];
  /** Raw rows the first search returned (page fullness). */
  q1RowCount: number;
  derived: boolean;
  cacheHits: number;
}

function realRows(pp: PinScenarioPlan, results: ReadonlyMap<string, CallResult>): ScenarioRows {
  if (!pp.q1Key) return { status: "missing", rows: [], usedFallback: false, credits: 0, latencies: [], q1RowCount: 0, derived: false, cacheHits: 0 };
  const q1 = results.get(pp.q1Key);
  if (!q1) return { status: "missing", rows: [], usedFallback: false, credits: 0, latencies: [], q1RowCount: 0, derived: false, cacheHits: 0 };
  if (!q1.ok) return { status: "failed", rows: [], usedFallback: false, credits: 1, latencies: [q1.latencyMs], q1RowCount: 0, derived: false, cacheHits: 0 };
  if (q1.rowCount > 0 || !pp.fallbackKey) {
    return { status: "ok", rows: q1.rows, usedFallback: false, credits: 1, latencies: [q1.latencyMs], q1RowCount: q1.rowCount, derived: false, cacheHits: q1.cacheHit ? 1 : 0 };
  }
  const fb = results.get(pp.fallbackKey);
  if (!fb) return { status: "missing", rows: [], usedFallback: true, credits: 1, latencies: [q1.latencyMs], q1RowCount: 0, derived: false, cacheHits: 0 };
  if (!fb.ok) return { status: "failed", rows: [], usedFallback: true, credits: 2, latencies: [q1.latencyMs, fb.latencyMs], q1RowCount: 0, derived: false, cacheHits: 0 };
  return {
    status: "ok", rows: fb.rows, usedFallback: true, credits: 2, latencies: [q1.latencyMs, fb.latencyMs], q1RowCount: 0, derived: false,
    cacheHits: (q1.cacheHit ? 1 : 0) + (fb.cacheHit ? 1 : 0),
  };
}

/** A 40-row scenario from its 200-row twin: first 40 rows of whichever search it would have used. */
export function deriveRows(from: ScenarioRows, rows: number): ScenarioRows {
  return { ...from, rows: truncateRows(from.rows, rows), latencies: [], derived: true, cacheHits: 0, q1RowCount: Math.min(from.q1RowCount, rows) };
}

/** Rows each pin sees in each scenario (derived ones truncated from their twin). */
export function scenarioRows(plan: ExperimentPlan, results: ReadonlyMap<string, CallResult>): Map<string, Map<Scenario, ScenarioRows>> {
  const out = new Map<string, Map<Scenario, ScenarioRows>>();
  const set = (pin: string, s: Scenario, r: ScenarioRows) => {
    const m = out.get(pin) ?? new Map<Scenario, ScenarioRows>();
    m.set(s, r);
    out.set(pin, m);
  };
  for (const pp of plan.pinPlans) if (!pp.derivedFrom) set(pp.pinhuntId, pp.scenario, realRows(pp, results));
  for (const pp of plan.pinPlans) {
    if (!pp.derivedFrom) continue;
    const twin = out.get(pp.pinhuntId)?.get(pp.derivedFrom);
    // Derived results replace a verification pin's real ones, so every pin is treated alike.
    set(pp.pinhuntId, pp.scenario, twin ? deriveRows(twin, SCENARIO_DEFS[pp.scenario].rows) : { status: "missing", rows: [], usedFallback: false, credits: 0, latencies: [], q1RowCount: 0, derived: true, cacheHits: 0 });
  }
  return out;
}

/** Verification pins: real A/C against A/C truncated from B/D. */
export function truncationChecks(plan: ExperimentPlan, results: ReadonlyMap<string, CallResult>): TruncationCheck[] {
  if (plan.mode !== "derived") return [];
  const real = new Map<string, ScenarioRows>();
  for (const pp of plan.pinPlans) if (!pp.derivedFrom) real.set(`${pp.pinhuntId}|${pp.scenario}`, realRows(pp, results));
  const out: TruncationCheck[] = [];
  for (const id of plan.verifyPinIds) {
    for (const s of ["A", "C"] as const) {
      const r = real.get(`${id}|${s}`);
      const twin = real.get(`${id}|${s === "A" ? "B" : "D"}`);
      if (!r || !twin || r.status !== "ok" || twin.status !== "ok") continue;
      const d = deriveRows(twin, 40);
      out.push({ pinhuntId: id, scenario: s, ...compareTruncation(r.rows, d.rows) });
    }
  }
  return out;
}

export interface Judged {
  listing: NormalisedListing;
  match: MatchResult;
}

export interface PinOutcome {
  pinhuntId: string;
  scenario: Scenario;
  status: ScenarioRows["status"];
  rawRows: number;
  uniqueListings: number;
  accepted: Judged[];
  validSales: number;
  rejected: Record<string, number>;
  nearMisses: number;
  /** Rows the refresh would store (accepted + near-misses under the cap for this page size). */
  storedRows: number;
  valuation: MarketValuationV2 | null;
  band: ConfidenceBand;
  credits: number;
  usedFallback: boolean;
  latencies: number[];
  pageFull: boolean;
  derived: boolean;
  cacheHits: number;
}

/** Match and value one pin's rows exactly as the refresh would. */
export function evaluatePin(pin: SamplePin, s: Scenario, rows: ScenarioRows, now: number): PinOutcome {
  const country = countryOf(pin.market);
  const { market, currency } = COUNTRY_MARKET[country];
  const ctx = { sourceId: EBAY_SOLD_SOURCE_IDS[country], market, currency, lang: "en" as const, now, country, locationFilter: "domestic" as const };
  const rejected: Record<string, number> = {};
  const bump = (r: string) => (rejected[r] = (rejected[r] ?? 0) + 1);
  const seen = new Set<string>();
  const accepted: Judged[] = [];
  let nearMisses = 0;
  for (const raw of rows.rows) {
    if (!isRawRow(raw)) {
      bump("invalid_row");
      continue;
    }
    const out = mapEbaySoldRow(raw, ctx);
    if (typeof out === "string") {
      bump(out);
      continue;
    }
    if (seen.has(out.externalId)) {
      bump("duplicate");
      continue;
    }
    seen.add(out.externalId);
    const match = matchListing(pin.pin, out.title, { mode: "v2", lang: "en" });
    if (match.accepted) accepted.push({ listing: out, match });
    else {
      bump(match.rejectionReason ?? "unknown");
      if (match.rejectionReason && NEAR_MISS_REASONS.has(match.rejectionReason)) nearMisses += 1;
    }
  }
  const evidence = accepted.map(a => toEvidence({ listing: a.listing, market, evidenceType: "sold", match: a.match }));
  const valuation = rows.status === "ok" ? computeMarketValuation(market, evidence, { now }) : null;
  const cap = nearMissCap({ SOLDGRAPH_SOLD_COUNT: String(SCENARIO_DEFS[s].rows) });
  return {
    pinhuntId: pin.pinhuntId,
    scenario: s,
    status: rows.status,
    rawRows: rows.rows.length,
    uniqueListings: seen.size,
    accepted,
    validSales: accepted.filter(a => a.listing.price !== null).length,
    rejected,
    nearMisses,
    storedRows: accepted.length + (cap === null ? nearMisses : Math.min(cap, nearMisses)),
    valuation,
    band: valuation?.confidence.band ?? "insufficient",
    credits: rows.credits,
    usedFallback: rows.usedFallback,
    latencies: rows.latencies,
    pageFull: rows.q1RowCount >= SCENARIO_DEFS[s].rows,
    derived: rows.derived,
    cacheHits: rows.cacheHits,
  };
}

// ─── Statistics ──────────────────────────────────────────────────────────────

export function quantile(values: readonly number[], q: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

const mean = (v: readonly number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);

/** Two-sided exact McNemar p-value from the discordant pair counts. */
export function mcnemarExactP(b: number, c: number): number {
  const n = b + c;
  if (n === 0) return 1;
  const k = Math.min(b, c);
  let logC = 0; // log C(n, 0)
  let tail = 0;
  for (let i = 0; i <= k; i++) {
    if (i > 0) logC += Math.log(n - i + 1) - Math.log(i);
    tail += Math.exp(logC - n * Math.LN2);
  }
  return Math.min(1, 2 * tail);
}

export interface PairedResult {
  n: number;
  meanX: number;
  meanY: number;
  /** meanY − meanX. */
  diff: number;
  ciLow: number;
  ciHigh: number;
  /** Binary metrics: pins where only X / only Y is 1. */
  xOnly: number;
  yOnly: number;
  mcnemarP: number | null;
}

/** Paired comparison with a seeded percentile bootstrap (95%) over pins. */
export function pairedComparison(xs: readonly number[], ys: readonly number[], seed: string, resamples = 2000): PairedResult {
  const n = Math.min(xs.length, ys.length);
  const d = Array.from({ length: n }, (_, i) => ys[i] - xs[i]);
  const rnd = seededRandom(seed);
  const boots: number[] = [];
  for (let b = 0; b < (n ? resamples : 0); b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += d[Math.floor(rnd() * n)];
    boots.push(sum / n);
  }
  const binary = [...xs.slice(0, n), ...ys.slice(0, n)].every(v => v === 0 || v === 1);
  const xOnly = binary ? d.filter(v => v < 0).length : 0;
  const yOnly = binary ? d.filter(v => v > 0).length : 0;
  return {
    n,
    meanX: mean(xs.slice(0, n)),
    meanY: mean(ys.slice(0, n)),
    diff: mean(d),
    ciLow: quantile(boots, 0.025) ?? 0,
    ciHigh: quantile(boots, 0.975) ?? 0,
    xOnly,
    yOnly,
    mcnemarP: binary ? mcnemarExactP(xOnly, yOnly) : null,
  };
}

// ─── Validation (manual accuracy) ────────────────────────────────────────────

export const VALIDATION_COLUMNS = [
  "id", "scenarios", "pinhunt_id", "market", "pin_title", "pin_set", "pin_origin", "pin_edition", "pin_le_size", "pin_year",
  "pin_image_url", "listing_title", "listing_price", "currency", "sold_date", "listing_url", "judgement", "notes",
] as const;

export function toCsv(rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): string {
  const cell = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map(r => r.map(cell).join(",")).join("\n") + "\n";
}

export function parseCsv(text: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      out.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    out.push(row);
  }
  return out.filter(r => r.some(c => c.trim() !== ""));
}

export const validationId = (pinhuntId: string, externalId: string) => `${pinhuntId}|${externalId}`;

/**
 * A seeded sample of accepted listings, round-robin across scenarios, one
 * row per (pin, listing) whichever scenarios found it, so one judgement
 * covers every scenario containing it.
 */
export function validationSample(outcomes: readonly PinOutcome[], pins: ReadonlyMap<string, SamplePin>, seed: string, total = 150): string[][] {
  const byId = new Map<string, { o: PinOutcome; a: Judged; scenarios: Set<Scenario> }>();
  const perScenario = new Map<Scenario, string[]>();
  for (const o of outcomes) {
    for (const a of o.accepted) {
      const id = validationId(o.pinhuntId, a.listing.externalId);
      const cur = byId.get(id);
      if (cur) cur.scenarios.add(o.scenario);
      else byId.set(id, { o, a, scenarios: new Set([o.scenario]) });
      perScenario.set(o.scenario, [...(perScenario.get(o.scenario) ?? []), id]);
    }
  }
  const queues = SCENARIOS.map(s => seededShuffle([...new Set(perScenario.get(s) ?? [])].sort(), `${seed}|validation|${s}`));
  const chosen: string[] = [];
  const taken = new Set<string>();
  for (let progressed = true; progressed && chosen.length < total;) {
    progressed = false;
    for (const q of queues) {
      while (q.length && taken.has(q[0])) q.shift();
      const id = q.shift();
      if (id === undefined) continue;
      progressed = true;
      taken.add(id);
      chosen.push(id);
      if (chosen.length >= total) break;
    }
  }
  const rows: string[][] = [[...VALIDATION_COLUMNS]];
  for (const id of chosen) {
    const { o, a, scenarios } = byId.get(id)!;
    const p: CataloguePin | undefined = pins.get(o.pinhuntId)?.pin;
    rows.push([
      id, [...scenarios].sort().join(" "), o.pinhuntId, pins.get(o.pinhuntId)?.market ?? "", p?.title ?? "", p?.collection ?? "",
      p?.origin ?? "", p?.edition ?? "", p?.limitedEditionSize != null ? String(p.limitedEditionSize) : "",
      p?.releaseYear != null ? String(p.releaseYear) : "", p?.imageUrl ?? "", a.listing.title,
      a.listing.price !== null ? String(a.listing.price) : "", a.listing.currency, a.listing.soldDate ?? "", a.listing.url ?? "", "", "",
    ]);
  }
  return rows;
}

export type Judgement = "correct" | "wrong" | "unsure";

/** Judgements from a filled-in validation.csv: id → correct | wrong | unsure (blank rows ignored). */
export function readJudgements(csv: string): Map<string, Judgement> {
  const rows = parseCsv(csv);
  const head = rows[0] ?? [];
  const idCol = head.indexOf("id");
  const jCol = head.indexOf("judgement");
  const out = new Map<string, Judgement>();
  if (idCol < 0 || jCol < 0) return out;
  for (const r of rows.slice(1)) {
    const v = (r[jCol] ?? "").trim().toLowerCase();
    const j: Judgement | null = /^(correct|c|y|yes|1|right|ok)$/.test(v) ? "correct" : /^(wrong|w|n|no|0|incorrect)$/.test(v) ? "wrong" : v ? "unsure" : null;
    if (j && r[idCol]) out.set(r[idCol], j);
  }
  return out;
}

export interface Accuracy {
  judged: number;
  correct: number;
  precision: number | null;
}

function accuracyOf(ids: readonly string[], judgements: ReadonlyMap<string, Judgement>): Accuracy {
  let judged = 0;
  let correct = 0;
  for (const id of new Set(ids)) {
    const j = judgements.get(id);
    if (j === "correct" || j === "wrong") {
      judged += 1;
      if (j === "correct") correct += 1;
    }
  }
  return { judged, correct, precision: judged ? correct / judged : null };
}

// ─── Report ──────────────────────────────────────────────────────────────────

export interface ScenarioStats {
  scenario: Scenario;
  pins: number;
  pinsOk: number;
  rawRows: number;
  pageFullShare: number;
  uniqueListings: number;
  accepted: number;
  rejected: number;
  rejectionReasons: Record<string, number>;
  pinsWithSale: number;
  salesPerPinMedian: number | null;
  salesPerPinMean: number;
  bands: Record<ConfidenceBand, number>;
  medHigh: number;
  latencyP50: number | null;
  latencyP90: number | null;
  credits: number;
  fallbacksUsed: number;
  cacheHits: number;
  storedRowsPerPin: number;
  creditsPerMedHigh: number | null;
  accuracy: Accuracy | null;
  accuracyByBand: Partial<Record<ConfidenceBand, Accuracy>>;
  accurateMedHigh: number | null;
  creditsPerAccurateMedHigh: number | null;
}

export function scenarioStats(s: Scenario, outcomes: readonly PinOutcome[], judgements?: ReadonlyMap<string, Judgement>): ScenarioStats {
  const os = outcomes.filter(o => o.scenario === s);
  const ok = os.filter(o => o.status === "ok");
  const reasons: Record<string, number> = {};
  for (const o of ok) for (const [k, v] of Object.entries(o.rejected)) reasons[k] = (reasons[k] ?? 0) + v;
  const bands: Record<ConfidenceBand, number> = { insufficient: 0, low: 0, medium: 0, high: 0 };
  for (const o of ok) bands[o.band] += 1;
  const sales = ok.map(o => o.validSales);
  const lat = os.flatMap(o => o.latencies);
  const credits = os.reduce((n, o) => n + o.credits, 0);
  const medHigh = bands.medium + bands.high;
  let accuracy: Accuracy | null = null;
  const accuracyByBand: Partial<Record<ConfidenceBand, Accuracy>> = {};
  let accurateMedHigh: number | null = null;
  if (judgements && judgements.size) {
    const idsOf = (list: readonly PinOutcome[]) => list.flatMap(o => o.accepted.map(a => validationId(o.pinhuntId, a.listing.externalId)));
    accuracy = accuracyOf(idsOf(ok), judgements);
    for (const b of ["low", "medium", "high"] as const) accuracyByBand[b] = accuracyOf(idsOf(ok.filter(o => o.band === b)), judgements);
    const mh = accuracyOf(idsOf(ok.filter(o => o.band === "medium" || o.band === "high")), judgements);
    const p = mh.precision ?? accuracy.precision;
    accurateMedHigh = p === null ? null : medHigh * p;
  }
  return {
    scenario: s,
    pins: os.length,
    pinsOk: ok.length,
    rawRows: ok.reduce((n, o) => n + o.rawRows, 0),
    pageFullShare: ok.length ? ok.filter(o => o.pageFull).length / ok.length : 0,
    uniqueListings: ok.reduce((n, o) => n + o.uniqueListings, 0),
    accepted: ok.reduce((n, o) => n + o.accepted.length, 0),
    rejected: Object.values(reasons).reduce((a, b) => a + b, 0),
    rejectionReasons: reasons,
    pinsWithSale: ok.filter(o => o.validSales > 0).length,
    salesPerPinMedian: quantile(sales, 0.5),
    salesPerPinMean: mean(sales),
    bands,
    medHigh,
    latencyP50: quantile(lat, 0.5),
    latencyP90: quantile(lat, 0.9),
    credits,
    fallbacksUsed: os.filter(o => o.usedFallback).length,
    cacheHits: os.reduce((n, o) => n + o.cacheHits, 0),
    storedRowsPerPin: ok.length ? ok.reduce((n, o) => n + o.storedRows, 0) / ok.length : 0,
    creditsPerMedHigh: medHigh ? credits / medHigh : null,
    accuracy,
    accuracyByBand,
    accurateMedHigh,
    creditsPerAccurateMedHigh: accurateMedHigh ? credits / accurateMedHigh : null,
  };
}

export const COMPARISONS: ReadonlyArray<{ x: Scenario; y: Scenario; effect: "query" | "count" }> = [
  { x: "A", y: "C", effect: "query" },
  { x: "B", y: "D", effect: "query" },
  { x: "A", y: "B", effect: "count" },
  { x: "C", y: "D", effect: "count" },
];

export interface Comparison {
  x: Scenario;
  y: Scenario;
  effect: "query" | "count";
  anySale: PairedResult;
  medHigh: PairedResult;
  salesPerPin: PairedResult;
  /** Pins whose valuation changed materially (band change, value appears/disappears, or fair moved >25%). */
  materialChanges: number;
}

/** Fair moved more than 25%, the band changed, or a value appeared/disappeared. */
export function materialChange(x: PinOutcome, y: PinOutcome): boolean {
  if (x.band !== y.band) return true;
  const fx = x.valuation?.fair ?? null;
  const fy = y.valuation?.fair ?? null;
  if ((fx === null) !== (fy === null)) return true;
  if (fx !== null && fy !== null && fx > 0) return Math.abs(fy - fx) / fx > 0.25;
  return false;
}

export function compare(outcomes: readonly PinOutcome[], x: Scenario, y: Scenario, effect: "query" | "count", seed: string, pinFilter?: (id: string) => boolean): Comparison {
  const by = (s: Scenario) => new Map(outcomes.filter(o => o.scenario === s && o.status === "ok").map(o => [o.pinhuntId, o]));
  const X = by(x);
  const Y = by(y);
  const ids = [...X.keys()].filter(id => Y.has(id) && (!pinFilter || pinFilter(id))).sort();
  const pick = (m: Map<string, PinOutcome>, f: (o: PinOutcome) => number) => ids.map(id => f(m.get(id)!));
  const anyS = (o: PinOutcome) => (o.validSales > 0 ? 1 : 0);
  const mh = (o: PinOutcome) => (o.band === "medium" || o.band === "high" ? 1 : 0);
  return {
    x, y, effect,
    anySale: pairedComparison(pick(X, anyS), pick(Y, anyS), `${seed}|${x}${y}|any`),
    medHigh: pairedComparison(pick(X, mh), pick(Y, mh), `${seed}|${x}${y}|mh`),
    salesPerPin: pairedComparison(pick(X, o => o.validSales), pick(Y, o => o.validSales), `${seed}|${x}${y}|n`),
    materialChanges: ids.filter(id => materialChange(X.get(id)!, Y.get(id)!)).length,
  };
}

export interface Analysis {
  stats: Record<Scenario, ScenarioStats>;
  strata: Array<{ stratum: string; stats: Record<Scenario, Pick<ScenarioStats, "pinsOk" | "pinsWithSale" | "medHigh" | "accepted" | "rawRows">> }>;
  comparisons: Comparison[];
  /** Same comparisons, never-searched pins only (19e: "if B wins on new pins only"). */
  comparisonsNew: Comparison[];
  truncation: ReturnType<typeof mismatchRate> | null;
  derivedInvalid: boolean;
  outcomes: PinOutcome[];
  decision: string[];
}

export function analyse(
  sample: readonly SamplePin[],
  plan: ExperimentPlan,
  results: ReadonlyMap<string, CallResult>,
  opts: { now: number; seed: string; judgements?: ReadonlyMap<string, Judgement> },
): Analysis {
  const rows = scenarioRows(plan, results);
  const outcomes: PinOutcome[] = [];
  for (const p of sample) {
    const m = rows.get(p.pinhuntId);
    for (const s of SCENARIOS) {
      const r = m?.get(s);
      if (r) outcomes.push(evaluatePin(p, s, r, opts.now));
    }
  }
  const stats = Object.fromEntries(SCENARIOS.map(s => [s, scenarioStats(s, outcomes, opts.judgements)])) as Record<Scenario, ScenarioStats>;
  const strataNames = [...new Set(sample.flatMap(p => [p.stratum, p.searchedBefore ? "searched" : "never_searched", `market_${p.market}`]))].sort();
  const strata = strataNames.map(name => {
    const ids = new Set(sample.filter(p => p.stratum === name || (name === "searched" && p.searchedBefore) || (name === "never_searched" && !p.searchedBefore) || name === `market_${p.market}`).map(p => p.pinhuntId));
    const sub = outcomes.filter(o => ids.has(o.pinhuntId));
    return {
      stratum: name,
      stats: Object.fromEntries(SCENARIOS.map(s => {
        const st = scenarioStats(s, sub);
        return [s, { pinsOk: st.pinsOk, pinsWithSale: st.pinsWithSale, medHigh: st.medHigh, accepted: st.accepted, rawRows: st.rawRows }];
      })) as Analysis["strata"][number]["stats"],
    };
  });
  const comparisons = COMPARISONS.map(c => compare(outcomes, c.x, c.y, c.effect, opts.seed));
  const fresh = new Set(sample.filter(p => !p.searchedBefore).map(p => p.pinhuntId));
  const comparisonsNew = COMPARISONS.map(c => compare(outcomes, c.x, c.y, c.effect, opts.seed, id => fresh.has(id)));
  const checks = truncationChecks(plan, results);
  const truncation = plan.mode === "derived" ? mismatchRate(checks) : null;
  const derivedInvalid = truncation !== null && !truncation.valid;
  const decision = decide(stats, comparisons, comparisonsNew, derivedInvalid);
  return { stats, strata, comparisons, comparisonsNew, truncation, derivedInvalid, outcomes, decision };
}

// ─── Decision rule (19e §7, four scenarios) ──────────────────────────────────

export const DECISION_RULE = [
  "Decision rule (launch-audit 19e §7, adjusted to four scenarios):",
  "  Query effect (C vs A at 40 rows, D vs B at 200 rows): adopt the enriched query when ALL hold:",
  "    (a) pins with ≥1 valid sale improve by ≥5 pp absolute, paired McNemar p < 0.05;",
  "    (b) precision of accepted rows (manual validation) is ≥95% and no more than 2 pp below the title query;",
  "    (c) credits per medium/high valuation are ≤1.5× the title query's.",
  "  Count effect (B vs A, D vs C): count=200 costs no extra credits. Adopt it when pins with ≥1 valid sale",
  "    do not fall (bootstrap 95% CI lower bound ≥ −1 pp), precision is no more than 2 pp lower, and stored rows",
  "    per pin stay within the near-miss cap budget.",
  "  Pick D if both effects pass, B if only the count does, C if only the query does, otherwise keep A.",
  "  If the enriched query wins on never-searched pins only, use it for new pins and the title query for re-searches.",
  `  Derive mode: if more than ${MAX_DERIVE_MISMATCH * 100}% of verification pins differ between real and truncated 40-row results, A/C are invalid and no 40-row decision is made.`,
];

const pp = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)} pp`;

function queryPasses(stats: Record<Scenario, ScenarioStats>, c: Comparison): { pass: boolean | null; why: string } {
  const a = c.anySale.diff >= 0.05 && (c.anySale.mcnemarP ?? 1) < 0.05;
  const px = stats[c.x].accuracy?.precision ?? null;
  const py = stats[c.y].accuracy?.precision ?? null;
  const cx = stats[c.x].creditsPerMedHigh;
  const cy = stats[c.y].creditsPerMedHigh;
  const costOk = cy !== null && (cx === null || cy <= 1.5 * cx);
  const why = `(a) ${pp(c.anySale.diff)}, p=${(c.anySale.mcnemarP ?? 1).toFixed(3)} ${a ? "pass" : "fail"}; (b) precision ${py === null ? "pending validation" : `${(py * 100).toFixed(1)}% vs ${px === null ? "?" : `${(px * 100).toFixed(1)}%`}`}; (c) credits/med-high ${cy?.toFixed(2) ?? "n/a"} vs ${cx?.toFixed(2) ?? "n/a"} ${costOk ? "pass" : "fail"}`;
  if (!a || !costOk) return { pass: false, why };
  if (px === null || py === null) return { pass: null, why };
  return { pass: py >= 0.95 && py >= px - 0.02, why };
}

function countPasses(stats: Record<Scenario, ScenarioStats>, c: Comparison): { pass: boolean | null; why: string } {
  const noHarm = c.anySale.ciLow >= -0.01;
  const px = stats[c.x].accuracy?.precision ?? null;
  const py = stats[c.y].accuracy?.precision ?? null;
  const why = `≥1 sale ${pp(c.anySale.diff)} (95% CI ${pp(c.anySale.ciLow)} to ${pp(c.anySale.ciHigh)}) ${noHarm ? "no harm" : "possible harm"}; med/high ${pp(c.medHigh.diff)}; precision ${py === null ? "pending validation" : `${(py * 100).toFixed(1)}%`}; stored rows/pin ${stats[c.y].storedRowsPerPin.toFixed(1)} vs ${stats[c.x].storedRowsPerPin.toFixed(1)}`;
  if (!noHarm) return { pass: false, why };
  if (px === null || py === null) return { pass: null, why };
  return { pass: py >= px - 0.02, why };
}

export function decide(stats: Record<Scenario, ScenarioStats>, comps: readonly Comparison[], compsNew: readonly Comparison[], derivedInvalid: boolean): string[] {
  const get = (x: Scenario, y: Scenario, list = comps) => list.find(c => c.x === x && c.y === y)!;
  const lines: string[] = [];
  const verdict = (p: boolean | null) => (p === null ? "PENDING (needs manual validation)" : p ? "PASS" : "FAIL");
  const results: Record<string, boolean | null> = {};
  for (const [x, y, kind] of [["A", "C", "query"], ["B", "D", "query"], ["A", "B", "count"], ["C", "D", "count"]] as const) {
    const usesDerived = derivedInvalid && ([x, y] as Scenario[]).some(v => v === "A" || v === "C");
    const r = kind === "query" ? queryPasses(stats, get(x, y)) : countPasses(stats, get(x, y));
    results[`${x}${y}`] = usesDerived ? null : r.pass;
    lines.push(`  ${y} vs ${x} (${kind}): ${usesDerived ? "INVALID (derived 40-row results failed verification)" : verdict(r.pass)}. ${r.why}`);
  }
  const queryAt200 = results.BD;
  const countWithTitle = results.AB;
  const both = queryAt200 === true && (countWithTitle === true || results.CD === true);
  let pick: string;
  if ([results.AC, results.BD, results.AB, results.CD].some(v => v === null) && !both) pick = "no final pick yet: fill in validation.csv and re-run analyse";
  else if (both) pick = "D (enriched query, 200 rows)";
  else if (countWithTitle === true) pick = "B (title query, 200 rows): ship SOLDGRAPH_SOLD_COUNT=200 alone";
  else if (results.AC === true) pick = "C (enriched query, 40 rows)";
  else pick = "A (keep today's search)";
  lines.push(`  Pick: ${pick}`);
  const newOnly = queryPasses(stats, get("B", "D", compsNew));
  if (queryAt200 !== true && newOnly.pass) lines.push("  The enriched query passes on never-searched pins only: use it for new pins, the title query for re-searches.");
  return lines;
}

const fmt = (v: number | null, d = 2) => (v === null ? "n/a" : v.toFixed(d));
const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "n/a");

export function formatReport(a: Analysis, meta: { plan: ExperimentPlan; sampleSource: string; generatedAt: string }): string {
  const L: string[] = [];
  const S = a.stats;
  L.push(`# Valuation search experiment: results`, "");
  L.push(`Generated ${meta.generatedAt}. Sample: ${meta.plan.pins} pins (${meta.sampleSource}), mode ${meta.plan.mode}, seed "${meta.plan.seed}".`, "");
  for (const s of SCENARIOS) L.push(`- **${s}**: ${SCENARIO_DEFS[s].label}${meta.plan.mode === "derived" && (s === "A" || s === "C") ? " (derived: first 40 rows of " + (s === "A" ? "B" : "D") + ")" : ""}`);
  L.push("");
  if (a.truncation) {
    const t = a.truncation;
    L.push(`**Truncation check:** ${t.mismatched} of ${t.checked} verification comparisons differ (${(t.rate * 100).toFixed(1)}%, mean item overlap ${(t.meanOverlap * 100).toFixed(1)}%). ${a.derivedInvalid ? "**Derived A/C results are INVALID.**" : "Derived A/C results are valid."}`, "");
  }
  L.push("## Per scenario", "");
  L.push("| | A | B | C | D |", "|---|---|---|---|---|");
  const row = (label: string, f: (s: ScenarioStats) => string) => L.push(`| ${label} | ${SCENARIOS.map(s => f(S[s])).join(" | ")} |`);
  row("Pins (searched OK)", s => `${s.pinsOk} / ${s.pins}`);
  row("Raw rows", s => String(s.rawRows));
  row("First page full", s => `${(s.pageFullShare * 100).toFixed(0)}%`);
  row("Unique listings", s => String(s.uniqueListings));
  row("Accepted / rejected", s => `${s.accepted} / ${s.rejected}`);
  row("Pins with ≥1 valid sale", s => `${s.pinsWithSale} (${pct(s.pinsWithSale, s.pinsOk)})`);
  row("Valid sales per pin (median / mean)", s => `${fmt(s.salesPerPinMedian, 1)} / ${s.salesPerPinMean.toFixed(2)}`);
  row("Bands: insufficient / low / medium / high", s => `${s.bands.insufficient} / ${s.bands.low} / ${s.bands.medium} / ${s.bands.high}`);
  row("Medium or high", s => `${s.medHigh} (${pct(s.medHigh, s.pinsOk)})`);
  row("Credits (on its own)", s => String(s.credits));
  row("Fallbacks used", s => String(s.fallbacksUsed));
  row("Credits per medium/high", s => fmt(s.creditsPerMedHigh));
  row("Latency p50 / p90 (ms)", s => `${fmt(s.latencyP50, 0)} / ${fmt(s.latencyP90, 0)}`);
  row("Cache hits reported", s => String(s.cacheHits));
  row("Stored rows per pin (near-miss cap)", s => s.storedRowsPerPin.toFixed(1));
  row("Precision (manual)", s => (s.accuracy?.precision != null ? `${(s.accuracy.precision * 100).toFixed(1)}% of ${s.accuracy.judged}` : "pending"));
  row("Precision low / medium / high", s => (["low", "medium", "high"] as const).map(b => (s.accuracyByBand[b]?.precision != null ? `${(s.accuracyByBand[b]!.precision! * 100).toFixed(0)}%` : "–")).join(" / "));
  row("Credits per ACCURATE medium/high", s => fmt(s.creditsPerAccurateMedHigh));
  L.push("");
  L.push("## Rejection reasons", "");
  const reasons = [...new Set(SCENARIOS.flatMap(s => Object.keys(S[s].rejectionReasons)))].sort((x, y) => (S.A.rejectionReasons[y] ?? 0) - (S.A.rejectionReasons[x] ?? 0));
  L.push("| Reason | A | B | C | D |", "|---|---|---|---|---|");
  for (const r of reasons) L.push(`| ${r} | ${SCENARIOS.map(s => S[s].rejectionReasons[r] ?? 0).join(" | ")} |`);
  L.push("");
  L.push("## Per stratum (pins with ≥1 valid sale / medium-high / pins)", "");
  L.push("| Stratum | A | B | C | D |", "|---|---|---|---|---|");
  for (const st of a.strata) L.push(`| ${st.stratum} | ${SCENARIOS.map(s => `${st.stats[s].pinsWithSale} / ${st.stats[s].medHigh} / ${st.stats[s].pinsOk}`).join(" | ")} |`);
  L.push("");
  const compTable = (title: string, list: readonly Comparison[]) => {
    L.push(`## ${title}`, "");
    L.push("| Comparison | Effect | Pins | ≥1 valid sale (Δ, 95% CI, McNemar p) | Medium/high (Δ, 95% CI) | Sales per pin (Δ) | Material value changes |", "|---|---|---|---|---|---|---|");
    for (const c of list) {
      L.push(`| ${c.y} vs ${c.x} | ${c.effect} | ${c.anySale.n} | ${pp(c.anySale.diff)} (${pp(c.anySale.ciLow)} to ${pp(c.anySale.ciHigh)}), p=${fmt(c.anySale.mcnemarP, 3)} | ${pp(c.medHigh.diff)} (${pp(c.medHigh.ciLow)} to ${pp(c.medHigh.ciHigh)}) | ${c.salesPerPin.diff >= 0 ? "+" : ""}${c.salesPerPin.diff.toFixed(2)} | ${c.materialChanges} |`);
    }
    L.push("");
  };
  compTable("Paired comparisons (all pins)", a.comparisons);
  compTable("Paired comparisons (never-searched pins)", a.comparisonsNew);
  L.push("## Decision", "", "```", ...DECISION_RULE, "", "Outcome:", ...a.decision, "```", "");
  return L.join("\n");
}
