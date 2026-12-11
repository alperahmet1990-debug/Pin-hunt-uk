/**
 * Offline analysis of the active-listing experiment: coverage, matching
 * accuracy (manual validation), the estimator grid against the Soldgraph
 * experiment's sold values for the same pins, categories, incremental
 * coverage, API consumption and the rounding impact. No network, no DB.
 */
import { MARKET_CURRENCY, computeMarketValuation } from "../valuation-v2";
import { toEvidence } from "../valuation-v2-service";
import type { ExperimentPlan, SamplePin } from "./core";
import { SCENARIOS, seededShuffle } from "./core";
import { VALIDATION_COLUMNS, evaluatePin, scenarioRows, type Judgement, type Judged } from "./analyse";
import type { CallResult } from "./runner";
import {
  ACTIVE_SCENARIOS,
  ACTIVE_SCENARIO_DEFS,
  DISCOUNTS,
  PRIMARY_CONFIG,
  askingPoints,
  errorSummary,
  estimateAsking,
  evaluateActive,
  pinCategories,
  type ActiveItem,
  type ActiveMarket,
  type ActiveOutcome,
  type ActivePlan,
  type ActiveScenario,
  type AskingEstimate,
  type EstimatorConfig,
  type ErrorSummary,
  type SoldTruth,
} from "./active";
import type { ActiveCallResult } from "./active-run";
import { formatEstimate, roundingImpact, type RoundingImpact } from "./rounding";

// ─── Rows per pin, market and scenario ───────────────────────────────────────

export interface ActiveRows {
  status: ActiveOutcome["status"];
  items: ActiveItem[];
  calls: number;
  usedFallback: boolean;
}

export function activeRows(plan: ActivePlan, results: ReadonlyMap<string, ActiveCallResult>): Map<string, ActiveRows> {
  const out = new Map<string, ActiveRows>();
  for (const pp of plan.pinPlans) {
    const k = `${pp.pinhuntId}|${pp.market}|${pp.scenario}`;
    const q1 = pp.q1Key ? results.get(pp.q1Key) : undefined;
    if (!q1) out.set(k, { status: "missing", items: [], calls: 0, usedFallback: false });
    else if (!q1.ok) out.set(k, { status: "failed", items: [], calls: 1, usedFallback: false });
    else if (q1.rowCount > 0 || !pp.fallbackKey) out.set(k, { status: "ok", items: q1.items, calls: 1, usedFallback: false });
    else {
      const fb = results.get(pp.fallbackKey);
      out.set(k, !fb ? { status: "missing", items: [], calls: 1, usedFallback: true } : !fb.ok ? { status: "failed", items: [], calls: 2, usedFallback: true } : { status: "ok", items: fb.items, calls: 2, usedFallback: true });
    }
  }
  return out;
}

// ─── Sold truth from the Soldgraph experiment ────────────────────────────────

/**
 * Per pin (its sample market only): every listing any of the four Soldgraph
 * scenarios accepted, once per item, minus those judged wrong in the manual
 * validation, valued by valuation v2 as production would.
 */
export function soldTruth(
  sample: readonly SamplePin[], plan: ExperimentPlan, results: ReadonlyMap<string, CallResult>,
  opts: { now: number; judgements?: ReadonlyMap<string, Judgement> },
): Map<string, SoldTruth> {
  const rows = scenarioRows(plan, results);
  const out = new Map<string, SoldTruth>();
  for (const p of sample) {
    const byItem = new Map<string, Judged>();
    for (const s of SCENARIOS) {
      const r = rows.get(p.pinhuntId)?.get(s);
      if (!r || r.status !== "ok") continue;
      for (const a of evaluatePin(p, s, r, opts.now).accepted) {
        if (opts.judgements?.get(`${p.pinhuntId}|${a.listing.externalId}`) === "wrong") continue;
        byItem.set(a.listing.externalId, a);
      }
    }
    if (!byItem.size) continue;
    const ev = [...byItem.values()].map(a => toEvidence({ listing: a.listing, market: p.market, evidenceType: "sold", match: a.match }));
    const v = computeMarketValuation(p.market, ev, { now: opts.now });
    if (v.fair !== null && v.basis === "sold") out.set(p.pinhuntId, { market: p.market, currency: MARKET_CURRENCY[p.market], fair: v.fair, band: v.confidence.band, soldCount: v.soldCount });
  }
  return out;
}

