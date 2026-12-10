import assert from 'node:assert/strict';
import test from 'node:test';
import { ciSummary, formSection, globToRegExp, issueRefs, loadAgentPaths } from './lib.mjs';
import { templateProblems } from './agent-pr-checks.mjs';
import { readFileSync } from 'node:fs';

test('globs match the agent path config', () => {
  const { sensitive, protected: prot } = loadAgentPaths();
  const isSensitive = f => sensitive.some(re => re.test(f));
  const isProtected = f => prot.some(re => re.test(f));
  assert.ok(isSensitive('supabase/migrations/060_x.sql'));
  assert.ok(isSensitive('artifacts/pinhunt/package.json'));
  assert.ok(isSensitive('package.json'));
  assert.ok(isSensitive('lib/pin-repository/src/supabase-user-repository.ts'));
  assert.ok(!isSensitive('artifacts/pinhunt/app/(tabs)/collection.tsx'));
  assert.ok(isProtected('.github/workflows/ci.yml'));
  assert.ok(isProtected('artifacts/api-server/.replit-artifact/artifact.toml'));
  assert.ok(isProtected('CLAUDE.md'));
  assert.ok(!isProtected('docs/agents/OPERATING-MODEL.md'));
  assert.ok(globToRegExp('a/*/c').test('a/b/c'));
  assert.ok(!globToRegExp('a/*/c').test('a/b/x/c'));
});

test('issue-form sections and references', () => {
  const body = '### Touches\n\ncollection.tsx\n\n### Blocked by\n\n#12, #15\n\n### Human steps\n\n_No response_';
  assert.deepEqual(issueRefs(formSection(body, 'Blocked by')), [12, 15]);
  assert.equal(formSection(body, 'Human steps'), '');
  assert.equal(formSection(body, 'Missing'), '');
});

test('the untouched PR template fails, a filled one passes', () => {
  const template = readFileSync('.github/pull_request_template.md', 'utf8');
  const problems = templateProblems(template);
  assert.ok(problems.some(p => p.includes('Closes')));
  assert.ok(problems.some(p => p.includes('Summary of changes')));

  const filled = template
    .replace('Closes #', 'Closes #42')
    .replace('## Summary of changes\n', '## Summary of changes\nHid the Share button.\n')
    .replace('- [ ]\n', '- [x] Share hidden (SetProgressBar.test.tsx)\n')
    .replace('## Tests\n', '## Tests\njest 7/7\n')
    .replace('## Regression checks\n', '## Regression checks\ntypecheck ok\n')
    .replace('## Screenshots\n', '## Screenshots\nN/A\n')
    .replace('## Limitations\n', '## Limitations\nNone\n')
    .replace('## Risk and rollback\n', '## Risk and rollback\nLow: revert PR\n')
    .replace('## Human steps required\n', '## Human steps required\nNone\n');
  assert.deepEqual(templateProblems(filled), []);
});

test('gate labels added via an app or bot are flagged; human additions are not', async () => {
  const { illegitimateGates } = await import('./agent-ops.mjs');
  const human = { event: 'labeled', label: { name: 'approved' }, actor: { login: 'maintainer', type: 'User' }, performed_via_github_app: null };
  const viaClaude = { event: 'labeled', label: { name: 'approved' }, actor: { login: 'maintainer', type: 'User' }, performed_via_github_app: { slug: 'claude' } };
  const bot = { event: 'labeled', label: { name: 'l3-go' }, actor: { login: 'github-actions[bot]', type: 'Bot' } };
  assert.deepEqual(illegitimateGates([human], ['approved']), []);
  assert.deepEqual(illegitimateGates([viaClaude], ['approved']), [{ gate: 'approved', via: 'claude' }]);
  assert.deepEqual(illegitimateGates([viaClaude, human], ['approved']), [], 'a later human re-add wins');
  assert.deepEqual(illegitimateGates([bot], ['l3-go']), [{ gate: 'l3-go', via: 'github-actions[bot]' }]);
  assert.deepEqual(illegitimateGates([viaClaude], ['P1']), [], 'only labels still present');
});

