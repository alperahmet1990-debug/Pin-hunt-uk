/**
 * The experiment's spend against the server's Soldgraph budget (#1118,
 * maintainer decision 3).
 *
 * The experiment and the production server share ONE Soldgraph account. The
 * account's allowance is a rolling 30 days (plan requests, plus PAYG extra
 * requests that never expire). The server's own ledger (provider_usage /
 * provider_budgets, migration 049) counts UTC calendar months and only sees
 * calls the server made. So experiment spend:
 *   - is taken from the account's allowance at once, and
 *   - is invisible to the server's monthly budget until it is recorded there
 *     (record-usage). Until then the server believes it has that much more
 *     headroom than the account really has.
 *
 * readServerUsage reads, through the read-only client, the rows the server
 * uses. recordUsageRows / recordUsageSql turn the experiment ledger into a
 * small guarded insert, by default as SQL for the maintainer's editor.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { monthOf, type SoldgraphUsageRecord, type UsageStore } from "../../soldgraph/usage-store";
import type { LedgerEntry, LedgerIntent } from "./ledger";

/** Ledgers on the shared Soldgraph account: valuation, and the seller sold-history sync. */
export const SERVER_SOLDGRAPH_PROVIDERS = ["soldgraph", "soldgraph_seller_images"] as const;
export const EXPERIMENT_ROUTE = "experiment/valuation-1118";
export const EXPERIMENT_KEY_PREFIX = "valx-1118";
const DAY = 86_400_000;

export interface ServerProviderUsage {
  provider: string;
  month: string;
  monthCredits: number;
  monthRequests: number;
  /** Credits in the last 30 days, to compare with Soldgraph's rolling window. */
  last30DaysCredits: number;
  /** provider_budgets row for the month; null = none (valuation then uses SOLDGRAPH_MONTHLY_LIMIT or 100 on the server, the seller sync 0). */
  budget: { limitCredits: number; hardStop: boolean } | null;
  /** Experiment spend already recorded in this ledger (all months). */
  experimentRecorded: number;
}

export interface ServerUsage {
  checkedAt: string;
  providers: ServerProviderUsage[];
}

/** Reads provider_usage / provider_budgets for the Soldgraph ledgers. Selects only. */
export async function readServerUsage(db: SupabaseClient, now: number): Promise<ServerUsage> {
  const month = monthOf(now);
  const monthStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1);
  const since = new Date(Math.min(monthStart, now - 30 * DAY)).toISOString();
  const providers: ServerProviderUsage[] = [];
  for (const provider of SERVER_SOLDGRAPH_PROVIDERS) {
    let monthCredits = 0;
    let monthRequests = 0;
    let last30 = 0;
    let experimentRecorded = 0;
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await db
        .from("provider_usage")
        .select("id, credits, usage_month, occurred_at, idempotency_key")
        .eq("provider", provider)
        .gte("occurred_at", since)
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`provider_usage read failed for ${provider}`);
      const rows = (data ?? []) as Array<{ credits: number; usage_month: string; occurred_at: string; idempotency_key: string }>;
      for (const r of rows) {
        const c = Number(r.credits) || 0;
        if (r.usage_month === month) {
          monthCredits += c;
          monthRequests += 1;
        }
        if (Date.parse(r.occurred_at) >= now - 30 * DAY) last30 += c;
        if (String(r.idempotency_key).startsWith(`${EXPERIMENT_KEY_PREFIX}:`)) experimentRecorded += c;
      }
      if (rows.length < PAGE) break;
    }
    const { data: b, error: be } = await db
      .from("provider_budgets")
      .select("limit_credits, hard_stop")
      .eq("provider", provider)
      .eq("month", month)
      .maybeSingle();
    if (be) throw new Error(`provider_budgets read failed for ${provider}`);
    providers.push({
      provider, month, monthCredits, monthRequests, last30DaysCredits: last30, experimentRecorded,
      budget: b ? { limitCredits: Number(b.limit_credits), hardStop: Boolean(b.hard_stop) } : null,
    });
  }
  return { checkedAt: new Date(now).toISOString(), providers };
}

