/**
 * #1118 part 3: valuation search experiment. Planner counts, run gate,
 * 40-from-200 derivation, scheduling, the runner (fake client), analysis on
 * fake responses, the validation join and the read-only client. No network.
 */
import { describe, expect, it, vi } from "vitest";
import type { CataloguePin } from "@workspace/pin-repository";
import { ProviderUnavailableError } from "../../soldgraph/errors";
import type { SoldgraphClient, SoldgraphSearchResult } from "../../soldgraph/client";
import { fixturePin } from "../__fixtures__/load";
import {
  CallScheduler,
  HARD_CREDIT_CEILING,
  SAME_QUERY_SPACING_MS,
  availableRequests,
  callKey,
  compareTruncation,
  mismatchRate,
  planExperiment,
  runGateRefusals,
  scenarioSearch,
  truncateRows,
  type GateInput,
  type PlannedCall,
  type SamplePin,
} from "./core";
import { fixtureSample } from "./fixture";
import { analyse, mcnemarExactP, pairedComparison, parseCsv, readJudgements, toCsv, validationSample, formatReport } from "./analyse";
import { cacheFlag, neededFallbacks, runExperiment, sanitiseRow, searchParams, type CallResult } from "./runner";
import { MemoryLedger, type Ledger } from "./ledger";
import { ReadOnlyViolation, drawSample, readOnlyDb, strataTags, type DemandSignals, type LightPin } from "./sample";

const NOW = Date.UTC(2026, 11, 11, 12);

function pin(id: string, title: string, collection: string, origin = "WDW", edition = "OE", le?: number): CataloguePin {
  return {
    id, title, brand: "Disney", collection, origin, edition, limitedEditionSize: le,
    characters: [], categories: [], externalIdentifiers: {}, status: "active", isUserSubmitted: false,
  };
}
const sp = (p: CataloguePin, market: "US" | "UK" = "US", searched = false): SamplePin =>
  ({ pinhuntId: p.id, uuid: "", market, stratum: "test", tags: [], searchedBefore: searched, pin: p });

const BELLE = sp(pin("PHUK-1", "Belle", "2014 Hidden Mickey – Princess Mobile Phone"));
const BELLE2 = sp(pin("PHUK-2", "Belle", "Disney Princess Mystery Set")); // same title query as PHUK-1
const BOX = sp(pin("PHUK-3", "Unopened Box", "Mystery Box")); // enriched gives nothing: C = A's query, no fallback
const DLP = sp(pin("PHUK-4", "Tinker Bell", "Papillon Butterfly Series", "DLP", "LE", 700), "UK");

// ─── Planner ─────────────────────────────────────────────────────────────────