// ─── Analysis ────────────────────────────────────────────────────────────────

export const validationKey = (pinhuntId: string, it: Pick<ActiveItem, "legacyId" | "itemId">) => `${pinhuntId}|${it.legacyId ?? it.itemId}`;

export interface CoverageRow {
  market: ActiveMarket;
  scenario: ActiveScenario;
  pins: number;
  searchedOk: number;
  rawRows: number;
  accepted: number;
  ge1: number;
  ge2: number;
  ge3: number;
  estimates: number;
  indicative: number;
  calls: number;
  /** eBay said there were more matching listings than the page returned. */
  pagesTruncated: number;
  excluded: Record<string, number>;
  rejected: Record<string, number>;
  bestOfferShare: number | null;
  /** Accepted listings with no seller reported (eBay withholds US usernames): one-per-seller can't apply to them. */
  unknownSellerShare: number | null;
}

export interface GridRow {
  scenario: ActiveScenario;
  config: EstimatorConfig;
  /** Against sold values with medium/high confidence. */
  strong: ErrorSummary;
  /** Against any sold value (low included). */
  any: ErrorSummary;
  estimates: number;
}

export interface ActiveAnalysis {
  coverage: CoverageRow[];
  grid: GridRow[];
  bestDiscount: { strong: GridRow | null; any: GridRow | null };
  categories: Array<{ dimension: string; label: string; pins: number; estimates: number; strong: ErrorSummary; any: ErrorSummary }>;
  incremental: Array<{ market: ActiveMarket; scenario: ActiveScenario; pinsWithoutStrongSold: number; gainEstimate: number; gainIndicative: number }>;
  precision: Array<{ scenario: ActiveScenario; judged: number; correct: number; fpRate: number | null; fnJudged: number; fnCorrect: number; fnRate: number | null }>;
  pinsWithCorrect: { ge1: number; ge2: number; ge3: number; judgedPins: number } | null;
  rounding: Record<string, RoundingImpact>;
  roundingExamples: Array<{ raw: number; currency: string; shown: string | null }>;
  apiCalls: { total: number; byMarket: Record<string, number>; perEstimate: Record<ActiveScenario, number | null> };
  truthPins: { any: number; strong: number };
  outcomes: ActiveOutcome[];
}

export function gridConfigs(): EstimatorConfig[] {
  const out: EstimatorConfig[] = [];
  for (const method of ["proposal", "v22"] as const)
    for (const discount of DISCOUNTS)
      for (const spread of ["none", "ratio2", "ratio3"] as const)
        for (const postage of ["exclude", "include"] as const) out.push({ method, discount, spread, postage });
  return out;
}