test('screenshot publish keys', async () => {
  const { publishKey } = await import('../../artifacts/pinhunt/scripts/screenshots.mjs');
  assert.equal(publishKey('93'), 'pr-93');
  assert.equal(publishKey('issue-27'), 'issue-27');
  assert.equal(publishKey('PR-5'), 'pr-5');
  assert.throws(() => publishKey('../main'));
  assert.throws(() => publishKey('issue-'));
});

test('Kanban column follows labels, never the other way round', async () => {
  const { columnFor, COLUMNS } = await import('./project-sync.mjs');
  assert.deepEqual(COLUMNS, ['Backlog', 'Approved', 'In Progress', 'Testing', 'Awaiting Review', 'Done']);
  const col = (labels, extra = {}) => columnFor({ state: 'open', labels, ...extra });
  assert.equal(col(['P1', 'agent:ui']), 'Backlog');
  assert.equal(col(['P1', 'status:ready']), 'Backlog', 'status:ready without approved is still backlog');
  assert.equal(col(['P1', 'approved']), 'Approved');
  assert.equal(col(['approved', 'status:ready']), 'Approved');
  assert.equal(col(['approved', 'status:claimed']), 'In Progress');
  assert.equal(col(['approved', 'status:in-review']), 'Testing');
  assert.equal(col(['approved', 'status:in-review'], { prLabels: ['qa:pass'] }), 'Awaiting Review');
  assert.equal(col(['approved', 'status:in-review'], { prLabels: ['security:changes'] }), 'Awaiting Review');
  assert.equal(col(['approved', 'status:needs-decision']), 'Awaiting Review');
  assert.equal(col(['approved', 'status:blocked']), 'Awaiting Review');
  assert.equal(col(['status:needs-human']), 'Awaiting Review');
  assert.equal(columnFor({ state: 'closed', labels: ['approved'] }), 'Done');
  assert.equal(columnFor({ state: 'CLOSED', labels: [] }), 'Done');
});

test('CI summary counts only the latest run of each check', () => {
  const run = (id, name, conclusion, status = 'completed') => ({ id, name, status, conclusion });
  // #168: cancelled runs superseded by successful reruns of the same check.
  assert.deepEqual(ciSummary([
    run(1, 'sync', 'cancelled'), run(2, 'Agent rules', 'cancelled'), run(3, 'Typecheck and tests', 'success'),
    run(4, 'Agent rules', 'success'), run(5, 'sync', 'success'), run(6, 'ops', 'skipped'),
  ]), { failed: [], pending: false, none: false });
  // A real failure on the latest run is still reported, and a rerun in progress is pending.
  assert.deepEqual(ciSummary([run(1, 'sync', 'success'), run(2, 'sync', 'failure'), run(3, 'Agent rules', null, 'in_progress')]),
    { failed: ['sync'], pending: true, none: false });
  // A check whose only run was cancelled still counts as failed.
  assert.deepEqual(ciSummary([run(1, 'CI', 'cancelled')]).failed, ['CI']);
  assert.deepEqual(ciSummary([]), { failed: [], pending: false, none: true });
});

test('project sync GraphQL retries HTML error pages and 5xx, then fails clearly', async () => {
  process.env.GITHUB_REPOSITORY ??= 'o/r';
  const { graphql } = await import('./project-sync.mjs');
  const reply = (status, body, type) => ({ ok: status < 400, status, headers: { get: () => type }, text: async () => body, json: async () => JSON.parse(body) });
  const html = () => reply(200, '<!DOCTYPE html><html>Unicorn</html>', 'text/html');
  const replies = [html(), reply(502, 'Bad gateway', 'text/plain'), reply(200, '{"data":{"ok":1}}', 'application/json')];
  const fetchImpl = async () => replies.shift();
  assert.deepEqual(await graphql('q', {}, { fetchImpl, delayMs: 0 }), { ok: 1 });
  await assert.rejects(graphql('q', {}, { fetchImpl: async () => html(), delayMs: 0, attempts: 2 }), /GraphQL → 200 <!DOCTYPE/);
  await assert.rejects(graphql('q', {}, { fetchImpl: async () => reply(401, 'Bad credentials', 'application/json'), delayMs: 0 }), /GraphQL → 401/);
});