describe("planner", () => {
  it("counts each unique request once, fallbacks as worst case", () => {
    const plan = planExperiment([BELLE, BELLE2, BOX, DLP], { mode: "full", seed: "t" });
    // A/B: "Belle pin" shared by PHUK-1/2 → 3 queries × 2 counts = 6.
    // C/D: PHUK-1 q1+fb, PHUK-2 q1+fb (fb "Belle pin -lot -jumbo -chaser" differs from PHUK-1's "-lot -jumbo"),
    //      PHUK-3 = title query (shared with A/B), PHUK-4 q1+fb → (2+2+2) × 2 counts = 12.
    expect(plan.totals.worstCase).toBe(18);
    expect(plan.totals.conditional).toBe(6);
    expect(plan.totals.unconditional).toBe(12);
    expect(plan.totals.expected).toBe(Math.round(12 + 0.4 * 6));
    expect(plan.totals.standaloneWorstCase).toEqual({ A: 4, B: 4, C: 7, D: 7 });
    const boxKey = callKey("us", null, "Unopened Box pin");
    expect(plan.calls.find(c => c.key === boxKey)!.scenarios.sort()).toEqual(["A", "C"]);
    expect(plan.calls.find(c => c.key === callKey("us", null, "Belle pin"))!.pinhuntIds).toEqual(["PHUK-1", "PHUK-2"]);
    expect(plan.calls.every(c => c.country === (c.pinhuntIds.includes("PHUK-4") ? "uk" : "us"))).toBe(true);
  });

  it("derive mode runs B and D for all pins, A and C only for verification pins", () => {
    const pins = fixtureSample().pins;
    const full = planExperiment(pins, { mode: "full", seed: "s" });
    const derived = planExperiment(pins, { mode: "derived", seed: "s", verifyPins: 25 });
    expect(derived.verifyPinIds).toHaveLength(25);
    expect(new Set(derived.verifyPinIds).size).toBe(25);
    const realAC = derived.pinPlans.filter(p => !p.derivedFrom && (p.scenario === "A" || p.scenario === "C"));
    expect(new Set(realAC.map(p => p.pinhuntId))).toEqual(new Set(derived.verifyPinIds));
    expect(derived.pinPlans.filter(p => p.derivedFrom).length).toBe(pins.length * 2);
    expect(derived.calls.every(c => c.count === 200 || c.pinhuntIds.some(id => derived.verifyPinIds.includes(id)))).toBe(true);
    expect(derived.totals.worstCase).toBeLessThan(full.totals.worstCase);
    expect(full.totals.worstCase).toBeLessThanOrEqual(HARD_CREDIT_CEILING);
  });

  it("is deterministic for a seed", () => {
    const pins = fixtureSample().pins;
    expect(planExperiment(pins, { mode: "derived", seed: "x" }).verifyPinIds).toEqual(planExperiment(pins, { mode: "derived", seed: "x" }).verifyPinIds);
  });

  it("scenario queries match production's builders", () => {
    expect(scenarioSearch(BELLE.pin, "title")).toEqual({ q1: "Belle pin", fallback: null });
    expect(scenarioSearch(BELLE.pin, "enriched")).toEqual({ q1: "Belle Hidden Mickey Princess Mobile pin -lot -jumbo", fallback: "Belle pin -lot -jumbo" });
    expect(searchParams({ country: "us", q: "Belle pin", count: 200 })).toEqual({ item_location: "domestic", count: 200, q: "Belle pin", country: "us" });
    expect(searchParams({ country: "uk", q: "Belle pin", count: null })).toEqual({ item_location: "domestic", q: "Belle pin", country: "uk" });
  });
});

// ─── Gate ────────────────────────────────────────────────────────────────────

