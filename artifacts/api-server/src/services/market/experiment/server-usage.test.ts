/**
 * #1118 decision 3: reading the server's Soldgraph ledger (selects only) and
 * turning the experiment's ledger into a guarded, re-runnable insert.
 */
import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { InMemoryUsageStore } from "../../soldgraph/usage-store";
import type { LedgerEntry } from "./ledger";
import { readOnlyDb } from "./sample";
import { EXPERIMENT_ROUTE, formatUsage, readServerUsage, recordUsageRows, recordUsageSql, writeRecordedUsage } from "./server-usage";

const NOW = Date.UTC(2026, 11, 11, 12);
const intent = (k: string, at: string): LedgerEntry => ({ type: "intent", at, key: k, scenarios: ["A"], pinhuntIds: [], country: "us", q: "q", count: null, page: 1, idempotencyKey: k });
const done = (k: string, credits: number): LedgerEntry => ({ type: "done", at: "", key: k, idempotencyKey: k, credits, result: {} as never });

describe("record-usage", () => {
  const entries = [
    intent("aaaaaaaa-1", "2026-11-30T23:59:00.000Z"), done("aaaaaaaa-1", 1),
    intent("b2", "2026-12-01T00:01:00.000Z"), done("b2", 0), // failed job: free
    intent("b3", "2026-12-01T00:02:00.000Z"), // unconfirmed: counted
    intent("b4", "2026-12-01T00:03:00.000Z"), done("b4", 1),
  ];

  it("one row per calendar month; unconfirmed intents count 1", () => {
    const rows = recordUsageRows(entries);
    expect(rows.map(r => [r.month, r.credits, r.attempts])).toEqual([["2026-11", 1, 1], ["2026-12", 2, 3]]);
    expect(rows[1].idempotencyKey).toBe("valx-1118:aaaaaaaa-1:2026-12:2");
  });

  it("SQL: production guard first, delta insert, on conflict do nothing", () => {
    const sql = recordUsageSql(recordUsageRows(entries), "production", "2026-12-11T12:00:00Z");
    const guard = sql.indexOf("pinhunt-staging-marker");
    const insert = sql.indexOf("insert into public.provider_usage");
    expect(guard).toBeGreaterThan(0);
    expect(insert).toBeGreaterThan(guard);
    expect(sql).toMatch(/pinhunt_environment\(\)\) is distinct from 'production'/);
    expect(sql).toMatch(/where d\.delta > 0/);
    expect(sql).toMatch(/on conflict \(provider, idempotency_key\) do nothing/);
    expect(sql).toContain(`'${EXPERIMENT_ROUTE}'`);
    expect(sql.match(/insert into/g)).toHaveLength(2);
    expect(sql.trim().startsWith("--")).toBe(true);
    const staging = recordUsageSql(recordUsageRows(entries), "staging", "x");
    expect(staging).toMatch(/if not exists \(select 1 from storage\.buckets where id = 'pinhunt-staging-marker'\)/);
  });

  it("--write: one month only, records only what is not yet recorded, through the usage store", async () => {
    const rows = recordUsageRows(entries.slice(2));
    const store = new InMemoryUsageStore(() => NOW);
    expect(await writeRecordedUsage(store, rows, 0)).toMatchObject({ credits: 2, route: EXPERIMENT_ROUTE, status: "complete" });
    expect(await writeRecordedUsage(store, rows, 2)).toBeNull();
    expect(store.records).toHaveLength(1);
    await expect(writeRecordedUsage(store, recordUsageRows(entries), 0)).rejects.toThrow(/one month only/);
  });
});

describe("usage: server ledger read", () => {
  function fakeDb() {
    const calls: string[] = [];
    const rows = [
      { credits: 1, usage_month: "2026-12", occurred_at: "2026-12-05T00:00:00Z", idempotency_key: "u1" },
      { credits: 1, usage_month: "2026-11", occurred_at: "2026-11-20T00:00:00Z", idempotency_key: "u2" },
      { credits: 5, usage_month: "2026-12", occurred_at: "2026-12-06T00:00:00Z", idempotency_key: "valx-1118:x:2026-12:5" },
    ];
    const builder = (table: string, provider = "") => {
      const b: Record<string, unknown> = {};
      const chain = () => b;
      Object.assign(b, {
        select: (c: string) => (calls.push(`${table}.select(${c})`), b),
        eq: (c: string, v: string) => (c === "provider" ? builder(table, v) : chain()),
        gte: chain, order: chain,
        range: async () => ({ data: table === "provider_usage" && provider === "soldgraph" ? rows : [], error: null }),
        maybeSingle: async () => ({ data: provider === "soldgraph" ? { limit_credits: 300, hard_stop: true } : null, error: null }),
      });
      return b;
    };
    const db = { from: (t: string) => builder(t), rpc: () => { throw new Error("no"); } };
    return { db: readOnlyDb(db) as unknown as SupabaseClient, calls };
  }

  it("sums month and last-30-day credits, reads the budget row, selects only", async () => {
    const { db, calls } = fakeDb();
    const u = await readServerUsage(db, NOW);
    const v = u.providers.find(p => p.provider === "soldgraph")!;
    expect(v).toMatchObject({ month: "2026-12", monthCredits: 6, monthRequests: 2, last30DaysCredits: 7, experimentRecorded: 5, budget: { limitCredits: 300, hardStop: true } });
    expect(u.providers.find(p => p.provider === "soldgraph_seller_images")!.budget).toBeNull();
    expect(calls.every(c => c.includes(".select("))).toBe(true);
    const lines = formatUsage({ plan: "lite", remaining: 100, extra_requests: 0 }, u, 50);
    expect(lines.join("\n")).toMatch(/rolling 30 days/);
    expect(lines.join("\n")).toMatch(/server's budget would then exceed what the account has/);
  });
});