test('approve with one label: suggested labels are applied from the allow-list only', async () => {
  const { suggestedLabels } = await import('./agent-ops.mjs');
  const existing = new Set(['P1', 'P2', 'size:S', 'size:L', 'autonomy:L2', 'agent:ui', 'area:trading', 'interactive',
    'approved', 'l3-go', 'human-approved-config', 'merge-approved', 'on-hold', 'status:ready', 'qa:pass', 'security:required']);
  const body = '**Suggested labels:** `agent:ui` `autonomy:L2` `size:S` `P1` `area:trading` · Touches the trade screen.\n\n### Problem\n\n`size:L` here is not on the line.';
  assert.deepEqual(suggestedLabels(body, ['approved', 'agent-proposed'], existing),
    ['agent:ui', 'autonomy:L2', 'size:S', 'P1', 'area:trading']);

  // Gate, hold, status, qa and security labels are never applied.
  const risky = '**Suggested labels:** `approved` `l3-go` `human-approved-config` `merge-approved` `on-hold` `status:ready` `qa:pass` `security:required` `size:S`';
  assert.deepEqual(suggestedLabels(risky, ['approved'], existing), ['size:S']);

  // The maintainer's choice in a group wins.
  assert.deepEqual(suggestedLabels(body, ['approved', 'P2', 'size:L'], existing), ['agent:ui', 'autonomy:L2', 'area:trading']);

  // Labels that don't exist in the repo, duplicates and labels already present are skipped.
  assert.deepEqual(suggestedLabels('**Suggested labels:** `area:nope` `interactive` `interactive` `P1`', ['approved', 'P1'], existing), ['interactive']);

  // No suggested-labels line: nothing.
  assert.deepEqual(suggestedLabels('### Problem\n\n`P1` `size:S`', ['approved'], existing), []);
  assert.deepEqual(suggestedLabels(null, ['approved'], existing), []);
});

test('approve with one label: only the owner adding approved to an agent-proposed issue triggers it', async () => {
  const { isOwnerApproval } = await import('./agent-ops.mjs');
  const base = {
    action: 'labeled', label: { name: 'approved' }, issue: { number: 1 },
    sender: { login: 'owner', type: 'User' }, repository: { owner: { login: 'owner' } },
  };
  const proposed = ['agent-proposed', 'approved'];
  assert.equal(isOwnerApproval(base, [], proposed), true);
  assert.equal(isOwnerApproval(base, [{ gate: 'approved', via: 'claude' }], proposed), false, 'added via an app');
  assert.equal(isOwnerApproval({ ...base, sender: { login: 'github-actions[bot]', type: 'Bot' } }, [], proposed), false, 'bot');
  assert.equal(isOwnerApproval({ ...base, sender: { login: 'someone', type: 'User' } }, [], proposed), false, 'not the owner');
  assert.equal(isOwnerApproval({ ...base, label: { name: 'P1' } }, [], proposed), false, 'other label');
  assert.equal(isOwnerApproval({ ...base, action: 'unlabeled' }, [], proposed), false, 'removal');
  assert.equal(isOwnerApproval({ ...base, issue: { number: 1, pull_request: {} } }, [], proposed), false, 'pull request');
  assert.equal(isOwnerApproval(base, [], ['approved', 'P1']), false, 'approved issue without agent-proposed');
  assert.equal(isOwnerApproval(base), false, 'no labels known');
});

test('approval sweep: picks approved agent-proposed issues whose suggested labels were never applied (#783)', async () => {
  const { sweepCandidates } = await import('./agent-ops.mjs');
  const existing = new Set(['P2', 'size:S', 'autonomy:L2', 'agent:ui', 'area:sets']);
  const line = '**Suggested labels:** `agent:ui` `autonomy:L2` `size:S` `P2` `area:sets` · x';
  const issue = (number, labels, body = line, extra = {}) => ({ number, state: 'open', body, labels: labels.map(name => ({ name })), ...extra });
  const lost = issue(674, ['approved', 'agent-proposed']);
  const done = issue(670, ['approved', 'agent-proposed', 'P2', 'size:S', 'autonomy:L2', 'agent:ui', 'area:sets']);
  const notApproved = issue(1, ['agent-proposed']);
  const notProposed = issue(2, ['approved']);
  const noLine = issue(3, ['approved', 'agent-proposed'], '### Problem');
  const pr = issue(4, ['approved', 'agent-proposed'], line, { pull_request: {} });
  const closed = issue(5, ['approved', 'agent-proposed'], line, { state: 'closed' });
  const partly = issue(6, ['approved', 'agent-proposed', 'P1', 'size:S', 'autonomy:L2']); // agent group missing
  const all = [lost, done, notApproved, notProposed, noLine, pr, closed, partly];
  assert.deepEqual(sweepCandidates(all).map(i => i.number), [674, 6]);
  assert.deepEqual(sweepCandidates(all, existing).map(i => i.number), [674, 6]);

  // A group missing but nothing on the line can fill it: not selected again and again.
  const unfillable = issue(7, ['approved', 'agent-proposed', 'P1', 'size:S', 'autonomy:L2', 'area:sets'], '**Suggested labels:** `area:sets`');
  assert.deepEqual(sweepCandidates([unfillable], existing), []);
});

