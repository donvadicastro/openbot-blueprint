import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProduct } from './support/compile-product.js';

const lib = await compileProduct('dependency-decisions');
const { validateReuseDecision, evaluateNewDependency, checkManifestChange, requireDependencyApproval, recordReuseDecision, recordDependencyApproval, readUpgradeRequest, recordUpgradeDecision } = lib;

const candidate = { name: 'csv-writer', license: 'MIT', maintenance: 'active', audit: 'no known advisories' };
const reuse = { capability: 'CSV generation', choice: 'reuse', reason: 'A maintained package covers it', candidates: [candidate] };
const approval = (role, score, sequence, blocking = false) => ({ role, score, blocking, sequence });

test('a reuse decision lists candidates with license, maintenance and audit, and a reason', () => {
  assert.deepEqual(validateReuseDecision(reuse), { ok: true });
  assert.deepEqual(validateReuseDecision({ ...reuse, reason: ' ' }), { ok: false, error: 'reason-required' });
  assert.deepEqual(validateReuseDecision({ ...reuse, candidates: [{ ...candidate, license: '' }] }), { ok: false, error: 'candidate-incomplete' });
  assert.deepEqual(validateReuseDecision({ ...reuse, candidates: [] }), { ok: false, error: 'reuse-needs-candidate' });
  assert.deepEqual(validateReuseDecision({ ...reuse, choice: 'build', candidates: [] }), { ok: true });
  assert.deepEqual(validateReuseDecision({ ...reuse, choice: 'maybe' }), { ok: false, error: 'invalid-choice' });
});

test('a new dependency needs the Architect and Security each at 8 or higher and no blocking finding', () => {
  assert.equal(evaluateNewDependency({ reuse, approvals: [approval('architect', 9, 1), approval('security', 8, 2)] }).approved, true);
  const low = evaluateNewDependency({ reuse, approvals: [approval('architect', 9, 1), approval('security', 7, 2)] });
  assert.deepEqual(low.blockers, [{ code: 'approval-below-threshold', role: 'security' }]);
  assert.deepEqual(evaluateNewDependency({ reuse, approvals: [approval('architect', 9, 1)] }).blockers, [{ code: 'approval-missing', role: 'security' }]);
  assert.deepEqual(evaluateNewDependency({ reuse, approvals: [approval('architect', 9, 1, true), approval('security', 9, 2)] }).blockers, [{ code: 'blocking-finding', role: 'architect' }]);
  assert.deepEqual(evaluateNewDependency({ reuse: null, approvals: [approval('architect', 9, 1), approval('security', 9, 2)] }).blockers, [{ code: 'reuse-decision-missing' }]);
});

test('the latest score of each approver counts and the stage mean cannot stand in for either', () => {
  assert.equal(evaluateNewDependency({ reuse, approvals: [approval('security', 6, 1), approval('security', 8, 3), approval('architect', 9, 2)] }).approved, true);
  assert.equal(evaluateNewDependency({ reuse, approvals: [approval('security', 8, 1), approval('security', 6, 3), approval('architect', 9, 2)] }).approved, false);
  // A mean of 9.5 from a 10 and a 9 does not make up for a missing Security score
  assert.equal(evaluateNewDependency({ reuse, approvals: [approval('architect', 10, 1), approval('pm', 9, 2)] }).approved, false);
  // Scores from other roles never count
  assert.equal(evaluateNewDependency({ reuse, approvals: [approval('pm', 10, 1), approval('qa', 10, 2)] }).approved, false);
});

test('the manifest guard refuses an add without approvals and an upgrade without the user decision and audit', () => {
  const facts = { reuse, approvals: [], upgrade: null };
  assert.equal(checkManifestChange({ kind: 'add', dependency: 'csv-writer' }, facts).error, 'dependency-approval-pending');
  assert.equal(checkManifestChange({ kind: 'add', dependency: 'csv-writer' }, { ...facts, approvals: [approval('architect', 9, 1), approval('security', 8, 2)] }).ok, true);
  assert.equal(checkManifestChange({ kind: 'upgrade', dependency: 'csv-writer' }, facts).error, 'upgrade-awaits-user');
  assert.equal(checkManifestChange({ kind: 'upgrade', dependency: 'csv-writer' }, { ...facts, upgrade: { accepted: true, audit: null } }).error, 'upgrade-audit-missing');
  assert.equal(checkManifestChange({ kind: 'upgrade', dependency: 'csv-writer' }, { ...facts, upgrade: { accepted: true, audit: { advisories: 0 } } }).ok, true);
  assert.equal(checkManifestChange({ kind: 'remove', dependency: 'csv-writer' }, facts).ok, true);
});