describe("run gate", () => {
  const ok: GateInput = {
    execute: true, approvedBy: "Alex Maintainer", maxCredits: 700, plannedWorstCase: 632,
    usage: { checkedAt: new Date(NOW - 10 * 60_000).toISOString(), remaining: 1500, extra_requests: 0 },
    now: NOW, apiKeyPresent: true, outInsideRepo: false,
  };
  it("passes when everything holds", () => expect(runGateRefusals(ok)).toEqual([]));
  const cases: Array<[string, Partial<GateInput>, RegExp]> = [
    ["no --execute", { execute: false }, /--execute/],
    ["no approver", { approvedBy: null }, /--approved-by/],
    ["blank approver", { approvedBy: "  " }, /--approved-by/],
    ["no max credits", { maxCredits: null }, /--max-credits <N> is required/],
    ["max below plan", { maxCredits: 600 }, /below the plan's worst case/],
    ["max above ceiling", { maxCredits: HARD_CREDIT_CEILING + 1 }, /hard ceiling/],
    ["plan above ceiling", { plannedWorstCase: HARD_CREDIT_CEILING + 5, maxCredits: HARD_CREDIT_CEILING }, /plan's worst case .* above the hard ceiling/],
    ["no usage file", { usage: null }, /run the `usage` command/],
    ["stale usage", { usage: { checkedAt: new Date(NOW - 61 * 60_000).toISOString(), remaining: 1500 } }, /more than 1 hour old/],
    ["future usage", { usage: { checkedAt: new Date(NOW + 10 * 60_000).toISOString(), remaining: 1500 } }, /future/],
    ["unknown allowance", { usage: { checkedAt: new Date(NOW).toISOString() } }, /doesn't show the remaining/],
    ["usage error", { usage: { checkedAt: new Date(NOW).toISOString(), error: "HTTP 401", remaining: 9999 } }, /doesn't show the remaining/],
    ["not enough allowance", { usage: { checkedAt: new Date(NOW).toISOString(), remaining: 500, extra_requests: 100 } }, /only 600 Soldgraph requests left/],
    ["no key", { apiKeyPresent: false }, /SOLDGRAPH_API_KEY/],
    ["out inside repo", { outInsideRepo: true }, /outside the repository/],
  ];
  for (const [name, over, re] of cases) {
    it(`refuses: ${name}`, () => {
      const r = runGateRefusals({ ...ok, ...over });
      expect(r.length).toBeGreaterThan(0);
      expect(r.join("\n")).toMatch(re);
    });
  }
  it("counts bought extra requests as allowance", () => {
    expect(availableRequests({ checkedAt: "", remaining: 100, extra_requests: 947 })).toBe(1047);
    expect(availableRequests({ checkedAt: "", remaining: null, extra_requests: null })).toBeNull();
  });
});

// ─── Derive 40 from 200 ──────────────────────────────────────────────────────

describe("derive 40 from 200", () => {
  const rows = (ids: string[]) => ids.map(item_id => ({ item_id, title: "x" }));
  it("keeps the first 40 rows", () => {
    const r = rows(Array.from({ length: 200 }, (_, i) => `i${i}`));
    expect(truncateRows(r, 40).map(x => x.item_id)).toEqual(Array.from({ length: 40 }, (_, i) => `i${i}`));
    expect(truncateRows(rows(["a"]), 40)).toHaveLength(1);
  });
  it("compares item ids, order-insensitive", () => {
    expect(compareTruncation(rows(["a", "b"]), rows(["b", "a"]))).toEqual({ same: true, overlap: 1 });
    expect(compareTruncation(rows(["a", "b"]), rows(["a", "c"]))).toEqual({ same: false, overlap: 1 / 3 });
    expect(compareTruncation([], [])).toEqual({ same: true, overlap: 1 });
  });
  it("flags derived results invalid above 5% mismatches", () => {
    const checks = (bad: number, n: number) => Array.from({ length: n }, (_, i) => ({ pinhuntId: `p${i}`, scenario: "A" as const, same: i >= bad, overlap: i >= bad ? 1 : 0.5 }));
    expect(mismatchRate(checks(2, 50)).valid).toBe(true); // 4%
    expect(mismatchRate(checks(3, 50)).valid).toBe(false); // 6%
    expect(mismatchRate([]).valid).toBe(false);
  });
});

// ─── Scheduling ──────────────────────────────────────────────────────────────

describe("scheduler", () => {
  const call = (q: string, count: 200 | null, conditional = false): PlannedCall =>
    ({ key: callKey("us", count, q), country: "us", q, count, rank: conditional ? 2 : 1, conditional, scenarios: ["A"], pinhuntIds: ["p"] });
  it("sends 200-row searches first, and waits 16 min before the same query at 40 rows", () => {
    const s = new CallScheduler([call("belle pin", null), call("belle pin", 200), call("chip pin", null)]);
    const first = s.next(0) as { call: PlannedCall };
    expect(first.call.count).toBe(200);
    const second = s.next(1000) as { call: PlannedCall };
    expect(second.call.q).toBe("chip pin");
    expect(s.next(2000)).toEqual({ waitUntil: SAME_QUERY_SPACING_MS });
    expect((s.next(SAME_QUERY_SPACING_MS) as { call: PlannedCall }).call.key).toBe(callKey("us", null, "belle pin"));
    expect(s.next(SAME_QUERY_SPACING_MS)).toBeNull();
  });
});

// ─── Runner ──────────────────────────────────────────────────────────────────

function fakeClient(rowsFor: (params: Record<string, unknown>) => unknown[] | Error) {
  const calls: Array<Record<string, unknown>> = [];
  const keys: string[] = [];
  const search = vi.fn(async (_route: string, params?: unknown, opts?: { idempotencyKey?: string }): Promise<SoldgraphSearchResult<unknown>> => {
    const p = params as Record<string, unknown>;
    calls.push(p);
    keys.push(opts?.idempotencyKey ?? "");
    const r = rowsFor(p);
    if (r instanceof Error) throw r;
    return { rows: r, pages: 1, truncated: false, requestIds: ["req"] };
  });
  return { client: { search } as unknown as SoldgraphClient, calls, keys };
}

function runDeps(client: SoldgraphClient, ledger: Ledger = new MemoryLedger()) {
  let t = NOW;
  let k = 0;
  return {
    ledger,
    get recorded(): CallResult[] {
      return [...ledger.state.results.values()];
    },
    deps: { client, ledger, newKey: () => `key-${++k}-${Math.random().toString(36).slice(2, 8)}`, now: () => (t += 1000), sleep: async (ms: number) => void (t += ms) },
  };
}

describe("runner", () => {
  it("runs fallbacks only for queries whose first search found nothing, never a key twice", async () => {
    const plan = planExperiment([BELLE, DLP], { mode: "full", seed: "t" });
    // Every enriched q1 for Belle finds nothing; everything else finds one row.
    const { client, calls } = fakeClient(p => (String(p.q).startsWith("Belle Hidden") ? [] : [{ item_id: "1", title: "x", seller: "SELLER_SENTINEL", image_url: "IMG" }]));
    const run = runDeps(client);
    const summary = await runExperiment(plan, run.deps, { maxCredits: 100 });
    const recorded = run.recorded;
    const keys = calls.map(p => callKey(String(p.country), (p.count as 200 | undefined) ?? null, String(p.q)));
    expect(new Set(keys).size).toBe(keys.length);
    expect(summary.fallbacksNeeded).toBe(2); // Belle's fallback at 40 and 200 rows
    expect(summary.fallbacksSkipped).toBe(2); // Tinker Bell's are not needed
    expect(summary.sent).toBe(plan.totals.unconditional + 2);
    expect(calls.every(p => p.item_location === "domestic")).toBe(true);
    // 200-row first searches go before 40-row ones.
    const firstForty = calls.findIndex(p => p.count === undefined);
    expect(calls.slice(firstForty).some(p => p.count === 200 && !String(p.q).includes("-lot -jumbo") )).toBe(false);
    expect(JSON.stringify(recorded)).not.toMatch(/SENTINEL/);
    expect(JSON.stringify(recorded)).toMatch(/IMG/); // listing images kept for private review
  });

  it("stops at once on a quota error", async () => {
    const plan = planExperiment([BELLE, BELLE2, DLP], { mode: "full", seed: "t" });
    const { client, calls } = fakeClient(() => new ProviderUnavailableError(new Date(NOW + 3_600_000), "quota_exceeded"));
    const { deps } = runDeps(client);
    const s = await runExperiment(plan, deps, { maxCredits: 100, concurrency: 1 });
    expect(s.stoppedBy).toBe("quota");
    expect(calls).toHaveLength(1);
  });

  it("never sends more than --max-credits", async () => {
    const plan = planExperiment([BELLE, BELLE2, DLP], { mode: "full", seed: "t" });
    const { client, calls } = fakeClient(() => [{ item_id: "1", title: "x" }]);
    const { deps } = runDeps(client);
    const s = await runExperiment(plan, deps, { maxCredits: 3 });
    expect(calls.length).toBeLessThanOrEqual(3);
    expect(s.stoppedBy).toBe("cap");
  });

  it("a resumed run skips results already on the ledger", async () => {
    const plan = planExperiment([DLP], { mode: "full", seed: "t" });
    const { client } = fakeClient(() => [{ item_id: "1", title: "x" }]);
    const first = runDeps(client);
    await runExperiment(plan, first.deps, { maxCredits: 100 });
    const { client: c2, calls } = fakeClient(() => [{ item_id: "1", title: "x" }]);
    const again = runDeps(c2, first.ledger);
    const s = await runExperiment(plan, again.deps, { maxCredits: 100 });
    expect(calls).toHaveLength(0);
    expect(s.creditsSpent).toBe(plan.totals.unconditional);
  });

  it("reads cache flags and drops seller fields", () => {
    expect(cacheFlag({ status: "complete", cached: true }, null)).toBe(true);
    expect(cacheFlag({ result: { cache_hit: false } }, null)).toBe(false);
    expect(cacheFlag({}, "HIT")).toBe(true);
    expect(cacheFlag({}, null)).toBeNull();
    expect(sanitiseRow({ item_id: "1", image_url: "x", seller_name: "y", title: "t" })).toEqual({ item_id: "1", image_url: "x", title: "t" });
  });
});

// ─── Analysis on fake responses ──────────────────────────────────────────────

describe("analysis", () => {
  const hat = sp({ ...fixturePin("hatbox"), id: "PHUK-H" });
  const sale = (id: string, title: string, price: number, daysAgo = 10) => ({
    item_id: id, title, price: { value: String(price), currency: "USD" }, sold_date: new Date(NOW - daysAgo * 86_400_000).toISOString(), best_offer_accepted: false,
    url: `https://www.ebay.com/itm/${id}`,
  });
  const good = (i: number) => sale(`g${i}`, `Disney Hatbox Ghost pin LE 2000 Haunted Mansion 50th #${i}`, 30 + i);
  const near = (i: number) => sale(`n${i}`, `Disney Hatbox Ghost pin LE 500 Haunted Mansion 50th #${i}`, 40);
  const magnet = sale("m1", "Mickey Mouse fridge magnet", 3);

  function resultsFor(plan: ReturnType<typeof planExperiment>, rowsFor: (c: PlannedCall) => unknown[]): Map<string, CallResult> {
    return new Map(plan.calls.map(c => [c.key, {
      key: c.key, country: c.country, q: c.q, count: c.count, rank: c.rank, conditional: c.conditional, scenarios: c.scenarios,
      pinhuntIds: c.pinhuntIds, startedAt: new Date(NOW).toISOString(), latencyMs: c.count === 200 ? 900 : 600, ok: true,
      rows: rowsFor(c) as Record<string, unknown>[], rowCount: rowsFor(c).length, truncated: false, requestIds: [], cacheHit: false,
    }]));
  }

  it("matches, values and compares exactly as production would", () => {
    const plan = planExperiment([hat], { mode: "full", seed: "t" });
    // 40-row pages: 2 good sales after 38 near-misses/junk; 200-row pages: 5 good sales.
    const forty = [...Array.from({ length: 37 }, (_, i) => near(i)), magnet, good(1), good(2)];
    const deep = [...forty, good(3), good(4), good(5), good(5)];
    const results = resultsFor(plan, c => (c.count === 200 ? deep : forty));
    const a = analyse([hat], plan, results, { now: NOW, seed: "t" });
    expect(a.stats.A).toMatchObject({ pinsOk: 1, rawRows: 40, accepted: 2, pinsWithSale: 1, credits: 1 });
    expect(a.stats.A.rejectionReasons).toMatchObject({ edition_size_conflict: 37 });
    expect(a.stats.B).toMatchObject({ rawRows: 44, uniqueListings: 43, accepted: 5 });
    expect(a.stats.B.rejectionReasons).toMatchObject({ duplicate: 1 });
    expect(a.stats.A.pageFullShare).toBe(1);
    // Near-misses stored: all 37 at 40 rows, capped at 20 for 200 rows.
    expect(a.stats.A.storedRowsPerPin).toBe(2 + 37);
    expect(a.stats.B.storedRowsPerPin).toBe(5 + 20);
    expect(a.stats.B.bands.insufficient + a.stats.B.bands.low + a.stats.B.bands.medium + a.stats.B.bands.high).toBe(1);
    expect(a.stats.B.latencyP50).toBe(900);
    const ab = a.comparisons.find(c => c.x === "A" && c.y === "B")!;
    expect(ab.salesPerPin.diff).toBe(3);
    expect(formatReport(a, { plan, sampleSource: "test", generatedAt: "now" })).toMatch(/Decision rule/);
  });

  it("derived A/C are the first 40 rows of B/D; verification compares them with the real ones", () => {
    const pins = [hat, sp({ ...fixturePin("hatbox"), id: "PHUK-H2", title: "Hatbox Ghost Glow" })];
    const plan = planExperiment(pins, { mode: "derived", seed: "t", verifyPins: 2 });
    const deep = [...Array.from({ length: 40 }, (_, i) => near(i)), good(1)];
    const results = resultsFor(plan, c => (c.count === 200 ? deep : deep.slice(0, 40)));
    const a = analyse(pins, plan, results, { now: NOW, seed: "t" });
    expect(a.stats.A.accepted).toBe(0); // good(1) is row 41
    expect(a.stats.B.accepted).toBeGreaterThan(0);
    expect(a.truncation).toMatchObject({ mismatched: 0, valid: true });
    // A real 40-row page that differs from the truncation marks derived results invalid.
    const bad = resultsFor(plan, c => (c.count === 200 ? deep : [good(9)]));
    const b = analyse(pins, plan, bad, { now: NOW, seed: "t" });
    expect(b.derivedInvalid).toBe(true);
    expect(b.decision.join("\n")).toMatch(/INVALID/);
  });

  it("fallback rows are used when the first search found nothing", () => {
    const belle = sp(pin("PHUK-B", "Hatbox Ghost", "Haunted Mansion Mystery Set", "WDW", "LE", 2000));
    const plan = planExperiment([belle], { mode: "full", seed: "t" });
    const results = resultsFor(plan, c => (c.conditional ? [good(1)] : c.q.includes("Haunted") ? [] : [good(2)]));
    expect(neededFallbacks(plan, results).size).toBe(2);
    const a = analyse([belle], plan, results, { now: NOW, seed: "t" });
    expect(a.stats.C).toMatchObject({ fallbacksUsed: 1, credits: 2 });
    expect(a.stats.A).toMatchObject({ fallbacksUsed: 0, credits: 1 });
  });

  it("validation: one row per listing across scenarios, judgements joined back per scenario", () => {
    const plan = planExperiment([hat], { mode: "full", seed: "t" });
    const results = resultsFor(plan, c => (c.count === 200 ? [good(1), good(2), good(3)] : [good(1)]));
    const a = analyse([hat], plan, results, { now: NOW, seed: "t" });
    const rows = validationSample(a.outcomes, new Map([[hat.pinhuntId, hat]]), "t");
    const col = (name: string) => rows[0].indexOf(name);
    expect(rows[0]).toContain("judgement");
    expect(rows).toHaveLength(1 + 3);
    const g1 = rows.find(r => r[0] === "PHUK-H|g1")!;
    expect(g1[col("scenarios")]).toBe("A B C D");
    expect(g1[col("decision")]).toBe("accepted");
    // Fill in: g1 correct, g2 wrong, g3 left blank.
    const filled = rows.map((r, i) => (i === 0 ? r : r.map((v, c) => (c === col("judgement") ? (r[0].endsWith("g1") ? "correct" : r[0].endsWith("g2") ? "wrong" : "") : v))));
    const judgements = readJudgements(toCsv(filled));
    expect(judgements.size).toBe(2);
    const b = analyse([hat], plan, results, { now: NOW, seed: "t", judgements });
    expect(b.stats.A.accuracy).toEqual({ judged: 1, correct: 1, precision: 1 });
    expect(b.stats.B.accuracy).toEqual({ judged: 2, correct: 1, precision: 0.5 });
    expect(b.stats.B.falsePositive).toEqual({ judged: 2, errors: 1, rate: 0.5 });
  });

  it("validation includes rejected listings by reason; false negatives and cost per accurate pin", () => {
    const plan = planExperiment([hat], { mode: "full", seed: "t" });
    const wrongPin = (i: number) => ({ ...sale(`r${i}`, `Disney Haunted Mansion Madame Leota Mystery pin #${i}`, 12), image: "https://i.ebayimg.com/x.jpg" });
    const results = resultsFor(plan, c => (c.count === 200 ? [good(1), wrongPin(1), wrongPin(2)] : [wrongPin(1)]));
    const a = analyse([hat], plan, results, { now: NOW, seed: "t" });
    const rows = validationSample(a.outcomes, new Map([[hat.pinhuntId, hat]]), "t");
    const col = (name: string) => rows[0].indexOf(name);
    const rej = rows.filter(r => r[col("decision")] === "rejected");
    expect(rej).toHaveLength(2);
    expect(rej[0][col("reason")]).not.toBe("");
    expect(rej.find(r => r[0] === "PHUK-H|r1")![col("listing_image_url")]).toBe("https://i.ebayimg.com/x.jpg");
    expect(new Set(rows.slice(1).map(r => r[0])).size).toBe(rows.length - 1); // deduped across scenarios
    // r1 is really the pin (a false negative), r2 is not; g1 correct.
    const judgements = new Map([["PHUK-H|r1", "correct"], ["PHUK-H|r2", "wrong"], ["PHUK-H|g1", "correct"]] as const);
    const b = analyse([hat], plan, results, { now: NOW, seed: "t", judgements });
    expect(b.stats.A.falseNegative).toMatchObject({ judged: 1, errors: 1, rate: 1 });
    expect(b.stats.B.falseNegative).toMatchObject({ judged: 2, errors: 1, rate: 0.5 });
    // A found no accepted sale; its one rejected listing was judged correct.
    expect(b.stats.A.fnCoverage).toMatchObject({ pinsWithoutSale: 1, observedGain: 1 });
    expect(b.stats.B.accurate?.anyValidated).toBe(b.stats.B.bands.insufficient === 1 ? 0 : 1);
    const report = formatReport(b, { plan, sampleSource: "test", generatedAt: "now", rates: [{ label: "$3 / 1,000 (PAYG)", usdPerCredit: 0.003 }] });
    expect(report).toMatch(/Cost per accurately valued pin/);
    expect(report).toMatch(/\$3 \/ 1,000/);
    expect(report).toMatch(/False negatives by rejection reason/);
  });

  it("CSV round trip and statistics", () => {
    const rows = [["a", 'he said "hi", ok'], ["line\nbreak", ""]];
    expect(parseCsv(toCsv(rows))).toEqual([["a", 'he said "hi", ok'], ["line\nbreak", ""]]);
    expect(mcnemarExactP(0, 0)).toBe(1);
    expect(mcnemarExactP(0, 10)).toBeCloseTo(2 / 1024, 6);
    const r = pairedComparison([0, 0, 0, 0, 1], [1, 1, 1, 0, 1], "s");
    expect(r.diff).toBeCloseTo(0.6);
    expect(r.yOnly).toBe(3);
    expect(r.ciLow).toBeLessThanOrEqual(r.diff);
    expect(r.ciHigh).toBeGreaterThanOrEqual(r.diff);
  });
});

// ─── Sample builder ──────────────────────────────────────────────────────────

describe("sample builder", () => {
  it("the read-only client throws on any write or rpc, allows select", () => {
    const builder = { select: vi.fn((_cols: string) => "selected"), insert: vi.fn(), update: vi.fn(), upsert: vi.fn(), delete: vi.fn() };
    const db = readOnlyDb({ from: (_table: string) => builder, rpc: vi.fn(), storage: {} });
    expect(db.from("pins").select("id")).toBe("selected");
    for (const m of ["insert", "update", "upsert", "delete"] as const) expect(() => db.from("pins")[m]).toThrow(ReadOnlyViolation);
    expect(() => db.rpc).toThrow(ReadOnlyViolation);
    expect(() => db.storage).toThrow(ReadOnlyViolation);
    expect(builder.insert).not.toHaveBeenCalled();
  });

  const signals = (over: Partial<DemandSignals> = {}): DemandSignals => ({
    collected: new Set(), liveUs: new Set(), liveUk: new Set(), sellerStock: new Set(), searched: new Set(), ...over,
  });
  const light = (i: number, over: Partial<LightPin> = {}): LightPin => ({
    uuid: `u${i}`, pinhuntId: `PHUK-${String(i).padStart(8, "0")}`, title: `Stitch ${i}`, collection: "Surf Series", origin: "WDW", edition: "OE", le: null, year: 2026, ...over,
  });

  it("tags strata", () => {
    const t = strataTags(light(1, { collection: "Stitch Mystery Set", title: "Stitch", le: 500, origin: "Loungefly", year: 2015 }), signals({ collected: new Set(["u1"]), searched: new Set(["u1"]) }));
    expect(t).toEqual(expect.arrayContaining(["popular", "older", "le_small", "loungefly", "mystery_short", "searched"]));
    expect(strataTags(light(2, { origin: "DLP" }), signals())).toEqual(expect.arrayContaining(["recent", "paris", "never_searched"]));
  });

  it("draws a deterministic, stratified, half-searched sample without repeats", () => {
    const cands = Array.from({ length: 400 }, (_, i) => light(i, { origin: i % 5 === 0 ? "DLP" : "WDW" }));
    const sig = signals({ searched: new Set(cands.filter((_, i) => i % 2 === 0).map(c => c.uuid)) });
    const alloc = [{ name: "recent", market: "US" as const, tag: "recent", n: 20 }, { name: "paris", market: "UK" as const, tag: "paris", n: 10 }];
    const a = drawSample(cands, sig, "seed", alloc);
    expect(a.drawn).toHaveLength(30);
    expect(new Set(a.drawn.map(d => d.light.uuid)).size).toBe(30);
    expect(a.drawn.filter(d => d.stratum === "recent").every(d => d.light.origin !== "DLP")).toBe(true);
    expect(a.drawn.filter(d => d.stratum === "recent" && d.searchedBefore)).toHaveLength(10);
    expect(drawSample([...cands].reverse(), sig, "seed", alloc).drawn.map(d => d.light.uuid)).toEqual(a.drawn.map(d => d.light.uuid));
    expect(drawSample(cands, sig, "other", alloc).drawn.map(d => d.light.uuid)).not.toEqual(a.drawn.map(d => d.light.uuid));
  });
});