export function analyseActive(
  sample: readonly SamplePin[], plan: ActivePlan, results: ReadonlyMap<string, ActiveCallResult>,
  opts: { truth: ReadonlyMap<string, SoldTruth>; judgements?: ReadonlyMap<string, Judgement>; primaryScenario?: ActiveScenario },
): ActiveAnalysis {
  const rows = activeRows(plan, results);
  const byId = new Map(sample.map(p => [p.pinhuntId, p]));
  const outcomes: ActiveOutcome[] = [];
  for (const pp of plan.pinPlans) {
    const p = byId.get(pp.pinhuntId);
    const r = rows.get(`${pp.pinhuntId}|${pp.market}|${pp.scenario}`);
    if (p && r) outcomes.push(evaluateActive(p, pp.market, pp.scenario, r));
  }
  const primary = opts.primaryScenario ?? "L2";
  const truth = opts.truth;
  const isStrong = (t: SoldTruth | undefined) => !!t && (t.band === "medium" || t.band === "high");
  const est = (o: ActiveOutcome, cfg: EstimatorConfig = PRIMARY_CONFIG): AskingEstimate => estimateAsking(askingPoints(o), cfg);

  // Coverage
  const coverage: CoverageRow[] = [];
  for (const m of ["UK", "US", "FR"] as const) {
    for (const s of ACTIVE_SCENARIOS) {
      const os = outcomes.filter(o => o.market === m && o.scenario === s);
      if (!os.length) continue;
      const ests = os.map(o => est(o));
      const sum = (f: (o: ActiveOutcome) => number) => os.reduce((a, o) => a + f(o), 0);
      const tally = (pick: (o: ActiveOutcome) => Record<string, number | undefined>) => {
        const t: Record<string, number> = {};
        for (const o of os) for (const [k, v] of Object.entries(pick(o))) t[k] = (t[k] ?? 0) + (v ?? 0);
        return t;
      };
      const bo = os.flatMap(o => o.independent);
      coverage.push({
        market: m, scenario: s, pins: os.length, searchedOk: os.filter(o => o.status === "ok").length, rawRows: sum(o => o.rawRows), accepted: sum(o => o.accepted.length),
        ge1: os.filter(o => o.independent.length >= 1).length, ge2: os.filter(o => o.independent.length >= 2).length, ge3: os.filter(o => o.independent.length >= 3).length,
        estimates: ests.filter(e => e.basis === "asking_estimate").length, indicative: ests.filter(e => e.basis === "asking_indicative").length,
        calls: sum(o => o.calls),
        pagesTruncated: os.filter(o => o.status === "ok" && o.rawRows >= ACTIVE_SCENARIO_DEFS[s].limit).length,
        excluded: tally(o => o.excluded), rejected: tally(o => o.rejectedReasons),
        bestOfferShare: bo.length ? bo.filter(x => x.item.buyingOptions.includes("BEST_OFFER")).length / bo.length : null,
        unknownSellerShare: (() => { const acc = os.flatMap(o => o.accepted); return acc.length ? acc.filter(x => !x.item.sellerKey).length / acc.length : null; })(),
      });
    }
  }

  // Estimator grid against sold truth (pin's own sample market only)
  const grid: GridRow[] = [];
  const truthOutcomes = (s: ActiveScenario) => outcomes.filter(o => o.scenario === s && truth.get(o.pinhuntId)?.market === o.market);
  for (const s of ACTIVE_SCENARIOS) {
    const os = truthOutcomes(s);
    for (const cfg of gridConfigs()) {
      const pairs = os.map(o => ({ o, e: est(o, cfg) })).filter(x => x.e.basis === "asking_estimate" && x.e.value !== null);
      const t = (x: { o: ActiveOutcome }) => truth.get(x.o.pinhuntId) as SoldTruth;
      grid.push({
        scenario: s, config: cfg, estimates: pairs.length,
        strong: errorSummary(pairs.filter(x => isStrong(t(x))).map(x => ({ est: x.e.value as number, sold: t(x).fair }))),
        any: errorSummary(pairs.map(x => ({ est: x.e.value as number, sold: t(x).fair }))),
      });
    }
  }
  const pick = (key: "strong" | "any") => {
    const cands = grid.filter(g => g.scenario === primary && g.config.method === "proposal" && g.config.spread === PRIMARY_CONFIG.spread && g.config.postage === PRIMARY_CONFIG.postage && g.config.discount > 0 && g[key].n >= 5 && g[key].medianAbsPct !== null);
    return cands.sort((a, b) => (a[key].medianAbsPct as number) - (b[key].medianAbsPct as number))[0] ?? null;
  };

  // Categories (primary scenario + config, sample market)
  const categories: ActiveAnalysis["categories"] = [];
  const prim = truthOutcomesAll(outcomes, primary);
  const dims = new Map<string, Map<string, ActiveOutcome[]>>();
  for (const o of prim) {
    const p = byId.get(o.pinhuntId);
    if (!p) continue;
    for (const [d, label] of Object.entries(pinCategories(p))) {
      const m = dims.get(d) ?? new Map<string, ActiveOutcome[]>();
      m.set(label, [...(m.get(label) ?? []), o]);
      dims.set(d, m);
    }
  }
  for (const [d, m] of [...dims.entries()].sort()) {
    for (const [label, os] of [...m.entries()].sort()) {
      const pairs = os.map(o => ({ o, e: est(o), t: truth.get(o.pinhuntId) })).filter(x => x.e.basis === "asking_estimate");
      categories.push({
        dimension: d, label, pins: os.length, estimates: pairs.length,
        strong: errorSummary(pairs.filter(x => isStrong(x.t)).map(x => ({ est: x.e.value as number, sold: (x.t as SoldTruth).fair }))),
        any: errorSummary(pairs.filter(x => x.t).map(x => ({ est: x.e.value as number, sold: (x.t as SoldTruth).fair }))),
      });
    }
  }

  // Incremental coverage: pins with no medium/high sold value IN THAT MARKET (the sold experiment searched only the sample market)
  const incremental: ActiveAnalysis["incremental"] = [];
  for (const m of ["UK", "US", "FR"] as const) {
    for (const s of ACTIVE_SCENARIOS) {
      const os = outcomes.filter(o => o.market === m && o.scenario === s);
      if (!os.length) continue;
      const noStrong = os.filter(o => { const t = truth.get(o.pinhuntId); return !(t && t.market === m && isStrong(t)); });
      const e = noStrong.map(o => est(o));
      incremental.push({ market: m, scenario: s, pinsWithoutStrongSold: noStrong.length, gainEstimate: e.filter(x => x.basis === "asking_estimate").length, gainIndicative: e.filter(x => x.basis === "asking_indicative").length });
    }
  }

  // Precision / recall from manual judgements
  const J = opts.judgements ?? new Map<string, Judgement>();
  const precision = ACTIVE_SCENARIOS.map(s => {
    const os = outcomes.filter(o => o.scenario === s);
    const acc = new Set(os.flatMap(o => o.accepted.map(a => validationKey(o.pinhuntId, a.item))));
    const rej = new Set(os.flatMap(o => o.rejected.map(a => validationKey(o.pinhuntId, a.item))));
    const judgedA = [...acc].filter(k => J.get(k) === "correct" || J.get(k) === "wrong");
    const judgedR = [...rej].filter(k => J.get(k) === "correct" || J.get(k) === "wrong");
    const correct = judgedA.filter(k => J.get(k) === "correct").length;
    const fnCorrect = judgedR.filter(k => J.get(k) === "correct").length;
    return { scenario: s, judged: judgedA.length, correct, fpRate: judgedA.length ? 1 - correct / judgedA.length : null, fnJudged: judgedR.length, fnCorrect, fnRate: judgedR.length ? fnCorrect / judgedR.length : null };
  });
  let pinsWithCorrect: ActiveAnalysis["pinsWithCorrect"] = null;
  if (J.size) {
    const os = outcomes.filter(o => o.scenario === primary);
    const judged = os.filter(o => o.independent.some(a => J.has(validationKey(o.pinhuntId, a.item))));
    const ok = (o: ActiveOutcome) => o.independent.filter(a => J.get(validationKey(o.pinhuntId, a.item)) === "correct").length;
    pinsWithCorrect = { judgedPins: judged.length, ge1: judged.filter(o => ok(o) >= 1).length, ge2: judged.filter(o => ok(o) >= 2).length, ge3: judged.filter(o => ok(o) >= 3).length };
  }

  // Rounding impact on the primary estimates, per currency
  const rounding: Record<string, RoundingImpact> = {};
  const roundingExamples: ActiveAnalysis["roundingExamples"] = [];
  for (const m of ["UK", "US", "FR"] as const) {
    const vals = outcomes.filter(o => o.market === m && o.scenario === primary).map(o => est(o)).filter(e => e.basis === "asking_estimate").map(e => e.value as number);
    if (vals.length) rounding[MARKET_CURRENCY[m]] = roundingImpact(vals);
    for (const v of vals.slice(0, 4)) roundingExamples.push({ raw: v, currency: MARKET_CURRENCY[m], shown: formatEstimate(v, MARKET_CURRENCY[m]) });
  }

  const byMarket: Record<string, number> = {};
  for (const c of plan.calls) if (results.has(c.key)) byMarket[c.market] = (byMarket[c.market] ?? 0) + 1;
  const perEstimate = Object.fromEntries(ACTIVE_SCENARIOS.map(s => {
    const os = outcomes.filter(o => o.scenario === s);
    const n = os.map(o => est(o)).filter(e => e.basis === "asking_estimate").length;
    return [s, n ? os.reduce((a, o) => a + o.calls, 0) / n : null];
  })) as Record<ActiveScenario, number | null>;

  return {
    coverage, grid, bestDiscount: { strong: pick("strong"), any: pick("any") }, categories, incremental, precision, pinsWithCorrect,
    rounding, roundingExamples,
    apiCalls: { total: Object.values(byMarket).reduce((a, b) => a + b, 0), byMarket, perEstimate },
    truthPins: { any: truth.size, strong: [...truth.values()].filter(isStrong).length },
    outcomes,
  };

  function truthOutcomesAll(all: readonly ActiveOutcome[], s: ActiveScenario): ActiveOutcome[] {
    // Each pin in its own sample market (the one with sold truth, if any).
    return all.filter(o => o.scenario === s && byId.get(o.pinhuntId)?.market === o.market);
  }
}