test('approval sweep: only an approval last added by the owner, as a person, counts', async () => {
  const { latestApprovalByOwner } = await import('./agent-ops.mjs');
  const ev = (actor, extra = {}) => ({ event: 'labeled', label: { name: 'approved' }, actor, ...extra });
  const owner = { login: 'owner', type: 'User' };
  assert.equal(latestApprovalByOwner([ev(owner)], 'owner'), true);
  assert.equal(latestApprovalByOwner([ev(owner, { performed_via_github_app: { slug: 'claude' } })], 'owner'), false, 'via an app');
  assert.equal(latestApprovalByOwner([ev({ login: 'github-actions[bot]', type: 'Bot' })], 'owner'), false, 'bot');
  assert.equal(latestApprovalByOwner([ev({ login: 'someone', type: 'User' })], 'owner'), false, 'not the owner');
  assert.equal(latestApprovalByOwner([ev(owner), ev(owner, { performed_via_github_app: { slug: 'claude' } })], 'owner'), false, 'older human approval, then an app re-add');
  assert.equal(latestApprovalByOwner([ev(owner, { performed_via_github_app: { slug: 'claude' } }), ev(owner)], 'owner'), true, 'a later human re-add wins');
  assert.equal(latestApprovalByOwner([{ event: 'labeled', label: { name: 'P1' }, actor: owner }], 'owner'), false, 'no approval event');
  assert.equal(latestApprovalByOwner([], 'owner'), false);
});

test('approval sweep: is idempotent, and a swept issue is ranked in the same run', async () => {
  const { sweepCandidates, mergeAddedLabels, suggestedLabels } = await import('./agent-ops.mjs');
  const { rankQueue } = await import('./queue.mjs');
  const existing = new Set(['P2', 'size:S', 'autonomy:L2', 'agent:ui', 'area:sets']);
  const body = '**Suggested labels:** `agent:ui` `autonomy:L2` `size:S` `P2` `area:sets`\n\n### Blocked by\n\n';
  const lost = { number: 674, title: 'Set page', state: 'open', body, labels: [{ name: 'approved' }, { name: 'agent-proposed' }] };
  const allIssues = [{ ...lost, labels: [...lost.labels] }];
  const openIssues = [lost];

  assert.equal(rankQueue(allIssues, []).ranked.length, 0, 'not eligible before the sweep');
  const added = suggestedLabels(lost.body, lost.labels.map(l => l.name), existing);
  mergeAddedLabels([openIssues, allIssues], 674, added);
  assert.deepEqual(rankQueue(allIssues, []).ranked.map(r => r.number), [674], 'ranked in the same run');

  // Second run: nothing left to add, so no second comment.
  assert.deepEqual(sweepCandidates(openIssues, existing), []);
  mergeAddedLabels([openIssues], 674, added);
  assert.equal(openIssues[0].labels.length, 2 + added.length, 'no duplicate labels');
});

