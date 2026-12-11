/**
 * Budget reconciliation, PREPARE ONLY (`budget-proposal`). Writes one SQL
 * file for the maintainer; nothing here touches a database.
 *
 * Three sections, each its own transaction behind the same project guard,
 * each safe to re-run on its own:
 *   (a) the #1131 sold experiment's credits → provider_usage (route
 *       experiment/valuation-1118), only the part not yet recorded;
 *   (b) this active experiment's credits → provider_usage (route
 *       experiment/sg-active), same rule;
 *   (c) a PROPOSED provider_budgets limit for 'soldgraph' per month
 *       (default 2026-12 and 2027-01). Default "allowance-aligned": the
 *       month's recorded use at the time the SQL runs + the Soldgraph
 *       requests left in the usage snapshot. The proposed numbers sit in one
 *       VALUES list at the top of the section, to be edited before running.
 *       Upsert on (provider, month): re-running sets the same value.
 * Section (c) is a proposal: the maintainer decides; nothing is applied here.
 */
import type { UsageSnapshot } from "./core";
import { availableRequests } from "./core";
import { EXPERIMENT_ROUTE, projectGuardSql, sqlText, usageInsertsSql, type RecordRow } from "./server-usage";

export const ACTIVE_EXPERIMENT_ROUTE = "experiment/sg-active";
export const ACTIVE_EXPERIMENT_KEY_PREFIX = "valx-sg-active";
export const DEFAULT_PROPOSAL_MONTHS = ["2026-12", "2027-01"] as const;

export interface BudgetProposalInput {
  target: "production" | "staging";
  generatedAt: string;
  /** (a) #1131's ledger rows (recordUsageRows); empty = section says so. */
  soldExperiment: readonly RecordRow[];
  /** (b) this experiment's ledger rows (recordUsageRows with ACTIVE_EXPERIMENT_KEY_PREFIX). */
  activeExperiment: readonly RecordRow[];
  /** The latest usage.json (Soldgraph /usage); its requests left feed (c). */
  usage: UsageSnapshot | null;
  /** Credits the known ledgers spent after usage.checkedAt (taken off the snapshot's requests left). */
  spentSinceSnapshot?: number;
  months?: readonly string[];
}

/** Credits a ledger spent after `since` (ISO): done credits, or 1 for an intent with no done entry. */
export function creditsSince(entries: ReadonlyArray<{ type: string; at: string; idempotencyKey: string; credits?: number }>, since: string): number {
  const t = Date.parse(since);
  const intents = new Map<string, string>();
  const done = new Map<string, number>();
  for (const e of entries) {
    if (e.type === "intent" && !intents.has(e.idempotencyKey)) intents.set(e.idempotencyKey, e.at);
    if (e.type === "done" && typeof e.credits === "number") done.set(e.idempotencyKey, e.credits);
  }
  let n = 0;
  for (const [k, at] of intents) if (!(Date.parse(at) <= t)) n += done.get(k) ?? 1;
  return n;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function usageSection(title: string, rows: readonly RecordRow[], route: string, target: "production" | "staging"): string {
  if (!rows.length) return `-- ${title}\n-- Nothing to record: the ledger has no spent credits.\n`;
  const total = rows.reduce((n, r) => n + r.credits, 0);
  return `-- ${title}
-- ${total} credits in all; route ${route}. Safe to re-run: a total already recorded inserts nothing.
-- ROLLBACK: delete from public.provider_usage where provider = 'soldgraph' and route = ${sqlText(route)};
begin;

${projectGuardSql(target)}

${usageInsertsSql(rows, route)}

commit;

select usage_month, sum(credits) as credits, count(*) as rows
from public.provider_usage where provider = 'soldgraph' and route = ${sqlText(route)}
group by usage_month order by usage_month;
`;
}

export function budgetProposalSql(input: BudgetProposalInput): string {
  const months = [...(input.months ?? DEFAULT_PROPOSAL_MONTHS)];
  for (const m of months) if (!MONTH_RE.test(m)) throw new Error(`bad month: ${m}`);
  const avail = availableRequests(input.usage);
  if (avail === null) throw new Error("usage.json doesn't show the requests left: run `usage` first");
  const since = Math.max(0, input.spentSinceSnapshot ?? 0);
  const left = Math.max(0, avail - since);
  const checkedAt = input.usage?.checkedAt ?? "unknown";
  const values = months.map(m => `    (${sqlText(m)}, ${left})`).join(",\n");
  const sectionC = `-- (c) PROPOSED provider_budgets for 'soldgraph' — REVIEW BEFORE RUNNING. Not applied by anyone yet.
-- Allowance-aligned: limit = credits recorded for the month when this runs (after (a) and (b))
-- + requests left on the Soldgraph account: ${left} = ${avail} in usage.json (checked ${checkedAt}: plan remaining
-- + extra requests) − ${since} spent by the experiment ledgers since then. Other spend since the snapshot
-- (the live server) is NOT known here: run \`usage\` again first. Edit the VALUES list to choose another limit.
-- Upsert on (provider, month); re-running sets the same value while no new credits are recorded.
-- 'soldgraph_seller_images' shares the account and keeps its own budget row (not changed here).
-- ROLLBACK: put back the previous limit_credits (the check query below shows it before you run).
--   Before running, note: select month, limit_credits, hard_stop from public.provider_budgets where provider = 'soldgraph';
begin;

${projectGuardSql(input.target)}

insert into public.provider_budgets (provider, month, limit_credits, hard_stop, updated_at)
select 'soldgraph', p.month, (coalesce(u.used, 0) + p.requests_left)::integer, true, now()
from (values
${values}
) as p(month, requests_left)
left join lateral (
  select sum(credits)::integer as used
  from public.provider_usage
  where provider = 'soldgraph' and usage_month = p.month  -- as get_provider_month_usage() counts
) u on true
on conflict (provider, month) do update
  set limit_credits = excluded.limit_credits, hard_stop = excluded.hard_stop, updated_at = now();

commit;

select month, limit_credits, hard_stop, updated_at from public.provider_budgets
where provider = 'soldgraph' and month in (${months.map(sqlText).join(", ")}) order by month;
`;
  return `-- Soldgraph budget reconciliation — PREPARED, NOT APPLIED.
-- Generated ${input.generatedAt} by scripts/valuation-experiment/experiment.mjs budget-proposal.
-- Target: ${input.target.toUpperCase()} Supabase SQL editor. Every section's guard stops on any other project.
-- Run the sections one at a time, in order; each is its own transaction and safe to re-run.

${usageSection("(a) #1131 valuation experiment (sold): record its spend", input.soldExperiment, EXPERIMENT_ROUTE, input.target)}
${usageSection("(b) active-listing experiment (Soldgraph): record its spend", input.activeExperiment, ACTIVE_EXPERIMENT_ROUTE, input.target)}
${sectionC}`;
}
