import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-work-strategy-test-'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--rootDir', resolve('deploy/openbot/product'), '--outDir', directory,
  resolve('deploy/openbot/product/work-strategy.ts'), resolve('deploy/openbot/product/release-preflight.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const load = name => import(pathToFileURL(join(directory, name)).href);
const strategy = await load('work-strategy.js');
const { contentDigest } = await load('store.js');
test.after(() => rm(directory, { recursive: true, force: true }));

const blueprint = JSON.parse(await readFile('blueprints/software-development/blueprint.json', 'utf8'));
const business = blueprint.business;
const feature = business.workflows.find(item => item.id === 'feature-development');
const ROLE_ASSIGNMENT = Object.fromEntries(business.roles.map(role => [role.id, 'a-' + role.id]));

/** Live facts for a project where everything a sandbox build needs is available. */
function facts(change = {}) {
  const roles = new Map(business.roles.map(role => [role.id, { assignmentId: ROLE_ASSIGNMENT[role.id], revision: 1, ready: true }]));
  const artifact = (payload = {}, readable = true) => ({ revisionId: 'rev', readable, payload });
  const artifacts = new Map([['source-code', artifact()], ['release-runbook', artifact({ procedure: 'p' })], ['release-target', artifact({ url: 'target-1' })]]);
  const base = { operational: true, requesterWorks: true, roles, workspaceReady: true, artifacts, hasApprover: true, rejectedTargets: new Set(), stagingTargetId: 'target-1' };
  return { ...base, ...change };
}
const evaluate = (route, verification, factChange) => strategy.evaluateStrategy({ business, workflow: feature, runId: 'run', facts: facts(factChange), route, verification: verification ?? { measures: ['m'] } });
const stateOf = result => Object.fromEntries(result.entries.map(entry => [entry.phase, entry.state]));
const codes = result => [...new Set(result.problems.map(item => item.reason.code))].sort();

test('migration 037 is additive, append-only and project qualified', async () => {
  const sql = await readFile(resolve('deploy/openbot/product/migrations/037-work-strategy.sql'), 'utf8');
  for (const table of ['bp_work_strategy_revisions', 'bp_work_strategies', 'bp_strategy_links', 'bp_strategy_notices']) assert.match(sql, new RegExp(`create table if not exists ${table}`));
  assert.ok(!/\b(drop table|delete from|truncate|alter table bp_(?!work_strateg|strategy))/i.test(sql));
  assert.match(sql, /primary key \(project_id, work_item_id, revision\)/);
  assert.match(sql, /superseded_revision = revision - 1/);
  assert.match(sql, /create trigger bp_work_strategy_revision_immutable before update or delete on bp_work_strategy_revisions/);
  assert.match(sql, /create trigger bp_strategy_link_immutable before update or delete on bp_strategy_links/);
  assert.match(sql, /not in \(old.current_revision, old.current_revision \+ 1\)/);
  assert.match(sql, /foreign key \(project_id, request_id\) references bp_lead_requests\(project_id, id\)/);
  assert.match(sql, /foreign key \(project_id, run_id, occurrence_id, attempt\) references bp_action_attempts\(project_id, run_id, occurrence_id, attempt\)/);
  assert.match(sql, /published strategy notices cannot be changed/);
});

test('a proposal is validated, never repaired', () => {
  const good = { baseRevision: 0, route: 'sandbox', rationale: ' Build in the sandbox ', verification: { measures: ['QA runs'] } };
  assert.deepEqual(strategy.normalizeProposal(good), { baseRevision: 0, route: 'sandbox', rationale: 'Build in the sandbox', blockers: [], verification: { measures: ['QA runs'] } });
  const none = { baseRevision: 2, route: 'none', rationale: 'No route', blockers: ['No sandbox'] };
  assert.equal(strategy.normalizeProposal(none).route, 'none');
  const bad = [null, [], 'x', { ...good, extra: 1 }, { ...good, baseRevision: -1 }, { ...good, baseRevision: 1.5 }, { ...good, route: 'prod' }, { ...good, rationale: ' ' },
    { ...good, rationale: 'x'.repeat(4001) }, { ...good, rationale: 'a\0b' }, { ...good, blockers: 'none' }, { ...good, blockers: Array(21).fill('x') },
    { ...good, verification: { measures: [] } }, { ...good, verification: { measures: ['m'], load: { concurrency: 0, durationSeconds: 5 } } },
    { ...good, verification: { measures: ['m'], load: { concurrency: 1, durationSeconds: 5, extra: 1 } } }, { ...good, verification: { measures: ['m'], metrics: 'yes' } },
    { ...good, verification: { measures: ['m'], reviewNeeded: ['access-restored'] } },
    { ...none, blockers: [] }, { ...none, verification: { measures: [], metrics: true } }];
  for (const proposal of bad) assert.throws(() => strategy.normalizeProposal(proposal), error => error.status === 422 && error.code === 'invalid_strategy', JSON.stringify(proposal));
});

test('sandbox-only work builds and verifies in the sandbox and holds deployment', () => {
  const result = evaluate('sandbox', undefined, { stagingTargetId: undefined });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(stateOf(result), { clarify: 'Eligible', discover: 'Eligible', design: 'Eligible', implement: 'Eligible', verify: 'Eligible', integrate: 'Eligible', 'load-verify': 'Held', 'prepare-release': 'Held', deploy: 'Held' });
  assert.deepEqual(result.entries.find(entry => entry.phase === 'deploy').reasons.map(item => item.code), ['route-excludes-deployment']);
  assert.equal(result.entries.find(entry => entry.phase === 'implement').assignmentId, 'a-engineer');
});

test('a sandbox plan records newly available verification inputs for a successor workflow', () => {
  const sandbox = { ...feature, phases: feature.phases.filter(phase => phase.id !== 'load-verify') };
  const before = facts();
  const after = facts();
  after.artifacts.set('metrics', { revisionId: 'metrics-1', readable: true, payload: {} });
  after.artifacts.set('test-environment', { revisionId: 'test-1', readable: true, payload: {} });
  assert.equal(strategy.checkedSnapshot(business, sandbox, before).artifacts.metrics.readable, false);
  const updated = strategy.checkedSnapshot(business, sandbox, after);
  assert.deepEqual(updated.artifacts.metrics, { readable: true, revisionId: 'metrics-1' });
  assert.deepEqual(updated.artifacts['test-environment'], { readable: true, revisionId: 'test-1' });
});

test('a development route needs an eligible, configured target and an approver', () => {
  const ok = evaluate('development-target');
  assert.deepEqual(ok.problems, []);
  assert.equal(stateOf(ok).deploy, 'Eligible');
  assert.equal(ok.entries.find(entry => entry.phase === 'deploy').target, 'target-1');
  assert.deepEqual(codes(evaluate('development-target', undefined, { stagingTargetId: undefined })), ['target-unconfigured']);
  assert.deepEqual(codes(evaluate('development-target', undefined, { stagingTargetId: 'other-target' })), ['target-ineligible']);
  assert.deepEqual(codes(evaluate('development-target', undefined, { hasApprover: false })), ['approver-unavailable']);
  assert.deepEqual(codes(evaluate('development-target', undefined, { rejectedTargets: new Set(['target-1']) })), ['release-rejected']);
  const noTarget = facts(); noTarget.artifacts.delete('release-target');
  assert.deepEqual(codes(evaluate('development-target', undefined, { artifacts: noTarget.artifacts })), ['input-unavailable', 'target-unavailable']);
  const roles = facts().roles; roles.set('release', { assignmentId: 'a-release', revision: 1, ready: false });
  assert.deepEqual(codes(evaluate('development-target', undefined, { roles })), ['role-not-ready']);
  // The sandbox route never depends on the target.
  assert.deepEqual(evaluate('sandbox', undefined, { hasApprover: false, rejectedTargets: new Set(['target-1']) }).problems, []);
});

test('every wanted phase must be eligible against current grants and readiness', () => {
  const engineers = facts().roles; engineers.set('engineer', { assignmentId: 'a-engineer', revision: 1, ready: false });
  assert.deepEqual(codes(evaluate('sandbox', undefined, { roles: engineers })), ['role-not-ready']);
  assert.deepEqual(codes(evaluate('sandbox', undefined, { workspaceReady: false })), ['workspace-unavailable']);
  assert.deepEqual(codes(evaluate('sandbox', undefined, { operational: false })), ['project-not-operational']);
  assert.deepEqual(codes(evaluate('sandbox', undefined, { requesterWorks: false })), ['requester-access-lost']);
  const unreadable = facts(); unreadable.artifacts.set('source-code', { revisionId: 'rev', readable: false, payload: {} });
  assert.deepEqual(codes(evaluate('sandbox', undefined, { artifacts: unreadable.artifacts })), ['input-unavailable']);
  const missing = facts().roles; missing.delete('qa');
  assert.deepEqual(codes(evaluate('sandbox', undefined, { roles: missing })), ['assignment-missing']);
  // No viable route holds every environment phase and keeps nothing eligible that needs one.
  const none = evaluate('none', { measures: [] });
  assert.deepEqual(Object.values(stateOf(none)).filter(state => state === 'Eligible').length, 3);
  assert.equal(stateOf(none).implement, 'Held');
});

test('metrics monitoring and load tests need authorized metrics, a test environment and applicable limits', () => {
  const withLoad = (artifactChange = {}, verification = { measures: ['m'], metrics: true, load: { concurrency: 10, durationSeconds: 30 } }) => {
    const set = facts();
    set.artifacts.set('metrics', { revisionId: 'm1', readable: true, payload: { reference: 'ref' } });
    set.artifacts.set('test-environment', { revisionId: 't1', readable: true, payload: { reference: 'env', limits: { maxConcurrency: 20, maxDurationSeconds: 60 } } });
    for (const [type, value] of Object.entries(artifactChange)) value === null ? set.artifacts.delete(type) : set.artifacts.set(type, value);
    return evaluate('development-target', verification, { artifacts: set.artifacts });
  };
  const ok = withLoad();
  assert.deepEqual(ok.problems, []);
  assert.equal(stateOf(ok)['load-verify'], 'Eligible');
  assert.equal(stateOf(withLoad({}, { measures: ['m'] }))['load-verify'], 'Held');
  assert.deepEqual(codes(withLoad({ metrics: null })), ['input-unavailable']);
  assert.deepEqual(codes(withLoad({ metrics: { revisionId: 'm1', readable: false, payload: {} } })), ['input-unavailable']);
  assert.deepEqual(codes(withLoad({ 'test-environment': null })), ['input-unavailable', 'limits-missing']);
  assert.deepEqual(codes(withLoad({ 'test-environment': { revisionId: 't', readable: true, payload: { reference: 'env' } } })), ['limits-missing']);
  assert.deepEqual(codes(withLoad({}, { measures: ['m'], load: { concurrency: 21, durationSeconds: 30 } })), ['load-exceeds-limits']);
  assert.deepEqual(codes(withLoad({}, { measures: ['m'], load: { concurrency: 20, durationSeconds: 61 } })), ['load-exceeds-limits']);
  // Monitoring alone needs no load limits.
  assert.deepEqual(withLoad({ 'test-environment': { revisionId: 't', readable: true, payload: { reference: 'env' } } }, { measures: ['m'], metrics: true }).problems, []);
  // A plan without the phase cannot be asked to monitor.
  const bare = { ...feature, phases: feature.phases.filter(phase => phase.id !== 'load-verify'), transitions: feature.transitions.filter(item => item.from !== 'load-verify' && item.to !== 'load-verify') };
  const input = { business, workflow: bare, runId: 'run', facts: facts(), route: 'sandbox', verification: { measures: ['m'], metrics: true } };
  assert.throws(() => strategy.assertViable(input, strategy.evaluateStrategy(input).problems), error => error.code === 'strategy_not_viable' && /no phase for metrics/.test(error.message));
});

test('a proposal that cannot run is refused with the blockers and nothing else', () => {
  const input = { business, workflow: feature, runId: 'run', facts: facts({ hasApprover: false }), route: 'development-target', verification: { measures: ['m'] } };
  assert.throws(() => strategy.assertViable(input, strategy.evaluateStrategy(input).problems), error => error.status === 422 && error.code === 'strategy_not_viable' && /No project member can approve/.test(error.message));
  const ok = { ...input, facts: facts() };
  assert.doesNotThrow(() => strategy.assertViable(ok, strategy.evaluateStrategy(ok).problems));
});

test('the checked snapshot changes only when a relevant input changes', () => {
  const digest = factChange => contentDigest(strategy.checkedSnapshot(business, feature, facts(factChange)));
  const base = digest();
  assert.equal(digest(), base);
  const roles = facts().roles; roles.set('qa', { assignmentId: 'a-qa', revision: 1, ready: false });
  assert.notEqual(digest({ roles }), base);
  assert.notEqual(digest({ hasApprover: false }), base);
  assert.notEqual(digest({ workspaceReady: false }), base);
  const moved = facts(); moved.artifacts.set('release-target', { revisionId: 'rev-2', readable: true, payload: { url: 'target-1' } });
  assert.notEqual(digest({ artifacts: moved.artifacts }), base);
  const source = facts(); source.artifacts.set('source-code', { revisionId: 'rev-2', readable: true, payload: {} });
  assert.equal(digest({ artifacts: source.artifacts }), base, 'a new source revision is not a strategy change');
});

/** A transaction that answers by statement text and records the writes. */
function fakeTx(state) {
  const writes = [];
  const tx = { writes, async unsafe(sql, args = []) {
    if (sql.includes('join bp_work_strategies h') && sql.includes('s.phases,n.state')) return state.head ? [state.head] : [];
    if (sql.includes('from bp_work_strategies h') && sql.includes('s.revision,s.run_id')) return state.current ? [state.current] : [];
    if (sql.includes('r.plan_digest as "planDigest"') && sql.includes('b.definition')) return [{ workItemId: 'item', requesterId: 'owner', runId: 'run', runState: state.runState ?? 'Running', plan: { workflow: feature }, planDigest: 'a'.repeat(64), definition: blueprint }];
    if (sql.includes('select p.state from bp_work_items w')) return state.access === false ? [] : [{ state: 'Operational' }];
    if (sql.includes('from bp_assignments a left join bp_readiness')) return state.reports ?? business.roles.map(role => ({ assignmentId: ROLE_ASSIGNMENT[role.id], roleKey: role.id, botId: role.agentId, revision: 1, status: 'Ready',
      evidence: { checks: role.startupChecks.map(check => ({ id: check.id, passed: true })) } }));
    if (sql.includes('from bp_project_vms')) return [{ state: 'Ready' }];
    if (sql.includes('from bp_artifacts a join bp_artifact_revisions r')) return (state.artifacts ?? defaultArtifacts()).map(row => ({ ...row, digest: contentDigest(row.payload) }));
    if (sql.includes("'approve'=any")) return [{ found: true }];
    if (sql.includes('from bp_release_proposals p')) return [];
    if (sql.includes('select 1 from bp_work_items where')) return [{ '?column?': 1 }];
    if (sql.includes('select current_revision as current')) return state.head ? [{ current: state.head.revision }] : [];
    if (sql.includes('proposal_digest as "proposalDigest"')) return state.stored ? [state.stored] : [];
    if (sql.includes('select s.origin,s.route')) return [];
    if (sql.includes('from bp_phase_activity_receipts x') || sql.includes('from bp_release_effects')) return state.effects?.(sql) ?? [];
    writes.push({ sql, args });
    return sql.includes('returning') ? [{ work_item_id: 'item' }] : [];
  } };
  return tx;
}
const defaultArtifacts = () => [['source-code', {}], ['release-runbook', { procedure: 'p' }], ['release-target', { url: 'target-1' }]]
  .map(([type, payload]) => ({ type, revisionId: 'rev', payload, readable: true }));
const entry = (phase, action, role, change = {}) => ({ runId: 'run', phase, assignmentId: 'a-' + role, role, action, environment: 'sandbox', state: 'Eligible', reasons: [], ...change });
const headOf = (change = {}) => ({ workItemId: 'item', revision: 2, strategyRunId: 'run', route: 'sandbox', verification: { measures: ['m'] }, noticeState: 'Published',
  phases: [entry('implement', 'implement', 'engineer'), entry('deploy', 'deploy', 'release', { environment: 'development-target', state: 'Held' })], ...change });
const admission = (phase, action, role) => ({ projectId: 'proj', runId: 'run', phaseKey: phase, assignmentId: 'a-' + role, actionKey: action });

test('without a strategy the Lead request alone governs; with one every dispatch is rechecked', async () => {
  assert.equal(await strategy.requireStrategyAdmission(fakeTx({}), admission('implement', 'implement', 'engineer')), null);
  const admit = (state, input = admission('implement', 'implement', 'engineer')) => strategy.requireStrategyAdmission(fakeTx(state), input, undefined);
  assert.deepEqual(await admit({ head: headOf() }), { workItemId: 'item', revision: 2 });
  const refused = [[headOf({ strategyRunId: 'newer-run' }), 'strategy_superseded'], [headOf({ noticeState: 'Pending' }), 'strategy_notice_pending'], [headOf({ noticeState: null }), 'strategy_notice_pending'],
    [headOf({ phases: [] }), 'strategy_revision_required'], [headOf({ phases: [entry('implement', 'implement', 'engineer', { state: 'Held' })] }), 'strategy_revision_required']];
  for (const [head, code] of refused) await assert.rejects(admit({ head }), error => error.status === 409 && error.code === code, code);
  // A different assignee or action for the same phase is not the one the revision made eligible.
  await assert.rejects(admit({ head: headOf() }, admission('implement', 'implement', 'qa')), error => error.code === 'strategy_revision_required');
  await assert.rejects(admit({ head: headOf() }, admission('implement', 'verify', 'engineer')), error => error.code === 'strategy_revision_required');
  // The revision's eligibility is not trusted: revoked readiness, access or workspace stop the action now.
  const blocked = business.roles.map(role => ({ assignmentId: ROLE_ASSIGNMENT[role.id], roleKey: role.id, botId: role.agentId, revision: 1, status: role.id === 'engineer' ? 'Blocked' : 'Ready',
    evidence: { checks: role.startupChecks.map(check => ({ id: check.id, passed: true })) } }));
  await assert.rejects(admit({ head: headOf(), reports: blocked }), error => error.code === 'strategy_ineligible');
  await assert.rejects(admit({ head: headOf(), access: false }), error => error.code === 'strategy_ineligible');
  await assert.rejects(admit({ head: headOf(), artifacts: defaultArtifacts().map(row => ({ ...row, readable: false })) }), error => error.code === 'strategy_ineligible');
});

test('a release is dispatched only to the exact target its strategy validated', async () => {
  const deployHead = state => headOf({ phases: [entry('deploy', 'deploy', 'release', { environment: 'development-target', target: 'target-1', ...state })] });
  const check = (head, target = 'target-1') => strategy.requireReleaseRoute(fakeTx({ head }), { projectId: 'proj', runId: 'run', phaseKey: 'deploy', target });
  await check(deployHead({}));
  await assert.rejects(check(deployHead({}), 'target-2'), error => error.code === 'release_evidence_unavailable');
  await assert.rejects(check(deployHead({ state: 'Held' })), error => error.code === 'release_evidence_unavailable');
  await assert.rejects(check({ ...deployHead({}), noticeState: 'Pending' }), error => error.code === 'release_evidence_unavailable');
  await assert.rejects(check({ ...deployHead({}), strategyRunId: 'newer' }), error => error.code === 'release_evidence_unavailable');
  await assert.rejects(check(headOf({ phases: [] })), error => error.code === 'release_evidence_unavailable');
  // A work item with no strategy keeps the previous behavior: approval alone binds candidate and target.
  await strategy.requireReleaseRoute(fakeTx({}), { projectId: 'proj', runId: 'run', phaseKey: 'deploy', target: 'anything' });
});

const publishInput = change => ({ projectId: 'proj', workItemId: 'item', runId: 'run', planDigest: 'a'.repeat(64), origin: 'lead', expectedRevision: 1, route: 'sandbox',
  rationale: 'Because', blockers: [], verification: { measures: ['m'] }, entries: [entry('implement', 'implement', 'engineer')], checked: { workspaceReady: true },
  lead: { assignmentId: 'a-team-lead', botId: 'team-lead', runId: 'lead-run' }, ...change });

test('publication is compare-and-set and appends one revision', async () => {
  const tx = fakeTx({ head: { revision: 1 } });
  const published = await strategy.publishStrategyRevision(tx, publishInput());
  assert.deepEqual([published.revision, published.created], [2, true]);
  const insert = tx.writes.find(write => write.sql.includes('insert into bp_work_strategy_revisions'));
  assert.equal(insert.args[2], 2); assert.equal(insert.args[3], 1);
  assert.ok(tx.writes.some(write => write.sql.includes('update bp_work_strategies set current_revision=$3') && write.args[3] === 1), 'the head moves only from the revision that was read');
  // Reading an older revision loses; nothing is written.
  const stale = fakeTx({ head: { revision: 3 } });
  await assert.rejects(strategy.publishStrategyRevision(stale, publishInput()), error => error.status === 409 && error.code === 'strategy_conflict');
  assert.equal(stale.writes.length, 0);
  // The same proposal repeated after it won returns the stored revision.
  const proposalDigest = contentDigest({ workItemId: 'item', runId: 'run', successorOfRunId: null, baseRevision: 1, origin: 'lead', route: 'sandbox', rationale: 'Because', blockers: [], verification: { measures: ['m'] } });
  const replay = fakeTx({ head: { revision: 2 }, stored: { proposalDigest } });
  const repeated = await strategy.publishStrategyRevision(replay, publishInput());
  assert.deepEqual([repeated.revision, repeated.created], [2, false]);
  assert.equal(replay.writes.length, 0);
  await assert.rejects(strategy.publishStrategyRevision(fakeTx({}), publishInput({ origin: 'lead', lead: undefined })), error => error.code === 'invalid_strategy');
  // The first strategy of a work item inserts the head.
  const first = fakeTx({});
  assert.equal((await strategy.publishStrategyRevision(first, publishInput({ expectedRevision: 0 }))).revision, 1);
  assert.ok(first.writes.some(write => write.sql.includes('insert into bp_work_strategies')));
});

test('a system review only narrows eligibility and never grants it', async () => {
  const phases = business.roles.length && feature.phases.filter(phase => !phase.terminal).map(phase => {
    const action = business.actions.find(item => item.id === phase.action);
    return entry(phase.id, action.id, action.role, { environment: strategy.environmentOf(action.id), state: ['prepare-release', 'deploy', 'load-verify'].includes(phase.id) ? 'Held' : 'Eligible',
      reasons: ['prepare-release', 'deploy', 'load-verify'].includes(phase.id) ? [{ code: 'route-excludes-deployment', message: 'x' }] : [] });
  });
  const snapshot = strategy.checkedSnapshot(business, feature, facts({ stagingTargetId: undefined }));
  const current = (extra = {}) => ({ revision: 3, runId: 'run', successorOfRunId: null, planDigest: 'a'.repeat(64), origin: 'lead', route: 'sandbox', rationale: 'r', blockers: [], verification: { measures: ['m'] },
    phases, checked: snapshot, checkedDigest: contentDigest(snapshot), proposalDigest: 'b'.repeat(64), ...extra });
  assert.equal(await strategy.reviewStrategy(fakeTx({ current: current() }), 'proj', 'item', undefined), 'unchanged');
  assert.equal(await strategy.reviewStrategy(fakeTx({ current: current(), runState: 'Completed' }), 'proj', 'item', undefined), 'skipped');
  assert.equal(await strategy.reviewStrategy(fakeTx({}), 'proj', 'item', undefined), 'skipped');
  // QA readiness is revoked: only the QA phase is held, independent phases stay eligible.
  const reports = business.roles.map(role => ({ assignmentId: ROLE_ASSIGNMENT[role.id], roleKey: role.id, botId: role.agentId, revision: 1, status: role.id === 'qa' ? 'Blocked' : 'Ready',
    evidence: { checks: role.startupChecks.map(check => ({ id: check.id, passed: true })) } }));
  const tx = fakeTx({ current: current(), head: { revision: 3 }, reports });
  assert.equal(await strategy.reviewStrategy(tx, 'proj', 'item', undefined), 'revised');
  const revision = tx.writes.find(write => write.sql.includes('insert into bp_work_strategy_revisions'));
  assert.equal(revision.args[2], 4); assert.equal(revision.args[7], 'system'); assert.equal(revision.args[8], 'sandbox');
  const entries = JSON.parse(revision.args[12]);
  assert.deepEqual(Object.fromEntries(entries.map(item => [item.phase, item.state])), { clarify: 'Eligible', discover: 'Eligible', design: 'Eligible', implement: 'Eligible', verify: 'Held', integrate: 'Eligible', 'load-verify': 'Held', 'prepare-release': 'Held', deploy: 'Held' });
  assert.match(JSON.parse(revision.args[10]).join(' '), /verify: The qa worker is not Ready/);
  assert.equal(revision.args[18], null, 'a system revision carries no Lead identity');
  // Previously held work that becomes eligible again stays held until the Lead revises.
  const heldVerify = phases.map(item => item.phase === 'verify' ? { ...item, state: 'Held', reasons: [{ code: 'role-not-ready', message: 'x' }] } : item);
  const staleSnapshot = { ...snapshot, workspaceReady: false };
  const restored = fakeTx({ current: current({ phases: heldVerify, checked: staleSnapshot, checkedDigest: contentDigest(staleSnapshot) }), head: { revision: 3 } });
  assert.equal(await strategy.reviewStrategy(restored, 'proj', 'item', undefined), 'revised');
  const restoredRevision = restored.writes.find(write => write.sql.includes('insert into bp_work_strategy_revisions'));
  assert.equal(JSON.parse(restoredRevision.args[12]).find(item => item.phase === 'verify').state, 'Held');
  assert.deepEqual(JSON.parse(restoredRevision.args[11]).reviewNeeded, ['access-restored']);
});

test('a successor run never repeats an effect that was not reconciled', async () => {
  const none = fakeTx({});
  await strategy.requireNoUnreconciledEffects(none, 'proj', 'run', ['implement', 'deploy']);
  const running = fakeTx({ effects: sql => sql.includes('phase_activity_receipts') ? [{ phaseKey: 'implement', actionKey: 'implement' }] : [] });
  await strategy.requireNoUnreconciledEffects(running, 'proj', 'run', ['verify']);
  await assert.rejects(strategy.requireNoUnreconciledEffects(running, 'proj', 'run', ['implement', 'verify']), error => error.status === 409 && error.code === 'strategy_effect_unreconciled' && /implement/.test(error.message));
  const release = fakeTx({ effects: sql => sql.includes('bp_release_effects') ? [{ proposalId: 'p' }] : [] });
  await assert.rejects(strategy.requireNoUnreconciledEffects(release, 'proj', 'run', ['deploy']), error => error.code === 'strategy_effect_unreconciled');
  await strategy.requireNoUnreconciledEffects(release, 'proj', 'run', ['verify']);
});

test('requests and attempts are linked once, project qualified, to the revision they ran under', async () => {
  const tx = fakeTx({});
  await strategy.linkStrategyRequest(tx, 'proj', 'item', 2, 'request-1');
  await strategy.linkStrategyAttempt(tx, { projectId: 'proj', workItemId: 'item', revision: 2, runId: 'run', occurrenceId: 'occ', attempt: 3 });
  assert.match(tx.writes[0].sql, /on conflict do nothing/);
  assert.deepEqual(tx.writes[0].args, ['proj', 'item', 2, 'request:request-1', 'request-1']);
  assert.deepEqual(tx.writes[1].args, ['proj', 'item', 2, 'attempt:run:occ:3', 'run', 'occ', 3]);
});

test('the metrics and load phases are published in both blueprints and stay in step with the fragments', async () => {
  for (const name of ['software-development', 'software-development-custom-bot']) {
    const definition = JSON.parse(await readFile(`blueprints/${name}/blueprint.json`, 'utf8'));
    const fragments = JSON.parse(await readFile(`blueprints/${name}/workflows.json`, 'utf8'));
    const artifacts = JSON.parse(await readFile(`blueprints/${name}/artifacts.json`, 'utf8'));
    assert.equal(definition.version, name === 'software-development' ? '1.0.11' : '1.0.10');
    assert.deepEqual(fragments, definition.business.workflows);
    assert.deepEqual(artifacts, definition.business.artifactTypes);
    const action = definition.business.actions.find(item => item.id === 'load-verify');
    assert.equal(action.role, 'qa');
    assert.deepEqual(action.inputTypes, ['candidate', 'metrics', 'test-environment']);
    assert.equal(action.approvalRequired, false);
    const workflow = definition.business.workflows.find(item => item.id === 'feature-development');
    assert.ok(workflow.phases.some(phase => phase.id === 'load-verify' && phase.action === 'load-verify'));
    const into = workflow.transitions.find(item => item.to === 'load-verify');
    assert.deepEqual([into.from, into.when.decision], ['verify', 'load-test']);
    assert.equal(into.when.field, 'verdict'); assert.equal(into.when.equals, 'passed');
    assert.deepEqual(workflow.transitions.filter(item => item.from === 'load-verify').map(item => item.to), ['verified']);
    const metrics = definition.business.artifactTypes.find(item => item.id === 'metrics');
    assert.ok(metrics.consumers.includes('qa'));
    assert.ok(definition.business.initialization.recommendedArtifacts.includes('metrics'));
    assert.ok(definition.business.artifactTypes.find(item => item.id === 'test-environment').schema.properties.limits);
    // Release phases still need the approval gate; the new phase adds no deployment path.
    assert.deepEqual(workflow.transitions.filter(item => item.to === 'deploy').map(item => item.from), ['prepare-release']);
    assert.equal(definition.business.actions.find(item => item.id === 'deploy').approvalRequired, true);
  }
});