test('agent review: only screenshot-mock image data is left out; at most 6 screenshots', async () => {
  const { trimPatch, screenshotUrls, isGenerated, buildContext, QA_MODEL, SECURITY_MODEL, QA_EFFORT, SECURITY_EFFORT } = await import('./agent-review.mjs');
  assert.ok(isGenerated('artifacts/pinhunt/scripts/screenshot-routes.json'));
  for (const f of ['pnpm-lock.yaml', 'package-lock.json', 'artifacts/pinhunt/app/index.tsx', '.github/scripts/agent-review.mjs']) assert.ok(!isGenerated(f), f);

  // Only the image payload goes; every other character stays, however long the line.
  const img = `data:image/png;base64,${'A'.repeat(5000)}`;
  const tail = `, "url": "https://example.invalid/${'z'.repeat(3000)}"`;
  const out = trimPatch(`+{"src": "${img}"${tail}}`);
  assert.equal(out, `+{"src": "data:image…(5,022 characters of image data left out)"${tail}}`);
  assert.ok(trimPatch(`data:text/plain;base64,${'C'.repeat(500)}`).includes('C'.repeat(500)), 'only image payloads are cut');
  assert.ok(trimPatch(`data:image/svg+xml;base64,${'D'.repeat(500)}`).includes('D'.repeat(500)), 'an SVG is markup: sent whole');

  const long = `+${'y'.repeat(5000)}`;
  const js = `+const s = "data:text/javascript;base64,${'B'.repeat(500)}";`;
  const lock = `+  resolution: {${'q'.repeat(3000)}, ${img}}`;
  const ctx = buildContext({
    pr: { number: 1, head: { sha: 'abc', ref: 'claude/x' }, title: 't', body: 'b' }, issues: [], maintainerComments: [], ciSummary: '',
    files: [
      { status: 'modified', filename: 'artifacts/pinhunt/app/index.tsx', additions: 2, deletions: 0, patch: `${long}\n${js}\n+${img}` },
      { status: 'modified', filename: 'pnpm-lock.yaml', additions: 1, deletions: 0, patch: lock },
      { status: 'modified', filename: 'artifacts/pinhunt/scripts/screenshot-routes.json', additions: 1, deletions: 0, patch: `+${img}` },
    ],
  });
  assert.ok(ctx.text.includes(long) && ctx.text.includes('B'.repeat(500)) && ctx.text.includes(`+${img}`), 'a hand-written file is sent whole');
  assert.ok(ctx.text.includes(lock), 'a lockfile is never shortened');
  assert.equal(ctx.text.split('characters of image data left out').length, 2, 'only the screenshot mock lost its image');

  // Hiding a lot of image data sends the PR to hand review.
  const { MAX_TRIMMED_CHARS } = await import('./agent-review.mjs');
  const huge = buildContext({
    pr: { number: 1, head: { sha: 'abc', ref: 'claude/x' }, title: 't', body: 'b' }, issues: [], maintainerComments: [], ciSummary: '',
    files: [{ status: 'modified', filename: 'artifacts/pinhunt/scripts/screenshot-routes.json', additions: 1, deletions: 0, patch: `+data:image/png;base64,${'A'.repeat(MAX_TRIMMED_CHARS + 1000)}` }],
  });
  assert.ok(huge.tooLarge);
  assert.ok(!ctx.tooLarge);

  const repo = 'o/r';
  const urls = Array.from({ length: 10 }, (_, i) => `https://raw.githubusercontent.com/o/r/abcdef1/pr-1/after/s${i}__${i % 2 ? '320x568' : '390x844'}__light.png`);
  const picked = screenshotUrls(urls.join(' '), repo);
  // The five 390 pt captures first, then one 320 pt.
  assert.deepEqual(picked.map(u => u.includes('390x')), [true, true, true, true, true, false]);
  if (!process.env.REVIEW_QA_MODEL) assert.equal(QA_MODEL, 'claude-sonnet-5-5');
  if (!process.env.REVIEW_MODEL) assert.equal(SECURITY_MODEL, 'claude-opus-5-5');
  assert.equal(QA_EFFORT, 'medium');
  assert.equal(SECURITY_EFFORT, 'high');
});

test('agent review: verdict comments name the model that wrote them', async () => {
  const { qaComment, securityComment, QA_MODEL, SECURITY_MODEL } = await import('./agent-review.mjs');
  const qa = qaComment({ summary: 's', criteria: [{ criterion: 'c', status: 'met', evidence: 'e' }], screenshots: 'n/a', scope: 'ok', required_fixes: [], notes: [] }, true, 'a'.repeat(40), false);
  assert.match(qa, new RegExp(`\\(${QA_MODEL}\\)`));
  const sec = securityComment({ summary: 's', findings: [] }, true, 'a'.repeat(40));
  assert.match(sec, new RegExp(`\\(${SECURITY_MODEL}\\)`));
});