/** Plain-text lines for `usage`: the account's allowance next to the server's view. */
export function formatUsage(
  soldgraph: { plan?: string | null; used?: number | null; limit?: number | null; remaining?: number | null; extra_requests?: number | null; window?: string | null } | null,
  server: ServerUsage | null,
  plannedRemaining: number | null,
): string[] {
  const out: string[] = [];
  if (soldgraph) {
    out.push(
      `Soldgraph account (rolling 30 days): plan ${soldgraph.plan ?? "?"}, used ${soldgraph.used ?? "?"} of ${soldgraph.limit ?? "?"}, remaining ${soldgraph.remaining ?? "?"}, extra (PAYG) ${soldgraph.extra_requests ?? 0}${soldgraph.window ? `, window ${soldgraph.window}` : ""}`,
    );
  }
  if (server) {
    for (const p of server.providers) {
      const lim = p.budget ? `${p.budget.limitCredits}${p.budget.hardStop ? " (hard stop)" : ""}` : "no row (server default)";
      out.push(
        `Server ledger ${p.provider} (${p.month}, calendar month): used ${p.monthCredits} credits in ${p.monthRequests} calls, budget ${lim}; last 30 days ${p.last30DaysCredits}; experiment spend recorded ${p.experimentRecorded}`,
      );
    }
    const v = server.providers.find(p => p.provider === "soldgraph");
    const avail = soldgraph ? Math.max(0, soldgraph.remaining ?? 0) + Math.max(0, soldgraph.extra_requests ?? 0) : null;
    if (v?.budget && avail !== null) {
      const serverHeadroom = Math.max(0, v.budget.limitCredits - v.monthCredits);
      const after = plannedRemaining === null ? avail : avail - plannedRemaining;
      out.push(
        `Effect: the server may still spend ${serverHeadroom} this month under its own budget; the account would have ${after} left after the experiment's worst case.` +
          (serverHeadroom > after ? " The server's budget would then exceed what the account has: record the spend (record-usage) or lower the budget row." : ""),
      );
    }
  }
  return out;
}

// ─── record-usage ────────────────────────────────────────────────────────────

export interface RecordRow {
  month: string;
  /** Experiment credits in that calendar month (ledger total, cumulative). */
  credits: number;
  attempts: number;
  lastAt: string;
  /** Idempotency key for this total: re-running the same snippet inserts nothing. */
  idempotencyKey: string;
}

/** One row per calendar month of the experiment's ledger (credits as spent: unconfirmed intents count 1). */
export function recordUsageRows(entries: readonly LedgerEntry[], keyPrefix: string = EXPERIMENT_KEY_PREFIX): RecordRow[] {
  const intents = new Map<string, LedgerIntent>();
  const credits = new Map<string, number>();
  for (const e of entries) {
    if (e.type === "intent" && !intents.has(e.idempotencyKey)) intents.set(e.idempotencyKey, e);
    if (e.type === "done") credits.set(e.idempotencyKey, e.credits);
  }
  const first = [...intents.keys()][0];
  if (!first) return [];
  const ledgerId = first.replace(/[^A-Za-z0-9-]/g, "").slice(0, 40);
  const byMonth = new Map<string, { credits: number; attempts: number; lastAt: string }>();
  for (const [k, i] of intents) {
    const m = i.at.slice(0, 7);
    const cur = byMonth.get(m) ?? { credits: 0, attempts: 0, lastAt: i.at };
    cur.credits += credits.get(k) ?? 1;
    cur.attempts += 1;
    if (i.at > cur.lastAt) cur.lastAt = i.at;
    byMonth.set(m, cur);
  }
  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([, v]) => v.credits > 0)
    .map(([month, v]) => ({ month, ...v, idempotencyKey: `${keyPrefix}:${ledgerId}:${month}:${v.credits}` }));
}

export const sqlText = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The project guard of the SQL snippets (house style), for a target. */
export function projectGuardSql(target: "production" | "staging"): string {
  const marker =
    target === "production"
      ? `  if exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'This is the staging project (it has the pinhunt-staging-marker bucket). Nothing was changed.';
  end if;`
      : `  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'This is not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;`;
  return `do $$
begin
${marker}
  if to_regprocedure('public.pinhunt_environment()') is null then
    raise exception 'Project marker pinhunt_environment() is missing (073_RUNBOOK.md). Nothing was changed.';
  end if;
  if (select public.pinhunt_environment()) is distinct from '${target}' then
    raise exception 'This project is not ${target} (pinhunt_environment()). Nothing was changed.';
  end if;
  if to_regclass('public.provider_usage') is null then
    raise exception 'Migration 049 is not applied (provider_usage missing). Nothing was changed.';
  end if;
end $$;`;
}

/** Per month: insert only the part of the ledger total not yet recorded under this ledger's key prefix. */
export function usageInsertsSql(rows: readonly RecordRow[], route: string): string {
  return rows.map(r => {
    const prefix = r.idempotencyKey.slice(0, r.idempotencyKey.lastIndexOf(":") + 1);
    return `-- ${r.month}: ${r.credits} credits over ${r.attempts} requests (ledger total; only the part not yet recorded is inserted)
insert into public.provider_usage (provider, route, idempotency_key, status, credits, usage_month, occurred_at, settled_at)
select 'soldgraph', ${sqlText(route)}, ${sqlText(r.idempotencyKey)}, 'complete', d.delta, ${sqlText(r.month)}, ${sqlText(r.lastAt)}::timestamptz, now()
from (
  select ${r.credits} - coalesce(sum(u.credits), 0)::integer as delta
  from public.provider_usage u
  where u.provider = 'soldgraph' and u.idempotency_key like ${sqlText(prefix + "%")}
) d
where d.delta > 0
on conflict (provider, idempotency_key) do nothing;`;
  }).join("\n\n");
}

