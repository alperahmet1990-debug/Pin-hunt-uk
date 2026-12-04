// Daily mechanical PM work for the agent workflow (docs/agents/OPERATING-MODEL.md).
// Uses only GITHUB_TOKEN and the REST API, so it costs no Claude usage.
//
//  1. Groom: approved issues whose "Blocked by" issues are all closed get
//     `status:ready`; ready issues with an open blocker lose it.
//  2. Release stale claims: `status:claimed` for STALE_CLAIM_HOURS (2) h+ with
//     no open PR.
//  3. Flag in-review issues whose PR closed without merging, and clear
//     status:* labels from issues closed in the last 7 days.
//  4. Flag claude/* PRs with merge conflicts (once per head commit).
//  5. Rewrite the body of the open issue labelled `status-report`. If no such
//     issue exists, the report goes to the job summary only; this script never
//     creates issues.
//  0. Gate-label backstop: if `approved`, `l3-go`, `human-approved-config` or `merge-approved` was
//     last added by an app or bot (agents act through the "claude" GitHub app),
//     remove it, comment, and flag the item status:needs-human. Runs on every
//     `issues`/`pull_request` labeled event as well as daily.
//  0b. Approve with one label: when the repository owner adds `approved` to an
//     `agent-proposed` issue (not via an app or bot), apply the allowed labels from the body's
//     `**Suggested labels:**` line, before the queue is ranked in the same run
//     (labels added with GITHUB_TOKEN don't trigger another run).
//  0c. Approval sweep: on every run, also apply them to any approved
//     agent-proposed issue still missing a priority, size, autonomy or agent
//     label whose latest `approved` came from the owner. Back-to-back
//     approvals cancel pending runs (the workflow keeps one pending run per
//     concurrency group), and step 0b only sees its own event (#783).

import { appendFileSync, readFileSync } from 'node:fs';
import {
  REPO, addLabels, ciSummary, comment, gh, ghAll, issueRefs, labelNames, removeLabel,
} from './lib.mjs';
import { duplicateClaims, rankQueue, readyPlan } from './queue.mjs';

const DRY_RUN = process.env.DRY_RUN === '1';
const now = Date.now();
const HOUR = 3_600_000;
const STATE_LABELS = ['status:ready', 'status:claimed', 'status:in-review', 'status:blocked', 'status:needs-human', 'status:needs-decision'];

const GATE_LABELS = ['approved', 'l3-go', 'human-approved-config', 'merge-approved'];
// Dev runs take ~5–15 min; with an hourly schedule a claim older than this is dead.
const STALE_CLAIM_HOURS = Number(process.env.STALE_CLAIM_HOURS ?? 2);
const log = msg => console.log(DRY_RUN ? `[dry-run] ${msg}` : msg);
const act = async (msg, fn) => { log(msg); if (!DRY_RUN) await fn(); };

