/**
 * SupabaseRefreshStore (SG-06, #409) against a recording fake client: the
 * right tables, filters, conflict key and RPCs. No network.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { RefreshStoreError, SupabaseRefreshStore } from "./store";

const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);

type Result = { data?: unknown; error?: unknown; count?: number };
interface Call { table: string; ops: Array<[string, unknown[]]> }

function fakeDb(results: Record<string, Result | ((call: Call) => Result)>) {
  const calls: Call[] = [];
  const rpcs: Array<[string, unknown]> = [];
  const resolve = (call: Call): Result => {
    const opNames = call.ops.map(o => o[0]);
    const key = [`${call.table}:${opNames.find(o => ["upsert", "delete", "insert"].includes(o)) ?? "select"}`, call.table].find(k => k in results);
    const r = key ? results[key] : undefined;
    return (typeof r === "function" ? r(call) : r) ?? { data: [], error: null };
  };
  const from = (table: string) => {
    const call: Call = { table, ops: [] };
    calls.push(call);
    const b: Record<string, unknown> = {};
    for (const op of ["select", "eq", "in", "gt", "gte", "or", "order", "range", "upsert", "insert", "delete", "maybeSingle"]) {
      b[op] = (...args: unknown[]) => {
        call.ops.push([op, args]);
        return b;
      };
    }
    b.then = (ok: (r: Result) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(resolve(call)).then(ok, bad);
    return b;
  };
  const rpc = (name: string, args: unknown) => {
    rpcs.push([name, args]);
    return Promise.resolve((results[`rpc:${name}`] as Result) ?? { data: null, error: null });
  };
  return { db: { from, rpc } as unknown as SupabaseClient, calls, rpcs };
}

const op = (c: { ops: Array<[string, unknown[]]> }, name: string) => c.ops.filter(o => o[0] === name).map(o => o[1]);

describe("SupabaseRefreshStore", () => {
  it("upserts listings on (source_id, external_id, pin_id) without first_seen_at", async () => {
    const { db, calls } = fakeDb({});
    await new SupabaseRefreshStore(db, {}).upsertListings([{ source_id: "s:a", external_id: "1", pin_id: "p" } as never]);
    const c = calls.find(x => x.table === "market_listings")!;
    const [rows, options] = op(c, "upsert")[0] as [Array<Record<string, unknown>>, Record<string, unknown>];
    expect(options).toEqual({ onConflict: "source_id,external_id,pin_id" });
    expect(rows[0]).not.toHaveProperty("first_seen_at");
  });

  it("reads the cache from unexpired rows (or rows with no expiry), keeping the latest last_seen_at", async () => {
    const { db, calls } = fakeDb({
      market_listings: {
        data: [
          { pin_id: "p1", source_id: "s:a", last_seen_at: "2026-10-10T00:00:00Z" },
          { pin_id: "p1", source_id: "s:a", last_seen_at: "2026-10-15T00:00:00Z" },
        ],
        error: null,
      },
    });
    const m = await new SupabaseRefreshStore(db, {}).lastSeen(["p1"], ["s:a"], NOW);
    expect(m.get("p1|s:a")).toBe("2026-10-15T00:00:00Z");
    const c = calls[0];
    // Rows of a source with no age-based expiry have expires_at NULL (055) and still count.
    expect(op(c, "or")).toEqual([[`expires_at.is.null,expires_at.gt.${new Date(NOW).toISOString()}`]]);
    expect(op(c, "gt")).toEqual([]);
    expect(op(c, "in")).toEqual([["pin_id", ["p1"]], ["source_id", ["s:a"]]]);
  });

  it("counts expired rows with the purge rule and purges through purge_market_listings", async () => {
    const { db, calls, rpcs } = fakeDb({
      "market_sources": { data: [{ id: "soldgraph:ebay_gb_sold", provider: "soldgraph", market: "UK", evidence_type: "sold", enabled: true, retention_days: 30 }], error: null },
      "market_listings": { count: 4, error: null },
      "rpc:purge_market_listings": { data: 4, error: null },
    });
    const store = new SupabaseRefreshStore(db, {});
    expect(await store.countExpired(null, NOW)).toEqual([{ sourceId: "soldgraph:ebay_gb_sold", count: 4 }]);
    const c = calls.find(x => x.table === "market_listings")!;
    const cutoff = new Date(NOW - 30 * 86_400_000).toISOString();
    expect(op(c, "or")).toEqual([[`expires_at.lte.${new Date(NOW).toISOString()},last_seen_at.lte.${cutoff}`]]);
    expect(await store.purgeExpired("soldgraph:ebay_gb_sold")).toBe(4);
    expect(rpcs).toEqual([["purge_market_listings", { p_source_id: "soldgraph:ebay_gb_sold", p_all: false }]]);
  });

  it("never counts rows of a source with unlimited retention (retention_days NULL)", async () => {
    const { db, calls } = fakeDb({
      "market_sources": {
        data: [
          { id: "soldgraph:ebay_gb_sold", provider: "soldgraph", market: "UK", evidence_type: "sold", enabled: true, retention_days: null },
          { id: "ebay_browse:ebay_gb_active", provider: "ebay_browse", market: "UK", evidence_type: "active", enabled: false, retention_days: 30 },
        ],
        error: null,
      },
      "market_listings": { count: 2, error: null },
    });
    const store = new SupabaseRefreshStore(db, {});
    expect(await store.countExpired(null, NOW)).toEqual([{ sourceId: "ebay_browse:ebay_gb_active", count: 2 }]);
    const counted = calls.filter(x => x.table === "market_listings").map(c => op(c, "eq")[0]);
    expect(counted).toEqual([["source_id", "ebay_browse:ebay_gb_active"]]);
    expect(await store.loadSources()).toEqual([
      expect.objectContaining({ id: "soldgraph:ebay_gb_sold", retentionDays: null }),
      expect.objectContaining({ id: "ebay_browse:ebay_gb_active", retentionDays: 30 }),
    ]);
  });

  it("uses the default budget (SOLDGRAPH_MONTHLY_LIMIT or 100, hard stop) when no row exists", async () => {
    const { db } = fakeDb({
      "rpc:get_provider_month_usage": { data: [{ credits: 7, requests: 9 }], error: null },
      provider_budgets: { data: null, error: null },
    });
    expect(await new SupabaseRefreshStore(db, {}).budget("2026-10")).toEqual({
      month: "2026-10", usedCredits: 7, requests: 9, limitCredits: 100, hardStop: true, origin: "default",
    });
  });

  it("throws generic errors with no database detail", async () => {
    const { db } = fakeDb({ market_sources: { data: null, error: { message: "relation secret_detail does not exist" } } });
    const err = await new SupabaseRefreshStore(db, {}).loadSources().catch(e => e);
    expect(err).toBeInstanceOf(RefreshStoreError);
    expect(String(err.message)).not.toMatch(/secret_detail/);
  });

  it("maps market_sources rows, skipping malformed ones", async () => {
    const { db } = fakeDb({
      market_sources: {
        data: [
          { id: "soldgraph:vinted_gb_active", provider: "soldgraph", market: "UK", evidence_type: "active", enabled: true, retention_days: 14 },
          { id: "bad", market: "DE", evidence_type: "sold" },
        ],
        error: null,
      },
    });
    expect(await new SupabaseRefreshStore(db, {}).loadSources()).toEqual([
      { id: "soldgraph:vinted_gb_active", provider: "soldgraph", market: "UK", evidenceType: "active", enabled: true, retentionDays: 14 },
    ]);
  });
});

// Refresh, price requests and the leads/batch CLIs all revalue through
// SupabaseRefreshStore.revalue, so this is the refresh write path.
describe("SupabaseRefreshStore.revalue: values built from a valuation-disabled source", () => {
  const PIN = "3f2b8c1e-9d4a-4c6b-8e2f-1a2b3c4d5e6f";
  const ON = { MARKET_VALUATION_V2_ENABLED: "true" } as NodeJS.ProcessEnv;
  const OFF_BROWSE = { ...ON, MARKET_SOURCES_DISABLED_VALUATION: "ebay_browse:*" } as NodeJS.ProcessEnv;
  const browseValue = {
    pin_id: PIN, market: "UK", currency: "GBP", low: "9.00", fair: "11.00", high: "15.00", sold_count: 0, active_count: 5,
    confidence_score: 40, confidence_band: "low",
    sources: [{ source_id: "ebay_browse:ebay_gb_active", count: 5, latest_date: "2026-12-04" }],
    source_summaries: [], method_version: "v2.2", calculated_at: "2026-12-04T15:00:00+00:00",
    expires_at: "2026-12-11T15:00:00+00:00", updated_at: "2026-12-04T15:00:00+00:00",
  };
  const writes = (calls: Call[]) =>
    calls.flatMap(c => c.ops.filter(o => ["insert", "upsert"].includes(o[0])).map(o => ({ table: c.table, op: o[0], rows: o[1][0] as Array<Record<string, unknown>> })));

  it("copies the old value to history when it has none, then overwrites", async () => {
    const { db, calls } = fakeDb({
      market_valuations: { data: [browseValue], error: null },
      market_valuation_history: { data: [], error: null },
    });
    const res = await new SupabaseRefreshStore(db, OFF_BROWSE).revalue(PIN, NOW);
    expect(res.status).toBe("saved");
    const w = writes(calls);
    expect(w.map(x => `${x.table}:${x.op}`)).toEqual(["market_valuation_history:insert", "market_valuation_history:insert", "market_valuations:upsert"]);
    expect(w[0].rows).toHaveLength(1);
    expect(w[0].rows[0]).toMatchObject({ market: "UK", fair: "11.00", calculated_at: browseValue.calculated_at, sources: browseValue.sources });
  });

  it("history already holds it: nothing copied", async () => {
    const { db, calls } = fakeDb({
      market_valuations: { data: [browseValue], error: null },
      market_valuation_history: { data: [{ market: "UK", calculated_at: "2026-12-04T15:00:00.000Z" }], error: null },
    });
    await new SupabaseRefreshStore(db, OFF_BROWSE).revalue(PIN, NOW);
    expect(writes(calls).map(x => `${x.table}:${x.op}`)).toEqual(["market_valuation_history:insert", "market_valuations:upsert"]);
  });

  it("copy fails → no overwrite", async () => {
    const { db, calls } = fakeDb({
      market_valuations: { data: [browseValue], error: null },
      market_valuation_history: { data: [], error: null },
      "market_valuation_history:insert": { data: null, error: { message: "secret detail" } },
    });
    const err = await new SupabaseRefreshStore(db, OFF_BROWSE).revalue(PIN, NOW).catch(e => e);
    expect(String(err.message)).toBe("valuation v2: preserve previous valuation failed");
    expect(writes(calls).some(x => x.op === "upsert")).toBe(false);
  });

  it("history read fails → no overwrite", async () => {
    const { db, calls } = fakeDb({
      market_valuations: { data: [browseValue], error: null },
      market_valuation_history: { data: null, error: { message: "secret detail" } },
    });
    await expect(new SupabaseRefreshStore(db, OFF_BROWSE).revalue(PIN, NOW)).rejects.toThrow(/^valuation v2: /);
    expect(writes(calls).some(x => x.op === "upsert")).toBe(false);
  });

  it("MARKET_SOURCES_DISABLED_VALUATION unset: no current-value read, saves as before", async () => {
    const { db, calls } = fakeDb({ market_valuations: { data: [browseValue], error: null } });
    await new SupabaseRefreshStore(db, ON).revalue(PIN, NOW);
    expect(calls.some(c => c.table === "market_valuations" && c.ops.some(o => o[0] === "select"))).toBe(false);
    expect(writes(calls).map(x => `${x.table}:${x.op}`)).toEqual(["market_valuation_history:insert", "market_valuations:upsert"]);
  });
});