/**
 * SQL for the Supabase editor: a project guard (house style, as in
 * supabase/verify/production-rollout) then, per month, one insert of the
 * credits not yet recorded for this ledger. Safe to re-run.
 */
export function recordUsageSql(rows: readonly RecordRow[], target: "production" | "staging", generatedAt: string): string {
  const marker =
    target === "production"
      ? `  if exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'This is the staging project (it has the pinhunt-staging-marker bucket). Nothing was changed.';
  end if;`
      : `  if not exists (select 1 from storage.buckets where id = 'pinhunt-staging-marker') then
    raise exception 'This is not the staging project (no pinhunt-staging-marker bucket). Nothing was changed.';
  end if;`;
  const inserts = rows.map(r => {
    const prefix = r.idempotencyKey.slice(0, r.idempotencyKey.lastIndexOf(":") + 1);
    return `-- ${r.month}: ${r.credits} credits over ${r.attempts} requests (ledger total; only the part not yet recorded is inserted)
insert into public.provider_usage (provider, route, idempotency_key, status, credits, usage_month, occurred_at, settled_at)
select 'soldgraph', ${sqlText(EXPERIMENT_ROUTE)}, ${sqlText(r.idempotencyKey)}, 'complete', d.delta, ${sqlText(r.month)}, ${sqlText(r.lastAt)}::timestamptz, now()
from (
  select ${r.credits} - coalesce(sum(u.credits), 0)::integer as delta
  from public.provider_usage u
  where u.provider = 'soldgraph' and u.idempotency_key like ${sqlText(prefix + "%")}
) d
where d.delta > 0
on conflict (provider, idempotency_key) do nothing;`;
  });
  const months = rows.map(r => sqlText(r.month)).join(", ");
  return `-- Valuation experiment (#1118): record its Soldgraph spend in the ${target.toUpperCase()} server ledger.
-- Generated ${generatedAt} by scripts/valuation-experiment/experiment.mjs record-usage.
-- Paste into the ${target.toUpperCase()} Supabase SQL editor. The guard stops on any other project.
-- Effect: provider 'soldgraph' (valuation) usage for the month(s) below goes up by the
-- experiment's credits, so the server's monthly budget (hard stop) matches what the
-- shared Soldgraph account has really spent. "Get a price" and the market refresh
-- then stop earlier this month. Safe to re-run: a total already recorded inserts nothing.
-- ROLLBACK: delete from public.provider_usage where provider = 'soldgraph' and route = ${sqlText(EXPERIMENT_ROUTE)};

begin;

do $$
begin
${marker}
  if to_regprocedure('public.pinhunt_environment()') is null then
    raise exception 'Project marker pinhunt_environment() is missing (073_RUNBOOK.md). Nothing was changed.';
  end if;
  if (select public.pinhunt_environment()) is distinct from '${target}' then
    raise exception 'This project is not ${target} (pinhunt_environment()). Nothing was changed.';
  end if;
  if to_regclass('public.provider_usage') is null then
    raise exception 'Migration 049 is not applied (provider_usage missing). Nothing was changed.';
  end if;
end $$;

${inserts.join("\n\n")}

commit;

-- Check (expect one line per month with the experiment's credits)
select usage_month, sum(credits) as experiment_credits, count(*) as rows
from public.provider_usage
where provider = 'soldgraph' and route = ${sqlText(EXPERIMENT_ROUTE)}${rows.length ? ` and usage_month in (${months})` : ""}
group by usage_month order by usage_month;
`;
}

/** Credits already recorded for a row's ledger and month (select only). */
export async function alreadyRecorded(db: SupabaseClient, row: RecordRow): Promise<number> {
  const prefix = row.idempotencyKey.slice(0, row.idempotencyKey.lastIndexOf(":") + 1);
  const { data, error } = await db
    .from("provider_usage")
    .select("credits")
    .eq("provider", "soldgraph")
    .like("idempotency_key", `${prefix}%`);
  if (error) throw new Error("provider_usage read failed");
  return ((data ?? []) as Array<{ credits: number }>).reduce((s, r) => s + (Number(r.credits) || 0), 0);
}

/**
 * The --write path: exactly one month, exactly one usage row (the part not yet
 * recorded), through the server's own UsageStore (record_provider_usage).
 * Returns the record written, or null when there is nothing to add.
 */
export async function writeRecordedUsage(store: UsageStore, rows: readonly RecordRow[], recorded: number): Promise<SoldgraphUsageRecord | null> {
  if (rows.length !== 1) throw new Error(`--write records one month only; the ledger spans ${rows.length}. Use the SQL instead.`);
  const r = rows[0];
  const delta = r.credits - recorded;
  if (delta <= 0) return null;
  const record: SoldgraphUsageRecord = {
    provider: "soldgraph", route: EXPERIMENT_ROUTE, requestId: null, idempotencyKey: r.idempotencyKey,
    status: "complete", credits: delta, occurredAt: r.lastAt,
  };
  await store.recordUsage(record);
  return record;
}