test('the reader refuses with a code and a message that names the unmet approval', async () => {
  const rows = { reuse: [reuse], approvals: [approval('architect', 9, 1), approval('security', 7, 2)], upgrade: [] };
  const tx = { async unsafe(sql) { return rows[/\/\*dependency:(\w+)\*\//.exec(sql)?.[1]] ?? []; } };
  await assert.rejects(requireDependencyApproval(tx, { projectId: 'p', threadId: 't' }, { kind: 'add', dependency: 'csv-writer' }),
    error => error.code === 'dependency_approval_pending' && /approval-below-threshold \(security\)/.test(error.message));
  rows.approvals = [approval('architect', 9, 1), approval('security', 8, 2)];
  await requireDependencyApproval(tx, { projectId: 'p', threadId: 't' }, { kind: 'add', dependency: 'csv-writer' });
  await assert.rejects(requireDependencyApproval(tx, { projectId: 'p', threadId: 't' }, { kind: 'upgrade', dependency: 'csv-writer' }), { code: 'upgrade_awaits_user' });
});

const { parseManifestChange, requireCommandDependencyApproval } = lib;

test('package-manager commands are read as dependency changes', () => {
  assert.deepEqual(parseManifestChange(['npm', 'install', 'csv-writer', '--save']), [{ kind: 'add', dependency: 'csv-writer' }]);
  assert.deepEqual(parseManifestChange(['pnpm', 'add', 'a', 'b']), [{ kind: 'add', dependency: 'a' }, { kind: 'add', dependency: 'b' }]);
  assert.deepEqual(parseManifestChange(['npm', 'update', 'csv-writer']), [{ kind: 'upgrade', dependency: 'csv-writer' }]);
  assert.deepEqual(parseManifestChange(['yarn', 'upgrade']), [{ kind: 'upgrade', dependency: '*' }]);
  assert.deepEqual(parseManifestChange(['npm', 'uninstall', 'csv-writer']), [{ kind: 'remove', dependency: 'csv-writer' }]);
  assert.deepEqual(parseManifestChange(['cargo', 'add', 'serde']), [{ kind: 'add', dependency: 'serde' }]);
});

test('commands that add no dependency are not changes, and an unnamed shell install is refused as a wildcard', () => {
  for (const argv of [['npm', 'install'], ['npm', 'test'], ['git', 'status'], ['sh', '-c', 'echo hi'], ['node', 'build.js'], []]) assert.deepEqual(parseManifestChange(argv), [], argv.join(' '));
  assert.deepEqual(parseManifestChange(['sh', '-c', 'cd app && npm install left-pad']), [{ kind: 'add', dependency: '*' }]);
});

test('the command guard refuses an unapproved add and lets a plain command through', async () => {
  const rows = { reuse: [], approvals: [], upgrade: [] };
  const tx = { async unsafe(sql) { return rows[/\/\*dependency:(\w+)\*\//.exec(sql)?.[1]] ?? []; } };
  const thread = { projectId: 'p', threadId: 't' };
  await requireCommandDependencyApproval(tx, thread, ['npm', 'test']);
  await assert.rejects(requireCommandDependencyApproval(tx, thread, ['npm', 'install', 'csv-writer']), { code: 'dependency_approval_pending' });
  await assert.rejects(requireCommandDependencyApproval(tx, thread, ['sh', '-c', 'npm i x']), { code: 'dependency_approval_pending' });
  await requireCommandDependencyApproval(tx, thread, ['npm', 'uninstall', 'csv-writer']);
});

test('the thread records the Engineer\'s reuse decision and the Architect\'s and Security\'s scores', async () => {
  const calls = [];
  let latestReuse = [{ entryId: 'reuse-entry' }];
  const tx = { async unsafe(sql, args) { calls.push({ sql, args }); return /from bp_reuse_decisions r join/.test(sql) ? latestReuse : [{ entryId: 'saved' }]; } };
  const thread = { projectId: 'p', threadId: 't' };
  await assert.rejects(recordReuseDecision(tx, thread, 'e1', 'pm', reuse), { code: 'reuse_role_required' });
  await assert.rejects(recordReuseDecision(tx, thread, 'e1', 'engineer', { ...reuse, candidates: [{ ...candidate, audit: '' }] }), { code: 'reuse_decision_invalid' });
  await recordReuseDecision(tx, thread, 'e1', 'engineer', reuse);
  assert.match(calls.at(-1).sql, /r\.stage='implementation' and r\.closed_at is null/);
  assert.deepEqual([calls.at(-1).args[3], calls.at(-1).args[5]], ['CSV generation', 'reuse']);
  await assert.rejects(recordDependencyApproval(tx, thread, 'e2', 'engineer', { dependency: 'csv-writer', score: 9 }), { code: 'dependency_approver_required' });
  await assert.rejects(recordDependencyApproval(tx, thread, 'e2', 'architect', { dependency: 'csv-writer', score: 'high' }), { code: 'dependency_approval_invalid' });
  latestReuse = [];
  await assert.rejects(recordDependencyApproval(tx, thread, 'e2', 'architect', { dependency: 'csv-writer', score: 9 }), { code: 'reuse_decision_required' });
  latestReuse = [{ entryId: 'reuse-entry' }];
  await recordDependencyApproval(tx, thread, 'e2', 'security', { dependency: 'csv-writer', score: 7, blocking: true });
  assert.deepEqual(calls.at(-1).args.slice(3), ['reuse-entry', 'csv-writer', 'security', 7, true]);
});

test('an accepted upgrade request becomes the user approval with its audit result, and a rejection records nothing', async () => {
  const calls = [];
  const tx = { async unsafe(sql, args) { calls.push({ sql, args }); return /dependency-upgrade/.test(sql) ? [{ dependency: 'csv-writer', toVersion: '3.0.0', audit: 'no advisories' }] : []; } };
  const thread = { projectId: 'p', threadId: 't' };
  const request = await readUpgradeRequest(tx, thread, 'request-entry');
  assert.deepEqual(request, { dependency: 'csv-writer', toVersion: '3.0.0', audit: 'no advisories' });
  await recordUpgradeDecision(tx, thread, 'decision-entry', request, 'reject');
  assert.equal(calls.length, 1);
  await recordUpgradeDecision(tx, thread, 'decision-entry', request, 'accept');
  assert.match(calls.at(-1).sql, /'upgrade','user'/);
  assert.deepEqual(calls.at(-1).args.slice(2, 4), ['decision-entry', 'csv-writer']);
  assert.deepEqual(JSON.parse(calls.at(-1).args[4]), { toVersion: '3.0.0', result: 'no advisories' });
});
