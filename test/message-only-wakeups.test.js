import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Message-only invariant (FR-020): a bot or the Lead runs only from a claimed delivery of an entry that names it.
const directory = await mkdtemp(join(tmpdir(), 'openbot-message-only-wakeups-'));
const tsc = (root, out, files) => execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', root, '--outDir', out, ...files.map(file => resolve(root, file))], { stdio: 'pipe' });
tsc('deploy/openbot/product', directory, ['monitored-changes.ts', 'work-strategy.ts', 'workflow-reconcile.ts', 'dispatch-scheduler.ts', 'thread-entries.ts']);
tsc('src', join(directory, 'contract'), ['business.ts', 'schema.ts', 'types.ts', 'readiness.ts', 'blueprint-contract.ts', 'review-contract.ts']);
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await mkdir(join(directory, 'contract'), { recursive: true });
const load = name => import(pathToFileURL(join(directory, name)).href);
const changes = await load('monitored-changes.js');
const strategy = await load('work-strategy.js');
const { dispatchPendingReconciliation } = await load('workflow-reconcile.js');
const { createDispatchScheduler } = await load('dispatch-scheduler.js');
const { contentDigest } = await load('store.js');
test.after(() => rm(directory, { recursive: true, force: true }));

const blueprint = JSON.parse(await readFile('blueprints/software-development/blueprint.json', 'utf8'));
const business = blueprint.business;

/** A SQL router: the first rule whose text the statement contains answers it; anything else fails the test. */
function fake(rules) {
  const log = [];
  const db = { log,
    async unsafe(sql, args = []) {
      log.push({ sql, args });
      for (const [text, answer] of rules) if (sql.includes(text)) return typeof answer === 'function' ? answer(sql, args) : answer;
      throw Error(`Unexpected ${sql.slice(0, 80)}`);
    },
    async begin(callback) { return callback(db); } };
  return db;
}
const ran = (db, text) => db.log.filter(entry => entry.sql.includes(text));

// What a system entry addressed to the Lead writes: the entry row, its recipient row, and one delivery for the Lead only.
const entryRules = (config, lead = 'lead') => [
  ['/*config:read*/', [{ definition: { business: config } }]],
  ['/*lock*/', []],
  ['/*thread:read*/', [{ id: 'thread' }]],
  ['/*entry:replay*/', []],
  ['/*roster:read*/', [{ id: lead, role: 'team-lead' }]],
  ['/*entry:insert*/', []],
  ['/*recipient:insert*/', []],
  ['/*delivery:insert*/', []],
];
const reviewedConfig = { teamLeadRole: 'team-lead', roles: [{ id: 'team-lead' }], messageTypes: [{ id: 'monitored-change' }] };
const assertLeadOnlyEntry = (db, lead = 'lead') => {
  const [entry] = ran(db, '/*entry:insert*/');
  assert.equal(entry.args[3], 'system', 'a system entry');
  assert.deepEqual(ran(db, '/*recipient:insert*/').map(item => [item.args[3], item.args[4], item.args[5]]), [['bot', lead, 'team-lead']]);
  assert.deepEqual(ran(db, '/*delivery:insert*/').map(item => item.args[4]), [lead], 'one delivery, for the Lead');
  return entry;
};

const fileInterest = { assignmentId: 'lead', interestId: 'source-changes', version: 1, kind: 'file', scope: { paths: ['src/'] }, condition: { change: 'any' }, digest: 'a'.repeat(64), registeredBy: 'principal' };
const observation = { projectId: 'project', artifactId: 'source-code', kind: 'file', revision: 'r1', path: 'src/index.ts', change: 'modified', occurredAt: '2026-01-01T10:00:00Z' };
const pending = { projectId: 'project', id: 'c'.repeat(64), artifactId: 'source-code', observation, summary: { kind: 'file' }, principalId: 'principal', attempts: 0 };
const changeDb = ({ chat = [{ channelId: 'channel' }], config = reviewedConfig } = {}) => fake([
  ['to_regclass', [{ ready: true }]],
  ['from bp_monitor_changes\n        where (state=', [pending]],
  ['from bp_monitor_declarations d', [fileInterest]],
  ['select a.id,a.native_bot_id as "botId" from bp_assignments', [{ id: 'lead', botId: 'team-lead' }]],
  ['from bp_project_chats pc', chat],
  ['insert into bp_team_lead_threads', []],
  ['update bp_monitor_changes', []],
  ...entryRules(config),
]);

