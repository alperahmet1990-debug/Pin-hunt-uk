/**
 * Demand-led asking refresh: the read-only loader (mocked Supabase), the
 * dry run (plan + worst-case credits through the refresh's dry run) and
 * --apply (flag, then the refresh's applyBlockers for the whole plan, then
 * one ceilinged refresh per source). No database, no provider.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { loadDemandCandidates, type DemandLoad } from "./demand-store";
import { formatDemand, parseDemandArgs, previewEnv, runDemandRefresh, type DemandCliOptions } from "./demand-run";
import { NO_SIGNALS } from "./demand";
import type { RefreshOptions, RefreshPlan, RefreshResult } from "./refresh";
import { executeDemandCli } from "./cli";
import type { RefreshStore } from "./types";
import { fixturePin } from "../__fixtures__/load";

const NOW = Date.parse("2026-12-11T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const GB = "soldgraph:ebay_gb_active";
const VGB = "soldgraph:vinted_gb_active";

// ─── Fake Supabase (selects only; any write fails the test) ─────────────────

function fakeDb(tables: Record<string, Array<Record<string, unknown>>>) {
  const reads: Array<{ table: string; select: string; filters: string[] }> = [];
  let writes = 0;
  const db = {
    from(table: string) {
      const read = { table, select: "", filters: [] as string[] };
      reads.push(read);
      let rows = [...(tables[table] ?? [])];
      let range: [number, number] | null = null;
      let limit: number | null = null;
      const write = () => { writes++; throw new Error("write attempted"); };
      const q: Record<string, unknown> = {
        select: (c: string) => { read.select = c; return q; },
        in: (c: string, v: unknown[]) => { read.filters.push(`${c} in`); rows = rows.filter(r => v.includes(r[c])); return q; },
        eq: (c: string, v: unknown) => { read.filters.push(`${c}=${v}`); rows = rows.filter(r => r[c] === v); return q; },
        gte: (c: string, v: string) => { read.filters.push(`${c}>=`); rows = rows.filter(r => String(r[c]) >= v); return q; },
        order: () => q,
        or: (f: string) => { read.filters.push(`or ${f}`); return q; },
        is: (c: string) => { read.filters.push(`${c} is`); return q; },
        gt: (c: string) => { read.filters.push(`${c}>`); return q; },
        lt: (c: string) => { read.filters.push(`${c}<`); return q; },
        not: (c: string) => { read.filters.push(`not ${c}`); return q; },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        single: async () => ({ data: rows[0] ?? null, error: null }),
        range: (a: number, b: number) => { range = [a, b]; return q; },
        limit: (n: number) => { limit = n; return q; },
        then: (ok: (r: unknown) => unknown) => {
          let data = rows;
          if (range) data = data.slice(range[0], range[1] + 1);
          if (limit !== null) data = data.slice(0, limit);
          return Promise.resolve({ data, error: null }).then(ok);
        },
        insert: write, upsert: write, update: write, delete: write, rpc: write,
      };
      return q;
    },
    rpc: () => { writes++; throw new Error("rpc attempted"); },
  };
  return { db: db as unknown as SupabaseClient, reads, writes: () => writes };
}

const TABLES = {
  user_pins: [
    { pin_id: "u1", user_id: "a", status: "wanted", updated_at: daysAgo(1) },
    { pin_id: "u1", user_id: "b", status: "wanted", updated_at: daysAgo(30) },
    { pin_id: "u1", user_id: "c", status: "for_trade", updated_at: daysAgo(2) },
    { pin_id: "u2", user_id: "a", status: "owned", updated_at: daysAgo(5) },
    { pin_id: "u3", user_id: "a", status: "traded", updated_at: daysAgo(1) },
  ],
  market_price_requests: [
    { pin_id: "u2", origin: "user", created_at: daysAgo(3) },
    { pin_id: "u2", origin: "batch", created_at: daysAgo(3) },
    { pin_id: "u1", origin: "user", created_at: daysAgo(400) },
  ],
  pins: [
    { id: "u1", pinhunt_id: "PHUK-1", origin: "Disneyland Paris", release_year: 2026 },
    { id: "u2", pinhunt_id: "PHUK-2", origin: "Walt Disney World", release_year: 2010 },
    { id: "u3", pinhunt_id: "PHUK-3", origin: null, release_year: null },
  ],
  market_valuations: [
    { pin_id: "u1", market: "UK", confidence_band: "low" },
    { pin_id: "u2", market: "UK", confidence_band: "high" },
  ],
  market_listings: [
    { pin_id: "u1", source_id: GB, last_seen_at: daysAgo(20), accepted: true, price_kind: "active" },
    { pin_id: "u1", source_id: GB, last_seen_at: daysAgo(40), accepted: true, price_kind: "active" },
    { pin_id: "u1", source_id: "ebay_browse:ebay_us_active", last_seen_at: daysAgo(1), accepted: true, price_kind: "active" },
  ],
};

describe("loadDemandCandidates (read-only)", () => {
  it("builds decayed signals, sold bands and last refresh per source from selects only", async () => {
    const f = fakeDb(TABLES);
    const load = await loadDemandCandidates(f.db, { now: NOW, sources: [GB, VGB] });
    expect(f.writes()).toBe(0);
    expect(new Set(f.reads.map(r => r.table))).toEqual(new Set(["user_pins", "market_price_requests", "pins", "market_valuations", "market_listings"]));
    expect(load.notLoaded).toEqual(["scans", "views", "ukSellerStock"]);
    expect(load.candidates.map(c => `${c.pinId}|${c.market}|${c.soldBand}`)).toEqual(["PHUK-1|UK|low", "PHUK-2|UK|high"]);
    const p1 = load.candidates[0];
    expect(p1.signals.iso).toBeCloseTo(Math.pow(0.5, 1 / 30) + 0.5, 6);
    expect(p1.signals.forTrade).toBeCloseTo(Math.pow(0.5, 2 / 30), 6);
    expect(p1.signals.priceRequests).toBe(0); // older than 180 days
    expect(p1.signals).toMatchObject({ recent: true, dlpOrUkOrigin: true, liveUk: 2, liveUs: 1, scans: 0, views: 0, ukSellerStock: false });
    expect(p1.lastAskingRefresh).toEqual({ [GB]: daysAgo(20), "ebay_browse:ebay_us_active": daysAgo(1) });
    expect(load.candidates[1].signals.priceRequests).toBeCloseTo(Math.pow(0.5, 3 / 30), 6); // the batch request doesn't count
  });

  it("reports a capped read as partial, and reads nothing without a known source", async () => {
    const f = fakeDb(TABLES);
    const load = await loadDemandCandidates(f.db, { now: NOW, sources: [GB], caps: { userPins: 2 } });
    expect(load.truncated).toEqual(["user_pins (first 2 rows)"]);
    const none = fakeDb(TABLES);
    expect((await loadDemandCandidates(none.db, { now: NOW, sources: ["made:up"] })).candidates).toEqual([]);
    expect(none.reads).toEqual([]);
  });
});

// ─── Run (mocked load + refresh) ────────────────────────────────────────────

const LOAD: DemandLoad = {
  candidates: [
    { pinId: "PHUK-1", market: "UK", soldBand: "low", signals: { ...NO_SIGNALS, iso: 2, priceRequests: 1 } },
    { pinId: "PHUK-2", market: "UK", soldBand: null, signals: { ...NO_SIGNALS, owned: 1 } },
    { pinId: "PHUK-3", market: "UK", soldBand: "high", signals: { ...NO_SIGNALS, iso: 5 } },
    { pinId: "PHUK-4", market: "FR", soldBand: null, signals: { ...NO_SIGNALS, iso: 1 } },
  ],
  pinsWithSignals: 4,
  truncated: [],
  notLoaded: ["scans", "views", "ukSellerStock"],
};

const plan = (worst: number, over: Partial<RefreshPlan> = {}): RefreshPlan => ({
  pins: [], missingPins: [], missingSources: [], disabledSources: [], filters: [], uniqueSearches: worst, sharedSearches: 0,
  worstCaseCredits: worst, perPinCreditLimit: 1, budget: { month: "2026-12", limitCredits: 100, usedCredits: 10, hardStop: true, origin: "row" } as RefreshPlan["budget"],
  remainingCredits: 90, overBudget: false, ...over,
});

function harness(env: NodeJS.ProcessEnv, planOver: Partial<RefreshPlan> = {}) {
  const calls: RefreshOptions[] = [];
  const refresh = vi.fn(async (o: RefreshOptions): Promise<RefreshResult> => {
    calls.push(o);
    const p = plan(o.pinhuntIds.length, planOver);
    return { plan: p, applied: o.apply, blockers: [], pins: [], creditsSpent: o.apply ? p.worstCaseCredits : 0, listingsWritten: 0, storedRowsReplaced: 0, otherPinsRevalued: 0 };
  });
  const load = vi.fn(async () => LOAD);
  return { deps: { env, now: () => NOW, load, refresh }, calls, refresh, load };
}

const dry = (over: Partial<DemandCliOptions> = {}): DemandCliOptions => ({ command: "demand", apply: false, confirmCredits: null, ...over });
const READY = {
  MARKET_DEMAND_REFRESH_ENABLED: "true", MARKET_DEMAND_REFRESH_SOURCES: `${GB},${VGB}`, MARKET_SOURCES_ENABLED_ACTIVE: `${GB},${VGB}`,
  SOLDGRAPH_ENABLED: "true", SOLDGRAPH_API_KEY: "test-key-not-real",
};

describe("demand refresh: dry run", () => {
  it("plans with the flag and opt-in previewed, prices each source through the refresh dry run, and sends nothing", async () => {
    const h = harness({});
    const r = await runDemandRefresh(dry({ sources: [GB, VGB] }), h.deps);
    expect(r.enabled).toBe(false);
    expect(r.searches.map(s => `${s.pinId}|${s.sourceId}`).sort()).toEqual([`PHUK-1|${GB}`, `PHUK-1|${VGB}`, `PHUK-2|${GB}`, `PHUK-2|${VGB}`]);
    expect(h.calls.every(c => c.apply === false && c.sources.length === 1 && c.pinhuntIds.length <= 50)).toBe(true);
    expect(r.groups.map(g => [g.sourceId, g.pinhuntIds])).toEqual([[GB, ["PHUK-1", "PHUK-2"]], [VGB, ["PHUK-1", "PHUK-2"]]]);
    expect(r.worstCaseCredits).toBe(4);
    expect(r.sourceNotes.map(n => n.sourceId)).toEqual([GB, VGB]); // not opted in for real
    const text = formatDemand(r, dry()).join("\n");
    expect(text).toMatch(/dry run/);
    expect(text).toMatch(/Worst case: 4 credit\(s\) in total; 90 left this month/);
    expect(text).toMatch(/--apply --confirm-credits 4/);
  });

  it("previewEnv only adds the flag and opt-in; ingest controls still apply", () => {
    expect(previewEnv({ MARKET_SOURCES_ENABLED_ACTIVE: "x:y" }, [GB])).toMatchObject({ MARKET_DEMAND_REFRESH_ENABLED: "true", MARKET_SOURCES_ENABLED_ACTIVE: `x:y,${GB}` });
  });

  it("nothing requested: no load, no plan", async () => {
    const h = harness({});
    const r = await runDemandRefresh(dry(), h.deps);
    expect(h.load).not.toHaveBeenCalled();
    expect(r.searches).toEqual([]);
    expect(r.worstCaseCredits).toBe(0);
  });
});

describe("demand refresh: --apply", () => {
  it("refuses with the flag off, and sends nothing", async () => {
    const h = harness({ ...READY, MARKET_DEMAND_REFRESH_ENABLED: "" });
    const r = await runDemandRefresh(dry({ apply: true, confirmCredits: 0 }), h.deps);
    expect(r.applied).toBe(false);
    expect(r.blockers[0]).toMatch(/MARKET_DEMAND_REFRESH_ENABLED is not "true"/);
    expect(h.calls.some(c => c.apply)).toBe(false);
  });

  it("reuses the refresh's applyBlockers: kill switch, key, opt-in, ingest controls, budget, confirm-credits", async () => {
    const h = harness({ ...READY, SOLDGRAPH_ENABLED: "", SOLDGRAPH_API_KEY: "", MARKET_SOURCES_DISABLED_INGEST: VGB }, { remainingCredits: 1 });
    // VGB is disabled for ingest: the planner (real env) drops it, so only GB is planned.
    const r = await runDemandRefresh(dry({ apply: true, confirmCredits: 99 }), h.deps);
    expect(r.blockers).toEqual(expect.arrayContaining([
      'SOLDGRAPH_ENABLED is not "true" for this command',
      "SOLDGRAPH_API_KEY is not set",
      "worst case 2 credit(s) is more than the 1 left this month",
      "--confirm-credits must equal the worst case shown (2), not 99",
    ]));
    expect(h.calls.some(c => c.apply)).toBe(false);
    const notOpted = harness({ ...READY, MARKET_SOURCES_ENABLED_ACTIVE: "" });
    const r2 = await runDemandRefresh(dry({ apply: true, confirmCredits: 0, sources: [GB] }), notOpted.deps);
    expect(r2.blockers).toEqual(expect.arrayContaining([expect.stringMatching(/nothing is planned/)]));
    expect(notOpted.calls).toEqual([]);
    const disabled = harness(READY, { disabledSources: [GB] });
    const r3 = await runDemandRefresh(dry({ apply: true, confirmCredits: 4 }), disabled.deps);
    expect(r3.blockers).toContain(`market_sources not enabled for: ${GB}`);
  });

  it("all checks pass: one refresh per source, each capped at its own worst case", async () => {
    const h = harness(READY);
    const r = await runDemandRefresh(dry({ apply: true, confirmCredits: 4 }), h.deps);
    expect(r.blockers).toEqual([]);
    const applied = h.calls.filter(c => c.apply);
    expect(applied.map(c => [c.sources[0], c.creditCeiling, c.confirmCredits])).toEqual([[GB, 2, null], [VGB, 2, null]]);
    expect(r).toMatchObject({ applied: true, creditsSpent: 4, stoppedEarly: null });
  });

  it("stops at the first refresh that is refused or stopped", async () => {
    const h = harness(READY);
    h.refresh.mockImplementation(async (o: RefreshOptions) => (h.calls.push(o), {
      plan: plan(2), applied: o.apply, blockers: [], pins: [], creditsSpent: o.apply ? 1 : 0, listingsWritten: 0, storedRowsReplaced: 0, otherPinsRevalued: 0,
      ...(o.apply ? { stoppedBy: "budget" as const } : {}),
    }));
    const r = await runDemandRefresh(dry({ apply: true, confirmCredits: 4 }), h.deps);
    expect(h.calls.filter(c => c.apply)).toHaveLength(1);
    expect(r.stoppedEarly).toMatch(/stopped \(budget\)/);
  });
});

describe("CLI", () => {
  it("parses flags; --dry-run is the default", () => {
    expect(parseDemandArgs(["--dry-run", "--sources", `${GB}, ${VGB}`, "--max", "20"])).toEqual({ command: "demand", apply: false, confirmCredits: null, sources: [GB, VGB], maxSearches: 20 });
    expect(parseDemandArgs(["--apply", "--confirm-credits", "3"])).toMatchObject({ apply: true, confirmCredits: 3 });
    expect(() => parseDemandArgs(["--max", "0"])).toThrow(/--max/);
    expect(() => parseDemandArgs(["--all"])).toThrow(/needs a value|Unknown/);
    expect(() => parseDemandArgs(["--production", "nope"])).toThrow(/production/);
    expect(() => parseDemandArgs(["stray"])).toThrow(/Unexpected/);
  });

  it("executeDemandCli dry run: mocked database for signals, mocked refresh store; real runRefresh dry run; no writes", async () => {
    const f = fakeDb(TABLES);
    const writes: string[] = [];
    const store = {
      loadSources: async () => [{ id: GB, provider: "soldgraph", market: "UK", evidenceType: "active", enabled: false, retentionDays: null }],
      loadPins: async (ids: string[]) => ids.map(id => ({ uuid: `uuid-${id}`, pinhuntId: id, pin: fixturePin("hatbox") })),
      lastSeen: async () => new Map<string, string>(),
      budget: async (month: string) => ({ month, usedCredits: 10, requests: 10, limitCredits: 100, hardStop: true, origin: "row" as const }),
      acceptedFor: async () => [], upsertListings: async () => { writes.push("upsert"); }, deleteListings: async () => { writes.push("delete"); },
      countExpired: async () => [], purgeExpired: async () => { writes.push("purge"); return 0; }, usageRows: async () => [],
      revalue: async () => { writes.push("revalue"); return { status: "disabled" }; },
    } as unknown as RefreshStore;
    const lines: string[] = [];
    const code = await executeDemandCli(dry({ sources: [GB] }), { db: f.db, store, env: {}, print: l => lines.push(l), now: () => NOW });
    expect(code).toBe(0);
    expect(f.writes()).toBe(0);
    expect(writes).toEqual([]);
    const text = lines.join("\n");
    expect(text).toMatch(/Planned searches: 1/);
    expect(text).toMatch(/PHUK-1 UK soldgraph:ebay_gb_active/);
    expect(text).toMatch(/Refresh soldgraph:ebay_gb_active: 1 pin\(s\), 1 search\(es\), worst case 1 credit\(s\)/);
    expect(text).toMatch(/market_sources not enabled: soldgraph:ebay_gb_active; --apply will refuse/);
    const refused = await executeDemandCli(dry({ sources: [GB], apply: true, confirmCredits: 1 }), { db: f.db, store, env: {}, print: () => {}, now: () => NOW });
    expect(refused).toBe(1);
    expect(writes).toEqual([]);
  });
});