function linkedIssueNumbers(pr) {
  const refs = String(pr.body ?? '').match(/\b(?:closes|fixes|resolves)\s+#\d+/gi) ?? [];
  return issueRefs(refs.join(' '));
}

/** Labels on `item` that were last added by an app or bot. Exported for tests. */
export function illegitimateGates(events, labels) {
  const out = [];
  for (const gate of GATE_LABELS.filter(g => labels.includes(g))) {
    const last = events.filter(e => e.event === 'labeled' && e.label?.name === gate).at(-1);
    if (last && (last.performed_via_github_app || last.actor?.type === 'Bot')) {
      out.push({ gate, via: last.performed_via_github_app?.slug ?? last.actor?.login });
    }
  }
  return out;
}

// Labels Agent ops may copy from a "Suggested labels" line. Never gate, hold,
// status:*, qa:* or security:* labels.
const SUGGESTIBLE = /^(P[0-3]|size:[SML]|autonomy:L[123]|agent:(ui|backend)|area:[a-z0-9-]+|human-only|interactive|documentation|needs-device-check)$/;
// One label per group; a label the maintainer already set wins.
const LABEL_GROUPS = [/^P[0-3]$/, /^size:/, /^autonomy:/, /^agent:/];

/** Suggested labels to add to an issue. Pure; exported for tests. */
export function suggestedLabels(body, current, existing) {
  const line = String(body ?? '').split('\n').find(l => l.includes('**Suggested labels:**'));
  if (!line) return [];
  const wanted = [...line.matchAll(/`([^`]+)`/g)].map(m => m[1].trim());
  return [...new Set(wanted)].filter(l =>
    SUGGESTIBLE.test(l) && existing.has(l) && !current.includes(l) &&
    !LABEL_GROUPS.some(g => g.test(l) && current.some(c => g.test(c))));
}

/**
 * True when an issues event is the repository owner adding `approved` themselves
 * to an agent-proposed issue. `labels` are the issue's current labels. Exported for tests.
 */
export function isOwnerApproval(event, gateAlerts = [], labels = []) {
  return event.action === 'labeled' && event.label?.name === 'approved' &&
    labels.includes('agent-proposed') &&
    Boolean(event.issue) && !event.issue.pull_request &&
    event.sender?.type === 'User' && event.sender.login === event.repository?.owner?.login &&
    !gateAlerts.some(a => a.gate === 'approved');
}

/**
 * Open approved agent-proposed issues still missing a label from a group
 * (priority, size, autonomy, agent) that their "Suggested labels" line would
 * add. Pure; exported for tests. With `existing` (the repo's label names), an
 * issue is kept only when it would actually gain a label, so a second run
 * after the labels are applied selects nothing (idempotent).
 */
export function sweepCandidates(issues, existing = null) {
  return issues.filter(issue => {
    if (issue.pull_request || (issue.state && issue.state !== 'open')) return false;
    const labels = labelNames(issue);
    if (!labels.includes('approved') || !labels.includes('agent-proposed')) return false;
    if (!String(issue.body ?? '').includes('**Suggested labels:**')) return false;
    if (LABEL_GROUPS.every(g => labels.some(l => g.test(l)))) return false;
    if (!existing) return true;
    return suggestedLabels(issue.body, labels, existing).length > 0;
  });
}

/**
 * True when the latest `labeled approved` event was the repository owner, as a
 * person, not via an app (the same rule as illegitimateGates / isOwnerApproval).
 * Pure; exported for tests.
 */
export function latestApprovalByOwner(events, owner) {
  const last = events.filter(e => e.event === 'labeled' && e.label?.name === 'approved').at(-1);
  return Boolean(last) && !last.performed_via_github_app &&
    last.actor?.type === 'User' && last.actor.login === owner;
}

/** Applies the suggested labels to `issue`; returns the labels added (also in a dry run). */
async function applySuggestedLabels(issue, existing = null) {
  existing ??= new Set((await ghAll(`/repos/${REPO}/labels`)).map(l => l.name));
  const add = suggestedLabels(issue.body, labelNames(issue), existing);
  if (!add.length) { log(`#${issue.number}: no suggested labels to apply`); return []; }
  await act(`#${issue.number}: approved → applying suggested labels ${add.join(', ')}`, async () => {
    await addLabels(issue.number, add);
    await comment(issue.number, `Applied suggested labels: ${add.join(', ')}. Change any of them to override.`);
  });
  return add;
}

/**
 * Step 0c. Sweeps approved agent-proposed issues whose suggested labels were
 * never applied, and merges the added labels into the in-memory issues so the
 * queue ranks them in this run. Returns the numbers swept.
 */
async function sweepApprovals(issueLists) {
  const owner = REPO.split('/')[0];
  const existing = new Set((await ghAll(`/repos/${REPO}/labels`)).map(l => l.name));
  const swept = [];
  for (const candidate of sweepCandidates(issueLists[0], existing)) {
    const events = await ghAll(`/repos/${REPO}/issues/${candidate.number}/events`);
    if (!latestApprovalByOwner(events, owner)) {
      log(`#${candidate.number}: approved, but not last added by the owner → not swept`);
      continue;
    }
    // Re-fetch: labels the maintainer set in the meantime win.
    const fresh = await gh(`/repos/${REPO}/issues/${candidate.number}`);
    const added = await applySuggestedLabels(fresh, existing);
    if (!added.length) continue;
    swept.push(candidate.number);
    mergeAddedLabels(issueLists, candidate.number, added);
  }
  return swept;
}

/** Adds `added` to issue `number` in every list (in place, no duplicates), so the queue sees them. Exported for tests. */
export function mergeAddedLabels(issueLists, number, added) {
  for (const list of issueLists) {
    for (const issue of list.filter(i => i.number === number)) {
      const have = new Set(labelNames(issue));
      issue.labels = [...(issue.labels ?? []), ...added.filter(l => !have.has(l)).map(name => ({ name }))];
    }
  }
}

async function auditGates(item) {
  const labels = labelNames(item);
  if (!labels.some(l => GATE_LABELS.includes(l))) return [];
  const events = await ghAll(`/repos/${REPO}/issues/${item.number}/events`);
  const bad = illegitimateGates(events, labels);
  for (const { gate, via } of bad) {
    await act(`#${item.number}: ${gate} was added via ${via} → removing`, async () => {
      await removeLabel(item.number, gate);
      await addLabels(item.number, ['status:needs-human']);
      await comment(item.number, `⚠️ Removed \`${gate}\`: it was added via **${via}**, not by the maintainer. Only a human may add gate labels (docs/agents/OPERATING-MODEL.md §2). Re-add it yourself if it is intended.`);
    });
  }
  return bad.map(b => ({ number: item.number, title: item.title, ...b }));
}

async function main() {
  // Event-driven runs: audit gate labels on the item, then (for issue events)
  // recalculate the whole queue, since approvals, holds, claims, merges and
  // closures can all change which issue is next.
  if (process.env.GITHUB_EVENT_NAME === 'issues' || process.env.GITHUB_EVENT_NAME === 'pull_request') {
    const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const item = event.issue ?? event.pull_request;
    if (GATE_LABELS.includes(event.label?.name)) {
      const fresh = await gh(`/repos/${REPO}/issues/${item.number}`);
      const alerts = await auditGates(fresh);
      log(alerts.length ? `Gate alerts: ${JSON.stringify(alerts)}` : `#${item.number}: ${event.label.name} added by a human, OK`);
      if (process.env.GITHUB_EVENT_NAME === 'issues' && isOwnerApproval(event, alerts, labelNames(fresh))) await applySuggestedLabels(fresh);
    }
    if (process.env.GITHUB_EVENT_NAME !== 'issues') return;
  }

  if (process.env.QUEUE_ONLY === '1') {
    const [all, prs] = await Promise.all([ghAll(`/repos/${REPO}/issues?state=all`), ghAll(`/repos/${REPO}/pulls?state=open`)]);
    const { ranked, excluded } = rankQueue(all, prs);
    console.log(formatQueue(ranked, excluded));
    return;
  }

  const [allIssues, openIssuesAndPrs, closedRecent, openPrs] = await Promise.all([
    ghAll(`/repos/${REPO}/issues?state=all`),
    ghAll(`/repos/${REPO}/issues?state=open`),
    ghAll(`/repos/${REPO}/issues?state=closed&since=${new Date(now - 7 * 24 * HOUR).toISOString()}`),
    ghAll(`/repos/${REPO}/pulls?state=open`),
  ]);
  const openIssues = openIssuesAndPrs.filter(i => !i.pull_request);
  const agentPrs = openPrs.filter(p => p.head.ref.startsWith('claude/'));
  const prsByIssue = new Map();
  for (const pr of openPrs) for (const n of linkedIssueNumbers(pr)) prsByIssue.set(n, pr);

  const gateAlerts = [];
  for (const item of openIssuesAndPrs) gateAlerts.push(...await auditGates(item));

  // 0c. Approvals whose suggested labels were lost (e.g. a cancelled run), before ranking.
  const swept = await sweepApprovals([openIssuesAndPrs, allIssues, openIssues]);
  if (swept.length) log(`Approval sweep: applied suggested labels to ${swept.map(n => `#${n}`).join(', ')}`);

  let paused = false;
  try { await gh(`/repos/${REPO}/contents/.agents/PAUSE`); paused = true; } catch { /* not paused */ }

  // 1. Queue: rank eligible issues; only the top one is status:ready.
  const { ranked, excluded } = rankQueue(allIssues, openPrs);
  const plan = readyPlan(ranked, openIssues);
  for (const n of plan.remove) {
    const why = excluded.find(e => e.number === n)?.reason ?? 'not the top-ranked issue';
    await act(`#${n}: remove status:ready (${why})`, () => removeLabel(n, 'status:ready'));
  }
  for (const n of plan.add) {
    const r = ranked[0];
    await act(`#${n}: next in queue → status:ready (P${r.effectivePriority} effective, ${r.downstream} downstream, phase ${r.phase})`,
      () => addLabels(n, ['status:ready']));
  }

  // 1b. Duplicate claims must never happen; flag them for a human.
  const claimed = openIssues.filter(i => labelNames(i).includes('status:claimed'));
  if (claimed.length) {
    const commentsByIssue = new Map();
    for (const i of claimed) commentsByIssue.set(i.number, await ghAll(`/repos/${REPO}/issues/${i.number}/comments`));
    for (const p of duplicateClaims(claimed, commentsByIssue, now)) {
      const marker = `<!-- agent-ops:duplicate-claim:${p.reason} -->`;
      if ((commentsByIssue.get(p.number) ?? []).some(c => c.body.includes(marker))) continue;
      await act(`#${p.number}: duplicate claim (${p.reason}) → status:needs-human`, async () => {
        await addLabels(p.number, ['status:needs-human']);
        await comment(p.number, `${marker}\n⚠️ Duplicate agent claim detected (${p.reason}). Agents stop here; a human should decide which run keeps the issue.`);
      });
    }
  }

  // 2. Stale claims, 3. orphaned in-review issues
  for (const issue of openIssues) {
    const labels = labelNames(issue);
    if (labels.includes('status:claimed') && !prsByIssue.has(issue.number)) {
      const comments = await ghAll(`/repos/${REPO}/issues/${issue.number}/comments`);
      const lastClaim = comments.filter(c => c.body.startsWith('agent-claim')).at(-1);
      const claimedAt = lastClaim ? Date.parse(lastClaim.created_at) : Date.parse(issue.updated_at);
      if (now - claimedAt > STALE_CLAIM_HOURS * HOUR) {
        await act(`#${issue.number}: stale claim → status:ready`, async () => {
          await removeLabel(issue.number, 'status:claimed');
          await addLabels(issue.number, ['status:ready']);
          await comment(issue.number, `agent-release (stale: claimed over ${STALE_CLAIM_HOURS} h ago with no open PR)`);
        });
      }
    }
    if (labels.includes('status:in-review') && !prsByIssue.has(issue.number)) {
      await act(`#${issue.number}: in review but no open PR → status:needs-human`, async () => {
        await removeLabel(issue.number, 'status:in-review');
        await addLabels(issue.number, ['status:needs-human']);
        await comment(issue.number, 'The linked PR was closed without merging. Needs a human decision: re-queue (`status:ready`) or close.');
      });
    }
  }

  // 3b. Closed issues keep no workflow state.
  for (const issue of closedRecent.filter(i => !i.pull_request)) {
    for (const label of labelNames(issue).filter(l => STATE_LABELS.includes(l))) {
      await act(`#${issue.number} (closed): remove ${label}`, () => removeLabel(issue.number, label));
    }
  }

  // 4. Merge conflicts on agent PRs, and CI state for the report
  const prDetails = [];
  for (const pr of openPrs) {
    const full = await gh(`/repos/${REPO}/pulls/${pr.number}`);
    const runs = await gh(`/repos/${REPO}/commits/${pr.head.sha}/check-runs?per_page=100`);
    prDetails.push({ pr: full, ...ciSummary(runs.check_runs) });
    if (pr.head.ref.startsWith('claude/') && full.mergeable_state === 'dirty') {
      const marker = `<!-- agent-ops:conflict:${pr.head.sha} -->`;
      const comments = await ghAll(`/repos/${REPO}/issues/${pr.number}/comments`);
      if (!comments.some(c => c.body.includes(marker))) {
        await act(`PR #${pr.number}: merge conflict → comment`,
          () => comment(pr.number, `${marker}\nThis PR conflicts with \`main\`. Rebase it (ask the session, or turn on Auto-fix and request a rebase) before review.`));
      }
    }
  }

  // 5. Report
  const readiness = {};
  for (const p of ['P0', 'P1']) {
    const all = (await ghAll(`/repos/${REPO}/issues?state=all&labels=${p}`)).filter(i => !i.pull_request);
    readiness[p] = { closed: all.filter(i => i.state === 'closed').length, total: all.length };
  }
  const report = buildReport({ openIssues, closedRecent, prDetails, agentPrs, paused, readiness, gateAlerts, ranked });
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
  const target = openIssues.find(i => labelNames(i).includes('status-report'));
  if (target) {
    await act(`Updating status report #${target.number}`,
      () => gh(`/repos/${REPO}/issues/${target.number}`, { method: 'PATCH', body: { body: report } }));
  } else {
    log('No open issue labelled status-report; report written to the job summary only.');
  }
}

export function formatQueue(ranked, excluded = []) {
  const rows = ranked.map((r, i) => `${i + 1}. #${r.number} ${r.title} — effective P${r.effectivePriority}` +
    `${r.raisedBy.length ? ` (own P${r.ownPriority}, raised by #${r.raisedBy.join(', #')})` : ''}, ${r.downstream} downstream, phase ${r.phase === 99 ? '—' : r.phase}`);
  const approvedOut = excluded.filter(e => e.reason !== 'not approved' && e.reason !== 'closed' && e.reason !== 'pull request');
  return [
    rows.length ? rows.join('\n') : '_No eligible issues_',
    approvedOut.length ? `\nApproved but not eligible: ${approvedOut.map(e => `#${e.number} (${e.reason})`).join(', ')}` : '',
  ].join('\n');
}

// Report-only: show review labels with the reviewer's team name (OPERATING-MODEL §1).
function teamVerdicts(verdicts) {
  return verdicts
    .replace(/\bqa:(\S+)/g, '🔍 Roz qa:$1')
    .replace(/\bsecurity:required\b/g, '🛡️ Baymax review required')
    .replace(/\bsecurity:(pass|changes)\b/g, '🛡️ Baymax security:$1');
}

function buildReport({ openIssues, closedRecent, prDetails, agentPrs, paused, readiness, gateAlerts = [], ranked = [] }) {
  const has = (i, l) => labelNames(i).includes(l);
  const line = i => `- #${i.number} ${i.title}`;
  const list = (items, empty = '_None_') => (items.length ? items.join('\n') : empty);
  const closedIssues = closedRecent.filter(i => !i.pull_request && i.state_reason !== 'not_planned');
  const last24 = closedIssues.filter(i => now - Date.parse(i.closed_at) < 24 * HOUR);

  const pct = ({ closed, total }) => (total ? Math.round((closed / total) * 100) : 0);
  const { P0: p0, P1: p1 } = readiness;
  // P0 weighted 3, P1 weighted 1.
  const weighted = p0.total + p1.total
    ? Math.round(((3 * p0.closed + p1.closed) / (3 * p0.total + p1.total)) * 100)
    : 0;

  const awaiting = prDetails.filter(d => !d.pr.draft).map(({ pr, failed, pending, none }) => {
    const verdicts = labelNames(pr).filter(l => /^(qa|security):/.test(l)).join(' ') || 'not reviewed';
    const ci = none ? 'no CI runs' : failed.length ? `CI failed (${failed.join(', ')})` : pending ? 'CI running' : 'CI green';
    const age = Math.floor((now - Date.parse(pr.created_at)) / (24 * HOUR));
    return `- #${pr.number} ${pr.title} · ${ci} · ${teamVerdicts(verdicts)} · ${age}d old`;
  });
  const drafts = prDetails.filter(d => d.pr.draft).map(({ pr }) => `- #${pr.number} ${pr.title} (draft)`);
  const failedCi = prDetails.filter(d => d.failed.length).map(({ pr, failed }) => `- #${pr.number}: ${failed.join(', ')}`);

  return [
    '<!-- Maintained by .github/workflows/agent-ops.yml. Manual edits are overwritten daily. -->',
    `# 📊 Development status`,
    `_Updated ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC_${paused ? ' · **Agents paused** (`.agents/PAUSE`)' : ''}`,
    '',
    ...(gateAlerts.length ? ['## ⚠️ Gate label alerts', ...gateAlerts.map(a => `- #${a.number} ${a.title}: \`${a.gate}\` added via ${a.via}; removed`), ''] : []),
    '## Launch readiness',
    `- **${weighted}%** weighted (P0 ×3, P1 ×1)`,
    `- P0 closed: **${p0.closed}/${p0.total}** (${pct(p0)}%) · P1 closed: **${p1.closed}/${p1.total}** (${pct(p1)}%)`,
    `- Agent PRs open: ${agentPrs.length} / 2 (WIP limit)`,
    `- Critical path: see the "Critical path" view in the project board`,
    '',
    '## Completed (last 24 h)',
    list(last24.map(line)),
    '',
    `<details><summary>Completed in the last 7 days (${closedIssues.length})</summary>\n\n${list(closedIssues.map(line))}\n</details>`,
    '',
    '## In progress',
    list(openIssues.filter(i => has(i, 'status:claimed')).map(i => `${line(i)}${has(i, 'agent:ui') ? ' · 👓 Edna Mode' : has(i, 'agent:backend') ? ' · 🛠️ Fix-It Felix' : ''}`)),
    '',
    '## Pull requests awaiting review (🔍 Roz · 🛡️ Baymax)',
    list(awaiting),
    drafts.length ? `\n**Drafts (L3 or failed runs):**\n${drafts.join('\n')}` : '',
    '',
    '## Failed checks',
    list(failedCi),
    '',
    '## Blocked',
    list(openIssues.filter(i => has(i, 'status:blocked')).map(line)),
    '',
    '## Needs you',
    list([
      ...openIssues.filter(i => has(i, 'status:needs-human')).map(i => `${line(i)} (needs human)`),
      ...openIssues.filter(i => has(i, 'status:needs-decision')).map(i => `${line(i)} (needs decision)`),
      ...openIssues.filter(i => has(i, 'human-only') && (has(i, 'P0') || has(i, 'P1'))).map(i => `${line(i)} (human-only)`),
    ]),
    '',
    '## Agent queue (🧞 Genie, calculated by Agent ops)',
    ranked.length ? ranked.slice(0, 5).map((r, i) => `${i + 1}. #${r.number} ${r.title}${i === 0 ? ' ← **status:ready**' : ''}`).join('\n') : '_No eligible issues_',
    '',
  ].join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(err => { console.error(err); process.exit(1); });
}