test('a monitored change reaches the Lead as a system entry and the Lead turn runner is never called', async () => {
  const db = changeDb();
  const delivered = [];
  assert.equal(await changes.dispatchPendingChange({ database: db }, async input => { delivered.push(input); }), true);
  assert.deepEqual(delivered, [], 'no direct Lead run');
  const entry = assertLeadOnlyEntry(db);
  assert.deepEqual(JSON.parse(entry.args[8]), [{ type: 'monitored-change', payload: { changeId: pending.id } }], 'the change origin is kept');
  assert.equal(entry.args[13], pending.id, 'the change id is the idempotency key');
  // Visibility follows the registering principal's chat: the thread keeps the chat channel and the principal as author.
  const [thread] = ran(db, 'insert into bp_team_lead_threads');
  assert.deepEqual([thread.args[2], thread.args[4]], ['channel', 'principal']);
  assert.match(ran(db, 'from bp_project_chats pc')[0].sql, /channel_memberships cm on cm\.channel_id=pc\.native_channel_id and cm\.user_id=\$3/);
  assert.equal(ran(db, 'update bp_monitor_changes').some(item => item.args[2] === 'Held'), false);
});

test('a monitored change whose principal lost the chat writes no entry and is held', async () => {
  const db = changeDb({ chat: [] });
  assert.equal(await changes.dispatchPendingChange({ database: db }, async () => { throw Error('must not deliver'); }), true);
  assert.equal(ran(db, '/*entry:insert*/').length, 0);
  assert.equal(ran(db, 'update bp_monitor_changes').at(-1).args[2], 'Held');
});

test('a blueprint without typed thread messages keeps the direct delivery until it opts in', async () => {
  const db = changeDb({ config: { ...reviewedConfig, messageTypes: [] } });
  const delivered = [];
  await changes.dispatchPendingChange({ database: db }, async input => { delivered.push(input.changeId); });
  assert.deepEqual(delivered, [pending.id]);
  assert.equal(ran(db, '/*entry:insert*/').length, 0);
});

// ---- Strategy review ----------------------------------------------------------------------------------------

const feature = business.workflows.find(item => item.id === 'feature-development');
const roleId = Object.fromEntries(business.roles.map(role => [role.id, `a-${role.id}`]));
const phaseEntry = (phase, state, reasons = []) => {
  const action = business.actions.find(item => item.id === phase.action);
  return { runId: 'run', phase: phase.id, assignmentId: roleId[action.role], role: action.role, action: action.id, environment: strategy.environmentOf(action.id), state, reasons };
};
const facts = () => ({ operational: true, requesterWorks: true, workspaceReady: true, hasApprover: true, rejectedTargets: new Set(), stagingTargetId: undefined,
  roles: new Map(business.roles.map(role => [role.id, { assignmentId: roleId[role.id], revision: 1, ready: true }])),
  artifacts: new Map([['source-code', { revisionId: 'rev', readable: true, payload: {} }]]) });
const snapshot = strategy.checkedSnapshot(business, feature, facts());
const phases = feature.phases.filter(phase => !phase.terminal).map(phase => phaseEntry(phase, ['prepare-release', 'deploy', 'load-verify'].includes(phase.id) ? 'Held' : 'Eligible',
  ['prepare-release', 'deploy', 'load-verify'].includes(phase.id) ? [{ code: 'route-excludes-deployment', message: 'x' }] : []));
const strategyHead = { revision: 3, runId: 'run', successorOfRunId: null, planDigest: 'a'.repeat(64), origin: 'lead', route: 'sandbox', rationale: 'r', blockers: [],
  verification: { measures: ['m'] }, phases, checked: { ...snapshot, workspaceReady: false }, checkedDigest: contentDigest({ ...snapshot, workspaceReady: false }), proposalDigest: 'b'.repeat(64) };