// ─── Validation sample ───────────────────────────────────────────────────────

export const ACTIVE_VALIDATION_ACCEPTED = 150;
export const ACTIVE_VALIDATION_REJECTED = 75;

/**
 * validation.csv rows (VALIDATION_COLUMNS; header first) for accepted and
 * rejected live listings: one row per (pin, eBay item), round-robin over
 * (market, scenario) for accepted and (reason) for rejected. Items already
 * judged in `known` (e.g. the Soldgraph sheet, same pin and item number)
 * are left out; their judgements are reused by key.
 */
export function activeValidationRows(
  outcomes: readonly ActiveOutcome[], pins: ReadonlyMap<string, SamplePin>, seed: string,
  opts: { accepted?: number; rejected?: number; known?: ReadonlySet<string> } = {},
): string[][] {
  type C = { o: ActiveOutcome; m: ActiveOutcome["accepted"][number]; decision: "accepted" | "rejected"; scenarios: Set<string> };
  const byKey = new Map<string, C>();
  const strata = new Map<string, Set<string>>();
  for (const o of outcomes) {
    for (const [decision, list] of [["accepted", o.accepted], ["rejected", o.rejected]] as const) {
      for (const m of list) {
        const k = validationKey(o.pinhuntId, m.item);
        if (opts.known?.has(k)) continue;
        const cur = byKey.get(k);
        if (cur) cur.scenarios.add(o.scenario);
        else byKey.set(k, { o, m, decision, scenarios: new Set([o.scenario]) });
        const sk = decision === "accepted" ? `a|${o.market}|${o.scenario}` : `r|${m.match.rejectionReason ?? "unknown"}`;
        strata.set(sk, (strata.get(sk) ?? new Set()).add(k));
      }
    }
  }
  const take = (prefix: string, total: number, taken: Set<string>) => {
    const queues = [...strata.keys()].filter(k => k.startsWith(prefix)).sort().map(k => seededShuffle([...strata.get(k)!].sort(), `${seed}|active-validation|${k}`));
    const out: string[] = [];
    for (let progressed = true; progressed && out.length < total;) {
      progressed = false;
      for (const q of queues) {
        while (q.length && taken.has(q[0])) q.shift();
        const id = q.shift();
        if (id === undefined) continue;
        progressed = true;
        taken.add(id);
        if (byKey.get(id)!.decision === (prefix === "a|" ? "accepted" : "rejected")) out.push(id);
        if (out.length >= total) break;
      }
    }
    return out;
  };
  const taken = new Set<string>();
  const ids = [...take("a|", opts.accepted ?? ACTIVE_VALIDATION_ACCEPTED, taken), ...take("r|", opts.rejected ?? ACTIVE_VALIDATION_REJECTED, taken)];
  const rows: string[][] = [[...VALIDATION_COLUMNS]];
  for (const id of ids) {
    const { o, m, decision, scenarios } = byKey.get(id)!;
    const sp = pins.get(o.pinhuntId);
    const p = sp?.pin;
    const it = m.item;
    const cond = [it.condition ?? "", it.buyingOptions.includes("BEST_OFFER") ? "accepts Best Offer" : "", it.shipping !== null ? `postage ${it.shipping}` : "postage unknown"].filter(Boolean).join(" · ");
    rows.push([
      id, decision, decision === "rejected" ? (m.match.rejectionReason ?? "unknown") : "", m.match.score.toFixed(2), [...scenarios].sort().join(" "),
      o.pinhuntId, o.market, p?.title ?? "", p?.collection ?? "", p?.origin ?? "", p?.edition ?? "",
      p?.limitedEditionSize != null ? String(p.limitedEditionSize) : "", p?.releaseYear != null ? String(p.releaseYear) : "",
      p?.imageUrl || sp?.referenceImageUrl || "", it.title, it.price !== null ? String(it.price) : "", it.currency ?? "", "",
      it.country ?? "", cond, it.imageUrl ?? "", it.url ?? "", "", "",
    ]);
  }
  return rows;
}