const readiness = qaStatus => business.roles.map(role => ({ assignmentId: roleId[role.id], roleKey: role.id, botId: role.agentId, revision: 1, status: role.id === 'qa' ? qaStatus : 'Ready',
  evidence: { checks: role.startupChecks.map(check => ({ id: check.id, passed: true })) } }));
const strategyDb = ({ thread = [{ threadId: 'thread', leadAssignmentId: 'lead' }], config = reviewedConfig, revisedHead } = {}) => {
  let revised = false;
  const db = fake([
    ['h.reviewed_at <= now()', [{ projectId: 'proj', workItemId: 'item' }]],
    ['join bp_work_strategies h', [{ revision: 3 }]],
    ['from bp_work_strategies h', () => [revised && revisedHead ? revisedHead : strategyHead]],
    ['r.plan_digest as "planDigest"', [{ workItemId: 'item', requesterId: 'owner', runId: 'run', runState: 'Running', plan: { workflow: feature }, planDigest: 'a'.repeat(64), definition: blueprint }]],
    ['select p.state from bp_work_items w', [{ state: 'Operational' }]],
    ['from bp_assignments a left join bp_readiness', readiness('Blocked')],
    ['from bp_project_vms', [{ state: 'Ready' }]],
    ['from bp_artifacts a join bp_artifact_revisions r', [['source-code', {}]].map(([type, payload]) => ({ type, revisionId: 'rev', payload, readable: true, digest: contentDigest(payload) }))],
    ["'approve'=any", [{ found: true }]],
    ['from bp_release_proposals p', []],
    ['select 1 from bp_work_items where', [{ '?column?': 1 }]],
    ['select current_revision as current', [{ current: 3 }]],
    ['proposal_digest as "proposalDigest"', []],
    ['select s.origin,s.route', []],
    ['from bp_phase_activity_receipts x', []],
    ['from bp_release_effects', []],
    ['from bp_team_lead_thread_work w', thread],
    ...entryRules(config),
    ['insert into bp_work_strategy_revisions', () => { revised = true; return []; }],
    ['update bp_work_strategies set current_revision', [{ work_item_id: 'item' }]],
    ['insert into', []], ['update', []], ['select', []],
  ]);
  return db;
};

test('a strategy review posts one system entry to the Lead, never runs it, and still only narrows eligibility', async () => {
  const revisedHead = { ...strategyHead, revision: 4, origin: 'system', rationale: 'Access, readiness or the release target changed.', blockers: ['verify: The qa worker is not Ready'] };
  const db = strategyDb({ revisedHead });
  assert.equal(await strategy.dispatchStrategyReview({ database: db }), true);
  assertLeadOnlyEntry(db);
  const [revision] = ran(db, 'insert into bp_work_strategy_revisions');
  assert.equal(revision.args[7], 'system');
  assert.equal(JSON.parse(revision.args[12]).filter(item => item.state === 'Eligible').every(item => phases.find(old => old.phase === item.phase).state === 'Eligible'), true,
    'nothing became eligible');
  // The notice is addressed through the thread linked to the work item
  assert.deepEqual(ran(db, 'from bp_team_lead_thread_work w')[0].args, ['proj', 'item']);
});

test('a strategy review without a linked thread or typed thread messages writes no entry', async () => {
  const revisedHead = { ...strategyHead, revision: 4, origin: 'system', blockers: ['verify: x'] };
  const noThread = strategyDb({ revisedHead, thread: [] });
  assert.equal(await strategy.dispatchStrategyReview({ database: noThread }), true);
  assert.equal(ran(noThread, '/*entry:insert*/').length, 0);
  const legacy = strategyDb({ revisedHead, config: { ...reviewedConfig, messageTypes: [] } });
  assert.equal(await strategy.dispatchStrategyReview({ database: legacy }), true);
  assert.equal(ran(legacy, '/*entry:insert*/').length, 0);
});

// ---- Reconciliation -----------------------------------------------------------------------------------------

test('an unreviewed run is reconciled by asking the engine, and writes neither entry nor delivery', async t => {
  const saved = { url: process.env.WORKFLOW_ENGINE_URL, token: process.env.WORKFLOW_ENGINE_TOKEN, fetch: globalThis.fetch };
  process.env.WORKFLOW_ENGINE_URL = 'http://engine.internal';
  process.env.WORKFLOW_ENGINE_TOKEN = 'x'.repeat(32);
  const calls = [];
  globalThis.fetch = async url => { calls.push(new URL(url).pathname); return { ok: true, json: async () => ({ accepted: true }) }; };
  t.after(() => {
    globalThis.fetch = saved.fetch;
    for (const [name, value] of [['WORKFLOW_ENGINE_URL', saved.url], ['WORKFLOW_ENGINE_TOKEN', saved.token]]) value === undefined ? delete process.env[name] : process.env[name] = value;
  });
  const db = fake([
    ['from bp_reconciliation_intents i', [{ projectId: 'project', runId: 'run', occurrenceId: 'o', conflictId: 'k', installationId: 'i' }]],
    ['update bp_reconciliation_intents', []],
  ]);
  assert.equal(await dispatchPendingReconciliation({ database: db }), true);
  assert.deepEqual(calls, ['/reconcile']);
  assert.equal(db.log.some(item => /insert into/i.test(item.sql)), false, 'an unreviewed run writes neither entry nor delivery');
});

async function withEngine(t) {
  const saved = { url: process.env.WORKFLOW_ENGINE_URL, token: process.env.WORKFLOW_ENGINE_TOKEN, fetch: globalThis.fetch };
  process.env.WORKFLOW_ENGINE_URL = 'http://engine.internal';
  process.env.WORKFLOW_ENGINE_TOKEN = 'x'.repeat(32);
  const calls = [];
  globalThis.fetch = async url => { calls.push(new URL(url).pathname); return { ok: true, json: async () => ({ accepted: true }) }; };
  t.after(() => {
    globalThis.fetch = saved.fetch;
    for (const [name, value] of [['WORKFLOW_ENGINE_URL', saved.url], ['WORKFLOW_ENGINE_TOKEN', saved.token]]) value === undefined ? delete process.env[name] : process.env[name] = value;
  });
  return calls;
}
const intent = (extra = {}) => ({ projectId: 'project', runId: 'run', occurrenceId: 'o', conflictId: 'k', installationId: 'i', state: 'Pending', reviewed: true, workItemId: 'item', ...extra });
const reconcileDb = ({ row, thread = [{ threadId: 'thread', leadAssignmentId: 'lead' }], config = reviewedConfig }) => fake([
  ['from bp_reconciliation_intents i', [row]],
  ['from bp_team_lead_thread_work w', thread],
  ...entryRules(config),
  ['update bp_reconciliation_intents', []],
]);

test('a reviewed run is first announced to the Lead in the thread and the engine is not asked', async t => {
  const calls = await withEngine(t);
  const db = reconcileDb({ row: intent() });
  assert.equal(await dispatchPendingReconciliation({ database: db }), true);
  assert.deepEqual(calls, [], 'no wake-up reaches the engine');
  assertLeadOnlyEntry(db);
  const [update] = ran(db, 'update bp_reconciliation_intents');
  assert.match(update.sql, /state='Notified'/);
  assert.deepEqual(update.args.slice(0, 5), ['project', 'run', 'o', 'k', 'thread']);
});