// ─── Report ──────────────────────────────────────────────────────────────────

const pc = (v: number | null, d = 1) => (v === null ? "n/a" : `${(v * 100).toFixed(d)}%`);
const sp = (v: number | null) => (v === null ? "n/a" : `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`);
const cfgLabel = (c: EstimatorConfig) => `${c.method} −${Math.round(c.discount * 100)}% spread:${c.spread} postage:${c.postage}`;

export function formatActiveReport(a: ActiveAnalysis, meta: { plan: ActivePlan; sampleSource: string; generatedAt: string; primary: ActiveScenario }): string {
  const L: string[] = [];
  L.push("# Active-listing valuation experiment: results", "");
  L.push(`Generated ${meta.generatedAt}. Sample: ${meta.plan.pins} pins (${meta.sampleSource}). Primary scenario ${meta.primary}; primary estimator ${cfgLabel(PRIMARY_CONFIG)}.`);
  L.push(`Sold truth (Soldgraph experiment, sample market only): ${a.truthPins.any} pins with a sold value, ${a.truthPins.strong} medium/high. **Time mismatch:** asking prices are today's; sold rows are up to ~90 days old.`, "");
  L.push("## Coverage (independent listings = one per seller)", "");
  L.push("| Market | Scenario | Pins | Searched OK | Raw rows | Accepted | ≥1 | ≥2 | ≥3 | Estimate | Indicative only | Calls | Page full | Best Offer share | No seller reported |");
  L.push("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|");
  for (const c of a.coverage) L.push(`| ${c.market} | ${c.scenario} | ${c.pins} | ${c.searchedOk} | ${c.rawRows} | ${c.accepted} | ${c.ge1} (${pc(c.ge1 / c.pins)}) | ${c.ge2} (${pc(c.ge2 / c.pins)}) | ${c.ge3} (${pc(c.ge3 / c.pins)}) | ${c.estimates} | ${c.indicative} | ${c.calls} | ${c.pagesTruncated} | ${pc(c.bestOfferShare)} | ${pc(c.unknownSellerShare)} |`);
  L.push("", "### Exclusions and matcher rejections (primary scenario)", "");
  for (const c of a.coverage.filter(x => x.scenario === meta.primary)) {
    L.push(`- ${c.market}: excluded ${JSON.stringify(c.excluded)}; rejected ${JSON.stringify(Object.fromEntries(Object.entries(c.rejected).sort((x, y) => y[1] - x[1]).slice(0, 8)))}`);
  }
  L.push("", "## Matching accuracy (manual validation)", "");
  L.push("| Scenario | Accepted judged | Correct | False-positive rate | Rejected judged | Judged correct (FN) | FN rate |", "|---|---|---|---|---|---|---|");
  for (const p of a.precision) L.push(`| ${p.scenario} | ${p.judged} | ${p.correct} | ${pc(p.fpRate)} | ${p.fnJudged} | ${p.fnCorrect} | ${pc(p.fnRate)} |`);
  if (a.pinsWithCorrect) L.push("", `Pins (primary scenario) with judged listings: ${a.pinsWithCorrect.judgedPins}; with ≥1 / ≥2 / ≥3 correct: ${a.pinsWithCorrect.ge1} / ${a.pinsWithCorrect.ge2} / ${a.pinsWithCorrect.ge3} (lower bound: only sampled listings are judged).`);
  L.push("", "## Estimate vs sold (pin's sample market)", "");
  L.push("Proposal estimator, spread ratio2, postage excluded, by scenario and discount. MdAPE = median absolute % error; bias = median signed error (+ = above sold).", "");
  L.push("| Scenario | Discount | Estimates vs sold | MdAPE (med/high sold) | Bias (med/high) | Within ±25% (med/high) | n med/high | MdAPE (any sold) | Bias (any) |", "|---|---|---|---|---|---|---|---|---|");
  for (const g of a.grid.filter(g => g.config.method === "proposal" && g.config.spread === "ratio2" && g.config.postage === "exclude")) {
    L.push(`| ${g.scenario} | ${Math.round(g.config.discount * 100)}% | ${g.any.n} | ${pc(g.strong.medianAbsPct)} | ${sp(g.strong.medianSignedPct)} | ${pc(g.strong.within25)} | ${g.strong.n} | ${pc(g.any.medianAbsPct)} | ${sp(g.any.medianSignedPct)} |`);
  }
  L.push("", `Best discount (${meta.primary}, proposal, ≥5 pairs): vs medium/high sold ${a.bestDiscount.strong ? `${Math.round(a.bestDiscount.strong.config.discount * 100)}% (MdAPE ${pc(a.bestDiscount.strong.strong.medianAbsPct)}, n ${a.bestDiscount.strong.strong.n})` : "not enough pairs"}; vs any sold ${a.bestDiscount.any ? `${Math.round(a.bestDiscount.any.config.discount * 100)}% (MdAPE ${pc(a.bestDiscount.any.any.medianAbsPct)}, n ${a.bestDiscount.any.any.n})` : "not enough pairs"}.`);
  L.push("", `### Estimator variants (${meta.primary}, −15%)`, "", "| Variant | Estimates | MdAPE med/high | Bias med/high | MdAPE any | Bias any |", "|---|---|---|---|---|---|");
  for (const g of a.grid.filter(g => g.scenario === meta.primary && g.config.discount === 0.15)) L.push(`| ${cfgLabel(g.config)} | ${g.estimates} | ${pc(g.strong.medianAbsPct)} | ${sp(g.strong.medianSignedPct)} | ${pc(g.any.medianAbsPct)} | ${sp(g.any.medianSignedPct)} |`);
  L.push("", `## By category (${meta.primary}, primary estimator, sample market)`, "", "| Dimension | Category | Pins | Estimates | MdAPE any (n) | Bias any | MdAPE med/high (n) |", "|---|---|---|---|---|---|---|");
  for (const c of a.categories) L.push(`| ${c.dimension} | ${c.label} | ${c.pins} | ${c.estimates} | ${pc(c.any.medianAbsPct)} (${c.any.n}) | ${sp(c.any.medianSignedPct)} | ${pc(c.strong.medianAbsPct)} (${c.strong.n}) |`);
  L.push("", "## Incremental coverage over sold", "", "Pins with no medium/high sold value in that market (UK for US-sample pins had no Soldgraph UK search, so every one counts).", "", "| Market | Scenario | Pins without med/high sold | + asking estimate | + indicative only |", "|---|---|---|---|---|");
  for (const r of a.incremental) L.push(`| ${r.market} | ${r.scenario} | ${r.pinsWithoutStrongSold} | ${r.gainEstimate} | ${r.gainIndicative} |`);
  L.push("", "## API consumption", "", `Browse calls made: ${a.apiCalls.total} (${Object.entries(a.apiCalls.byMarket).map(([m, n]) => `${m} ${n}`).join(", ")}). Calls per asking estimate: ${ACTIVE_SCENARIOS.map(s => `${s} ${a.apiCalls.perEstimate[s]?.toFixed(2) ?? "n/a"}`).join(", ")}. Browse is free; the limit is eBay's daily allowance.`);
  L.push("", `## Rounding impact (${meta.primary} estimates)`, "", "| Currency | Values | Display changes | Median shift | Max shift | Median shift % | Max shift % | Cross a band | Rounded total | Sum of rounded | Discrepancy |", "|---|---|---|---|---|---|---|---|---|---|---|");
  for (const [cur, r] of Object.entries(a.rounding)) L.push(`| ${cur} | ${r.values} | ${r.changed} | ${r.medianAbsShift?.toFixed(2)} | ${r.maxAbsShift?.toFixed(2)} | ${pc(r.medianAbsShiftPct)} | ${pc(r.maxAbsShiftPct)} | ${r.crossesBand} | ${r.totalRounded} | ${r.sumOfRounded} | ${r.totalDiscrepancy} |`);
  if (a.roundingExamples.length) L.push("", `Examples: ${a.roundingExamples.map(e => `${e.raw} ${e.currency} → ${e.shown}`).join("; ")}`);
  L.push("");
  return L.join("\n");
}