test('the engine is asked about a reviewed run only once the Lead has claimed the notice delivery', async t => {
  const calls = await withEngine(t);
  const db = reconcileDb({ row: intent({ state: 'Notified' }) });
  assert.equal(await dispatchPendingReconciliation({ database: db }), true);
  const [select] = ran(db, 'from bp_reconciliation_intents i');
  assert.match(select.sql, /i\.state='Notified' and exists \(select 1 from bp_thread_deliveries d/);
  assert.match(select.sql, /d\.state in \('Running','Answered'\)/);
  assert.deepEqual(calls, ['/reconcile']);
  assert.equal(ran(db, '/*entry:insert*/').length, 0, 'no second notice');
  assert.match(ran(db, 'update bp_reconciliation_intents')[0].sql, /state='Sent'/);
});

test('a reviewed run with no thread to tell writes nothing, asks nothing and backs off', async t => {
  const calls = await withEngine(t);
  const db = reconcileDb({ row: intent(), thread: [] });
  await assert.rejects(dispatchPendingReconciliation({ database: db }), error => error.code === 'reconciliation_notice_unavailable');
  assert.deepEqual(calls, []);
  assert.equal(ran(db, '/*entry:insert*/').length, 0);
  assert.match(ran(db, 'update bp_reconciliation_intents')[0].sql, /failures=failures\+1/);
});

// ---- Scheduler ----------------------------------------------------------------------------------------------

test('a scheduler tick runs a bot only through the claimed-delivery callbacks and never delivers a change itself', async () => {
  const db = { async unsafe() { return []; }, async begin(callback) { return callback(db); } };
  const runs = [];
  const scheduler = createDispatchScheduler({ database: db }, {
    dispatchLeadTurn: async () => { runs.push('lead-delivery'); return false; },
    dispatchThreadBot: async () => { runs.push('thread-delivery'); return false; },
    deliverChange: async () => { runs.push('direct-change'); },
    onError: () => {},
  });
  assert.equal(await scheduler.tick(), 0);
  assert.deepEqual(runs, ['lead-delivery', 'thread-delivery']);
  await scheduler.stop();
});

// Sites whose code runs inside the workflow engine, the Lead's turn or Temporal, where a unit test cannot call them without the
// service around them. These read the source and assert that the guard is present and comes before the wake-up.
const source = async path => readFile(path, 'utf8');

test('a reviewed phase starts only from an assignment delivery (workflow-engine.ts and phase-activity.ts)', async () => {
  const activity = await source('deploy/openbot/product/phase-activity.ts');
  // Every reviewed phase start resolves its delivery first, and an unreviewed plan keeps the old path
  assert.match(activity, /row\.plan\.reviewed \? await requirePhaseDelivery\(tx, request, row\.assignmentId, business\) : undefined/);
  const action = await source('deploy/openbot/product/native-action.ts');
  assert.match(action, /await requirePhaseDelivery\(transaction,/);
  // The engine only posts an intent for Temporal; it never runs a specialist itself
  const engine = await source('deploy/openbot/product/workflow-engine.ts');
  assert.doesNotMatch(engine, /runTurn|createPhaseExecutor|agent\.runAgent/);
});

test('the specialist is reached by a message while the Lead has a delivery (team-intake/install.ts)', async () => {
  const install = await source('deploy/openbot/team-intake/install.ts');
  const withDelivery = install.indexOf('...(delivery ? [sendMessageTool(');
  const inline = install.indexOf('{ definition: { name: "project_ask_specialist"');
  assert.ok(withDelivery > 0 && inline > withDelivery, 'the send tool is offered for a delivery and the inline ask only in the other branch');
  assert.equal(install.split('name: "project_ask_specialist"').length - 1, 1, 'one definition of the inline tool');
  // Every send goes through the claimed-delivery path
  assert.match(install.slice(withDelivery, withDelivery + 900), /sendThreadBotMessage\(tx, currentActor, delivery,/);
});

test('a reviewed Temporal run waits for an assignment signal before every phase (workflows.ts)', async () => {
  const workflow = await source('deploy/workflow/src/workflows.ts');
  const guard = workflow.indexOf('if (input.reviewed && !assignments.has(state.occurrence))');
  const wait = workflow.indexOf('await condition(() => assignments.has(state.occurrence))');
  const request = workflow.indexOf('const request: PhaseRequest');
  assert.ok(guard > 0 && wait > guard && request > wait, 'the wait precedes the phase request');
  assert.match(workflow, /export const assignPhase = defineSignal/);
});
