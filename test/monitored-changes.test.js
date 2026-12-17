import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-monitored-changes-test-'));
const tsc = (root, out, files) => execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', root, '--outDir', out, ...files.map(file => resolve(root, file))], { stdio: 'pipe' });
tsc('deploy/openbot/product', directory, ['monitored-changes.ts', 'monitor-sources.ts', 'chat-events.ts', 'dispatch-scheduler.ts', 'native-workflow-tool.ts', 'workflow-routing.ts', 'delegation-guard.ts']);
// The server image installs the shared contract under product/contract.
tsc('src', join(directory, 'contract'), ['blueprint-contract.ts', 'review-contract.ts', 'business.ts', 'schema.ts', 'types.ts', 'readiness.ts']);
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
await mkdir(join(directory, 'contract'), { recursive: true });
const load = name => import(pathToFileURL(join(directory, name)).href);
const changes = await load('monitored-changes.js');
const sources = await load('monitor-sources.js');
const { publishLeadNotice } = await load('chat-events.js');
const { createDispatchScheduler } = await load('dispatch-scheduler.js');
const { callNativeWorkflowTool } = await load('native-workflow-tool.js');
const { saveWorkflowSelection } = await load('workflow-routing.js');
const { guardProjectDelegation } = await load('delegation-guard.js');
test.after(() => rm(directory, { recursive: true, force: true }));
const schema = JSON.parse(await readFile('schemas/blueprint.schema.json', 'utf8'));
const blueprint = JSON.parse(await readFile('blueprints/software-development/blueprint.json', 'utf8'));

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
const actor = { id: 'principal', role: 'user' };
const fileInterest = { assignmentId: 'lead', interestId: 'source-changes', version: 1, kind: 'file', scope: { paths: ['src/'] }, condition: { change: 'any' }, digest: 'a'.repeat(64), registeredBy: 'principal' };
const file = (change = {}) => ({ projectId: 'project', artifactId: 'source-code', kind: 'file', revision: 'r1', path: 'src/index.ts', change: 'modified', occurredAt: '2026-01-01T10:00:00Z', ...change });

test('migration 036 is additive and keeps declarations, receipts and request links immutable', async () => {
  const sql = await readFile(resolve('deploy/openbot/product/migrations/036-monitored-changes.sql'), 'utf8');
  for (const table of ['bp_monitor_sets', 'bp_monitor_declarations', 'bp_monitor_changes', 'bp_monitor_change_requests']) assert.match(sql, new RegExp(`create table if not exists ${table}`));
  assert.ok(!/\b(drop table|delete from|truncate|alter table (?!if)|drop column)/i.test(sql));
  assert.match(sql, /unique \(project_id, source_artifact_id, occurrence_key\)/);
  assert.match(sql, /registered_by text not null references users\(id\)/);
  assert.match(sql, /bp_preserve_monitor_declaration/);
  assert.match(sql, /bp_preserve_monitor_change/);
  assert.match(sql, /state in \('Pending', 'Evaluating', 'Dismissed', 'Held', 'Accepted', 'Suspended'\)/);
  assert.match(sql, /foreign key \(project_id, request_id\) references bp_lead_requests/);
});

test('interests qualify only matching scope, condition and threshold transitions', () => {
  const { interestMatches } = changes;
  const observation = file();
  assert.equal(interestMatches(fileInterest, observation), true);
  assert.equal(interestMatches(fileInterest, { ...observation, path: 'docs/readme.md' }), false);
  assert.equal(interestMatches(fileInterest, { ...observation, path: 'src2/index.ts' }), false, 'a prefix match respects directory boundaries');
  assert.equal(interestMatches({ ...fileInterest, scope: { paths: ['.'] } }, { ...observation, path: 'anything/else.ts' }), true);
  assert.equal(interestMatches({ ...fileInterest, condition: { change: 'deleted' } }, observation), false);
  assert.equal(interestMatches({ ...fileInterest, kind: 'queue' }, observation), false);
  const metric = { kind: 'metric', scope: { metric: 'errors' }, condition: { operator: '>=', threshold: 5 } };
  const sample = (value, previousValue, name = 'errors') => ({ kind: 'metric', metric: name, value, previousValue, window: 'w' });
  assert.equal(interestMatches(metric, sample(6, 4)), true);
  assert.equal(interestMatches(metric, sample(7, 6)), false, 'staying above the threshold is not a new transition');
  assert.equal(interestMatches(metric, sample(3, 2)), false);
  assert.equal(interestMatches(metric, sample(6, 4, 'latency')), false);
  assert.equal(interestMatches({ ...metric, condition: { operator: '>', threshold: Number.NaN } }, sample(6, 4)), false);
  const queue = { kind: 'queue', scope: { queue: 'runs' }, condition: { event: 'failed' } };
  assert.equal(interestMatches(queue, { kind: 'queue', queue: 'runs', event: 'failed' }), true);
  assert.equal(interestMatches(queue, { kind: 'queue', queue: 'runs', event: 'passed' }), false);
});

test('signals normalize to stable keys, reject invalid input and skip internal chat records', () => {
  const { normalizeSignal } = sources;
  const first = normalizeSignal(file()), again = normalizeSignal(file({ occurredAt: '2026-01-01T10:00:09Z' }));
  assert.equal(first.occurrenceKey, again.occurrenceKey, 'a delayed redelivery of one file revision keeps its key');
  assert.notEqual(first.occurrenceKey, normalizeSignal(file({ revision: 'r2' })).occurrenceKey);
  assert.equal(normalizeSignal(file({ eventId: 'evt-1', revision: 'r9' })).occurrenceKey, normalizeSignal(file({ eventId: 'evt-1' })).occurrenceKey);
  assert.ok(first.occurrenceKey.length <= 200);
  const metric = (change = {}) => ({ projectId: 'project', artifactId: 'metrics', kind: 'metric', metric: 'errors', value: 6, previousValue: 4, occurredAt: '2026-01-01T10:01:00Z', ...change });
  assert.equal(normalizeSignal(metric()).occurrenceKey, normalizeSignal(metric({ occurredAt: '2026-01-01T10:04:59Z' })).occurrenceKey, 'one evaluation window, one key');
  assert.notEqual(normalizeSignal(metric()).occurrenceKey, normalizeSignal(metric({ occurredAt: '2026-01-01T10:06:00Z' })).occurrenceKey);
  const queue = (change = {}) => ({ projectId: 'project', artifactId: 'ci-cd', kind: 'queue', queue: 'runs', event: 'failed', messageId: 'm-1', occurredAt: '2026-01-01T10:00:00Z', ...change });
  assert.equal(normalizeSignal(queue()).occurrenceKey, normalizeSignal(queue({ occurredAt: '2026-01-01T11:00:00Z' })).occurrenceKey);
  for (const origin of ['internal-notice', 'bot-reply', 'assignment-projection']) assert.deepEqual(normalizeSignal(queue({ origin })), { skipped: 'internal' });
  assert.deepEqual(normalizeSignal(queue({ messageId: 'lead-request:abc' })), { skipped: 'internal' });
  for (const bad of [file({ path: '../secret' }), file({ path: '/etc/passwd' }), file({ path: 'a\\b' }), file({ path: 'a//b' }), file({ path: 'a\0b' }), file({ change: 'renamed' }), file({ occurredAt: 'yesterday' }),
    file({ revision: '' }), file({ kind: 'webhook' }), metric({ previousValue: undefined }), metric({ value: Number.NaN }), metric({ windowSeconds: 5 }), queue({ messageId: '' }), queue({ origin: 'other' }), null]) {
    assert.throws(() => normalizeSignal(bad), error => error.status === 422 && error.code === 'invalid_signal', JSON.stringify(bad));
  }
});

function ingestDb({ state = 'Operational', source = [{ typeKey: 'source-code' }], declarations = [fileInterest] } = {}) {
  const receipts = new Map();
  return Object.assign(fake([
    ['from bp_monitor_declarations d', declarations],
    ['join bp_memberships', [{ id: 'project', state, permissions: ['read', 'work'] }]],
    ['select type_key as "typeKey" from bp_artifacts', source],
    ['insert into bp_monitor_changes', (_sql, args) => {
      if (receipts.has(args[1])) return [];
      receipts.set(args[1], args); return [{ id: args[1], state: 'Pending', inserted: true }];
    }],
    ['select state from bp_monitor_changes', () => [{ state: 'Pending' }]],
  ]), { receipts });
}

test('a qualifying signal records one receipt and a redelivery merges into it', async () => {
  const db = ingestDb();
  const module = { database: db };
  const first = await sources.ingestSignal(module, actor, file());
  assert.equal(first.accepted, true, JSON.stringify(first));
  assert.equal(first.created, true);
  const [args] = [...db.receipts.values()];
  assert.deepEqual([args[0], args[2], args[3]], ['project', 'source-code', 'file']);
  assert.equal(args[9], 'principal', 'the receipt carries the registering principal whose access authorizes evaluation');
  assert.deepEqual(JSON.parse(args[8]), [{ assignmentId: 'lead', interestId: 'source-changes', version: 1, digest: 'a'.repeat(64) }]);
  const summary = JSON.parse(args[7]);
  assert.equal(summary.artifactType, 'source-code');
  const [replay, concurrent] = await Promise.all([sources.ingestSignal(module, actor, file({ occurredAt: '2026-01-01T10:00:30Z' })), sources.ingestSignal(module, actor, file())]);
  assert.deepEqual([replay.accepted, replay.created, concurrent.created], [true, false, false]);
  assert.equal(db.receipts.size, 1, 'dedup on project, source and occurrence');
});

test('idle, unmatched, inaccessible, archived and internal input record nothing', async () => {
  const outcomes = [];
  for (const [label, db, signal] of [
    ['unmatched path', ingestDb(), file({ path: 'docs/readme.md' })],
    ['no declarations (idle project)', ingestDb({ declarations: [] }), file()],
    ['unreadable or unsupplied source', ingestDb({ source: [] }), file()],
    ['archived project', ingestDb({ state: 'Archived' }), file()],
    ['initializing project', ingestDb({ state: 'Initializing' }), file()],
    ['internal notice', ingestDb(), { projectId: 'project', artifactId: 'ci-cd', kind: 'queue', queue: 'runs', event: 'failed', messageId: 'lead-request:1', occurredAt: '2026-01-01T10:00:00Z' }],
  ]) {
    const outcome = await sources.ingestSignal({ database: db }, actor, signal);
    outcomes.push([label, outcome.accepted, db.receipts.size]);
  }
  assert.deepEqual(outcomes.map(([label, accepted, receipts]) => [label, accepted, receipts]), [
    ['unmatched path', false, 0], ['no declarations (idle project)', false, 0], ['unreadable or unsupplied source', false, 0],
    ['archived project', false, 0], ['initializing project', false, 0], ['internal notice', false, 0]]);
  // A non-member reporter is refused outright.
  const outsider = fake([['join bp_memberships', []]]);
  await assert.rejects(sources.ingestSignal({ database: outsider }, actor, file()), error => error.status === 404);
});

test('declaration matching rechecks current authority in the query itself', () => {
  const db = ingestDb();
  return changes.matchingDeclarations(db, 'project', 'source-code', file()).then(() => {
    const { sql } = ran(db, 'from bp_monitor_declarations d')[0];
    for (const predicate of ["p.state='Operational'", "'read'=any(m.permissions) and 'work'=any(m.permissions)", 'd.registered_by=any(a.allowed_user_ids)', "a.status='supplied'",
      "d.status='Active'", 'max(latest.version)', 'm.user_id=d.registered_by']) assert.ok(sql.includes(predicate), predicate);
  });
});

function dispatchDb({ ready = true, row, matches = [fileInterest], lead = [{ id: 'lead', botId: 'team-lead' }] } = {}) {
  return fake([
    ['to_regclass', [{ ready }]],
    ['/*config:read*/', []],
    ['from bp_monitor_changes\n        where (state=', row ? [row] : []],
    ['from bp_monitor_declarations d', matches],
    ['select a.id,a.native_bot_id as "botId" from bp_assignments', lead],
    ['update bp_monitor_changes', []],
  ]);
}
const pending = (extra = {}) => ({ projectId: 'project', id: 'c'.repeat(64), artifactId: 'source-code', observation: file(), summary: { kind: 'file' }, principalId: 'principal', attempts: 0, ...extra });

test('event evaluation is off without a delivery and until request admission exists', async () => {
  const db = dispatchDb({ row: pending() });
  assert.equal(await changes.dispatchPendingChange({ database: db }), false);
  assert.equal(db.log.length, 0, 'no delivery configured: nothing is read or changed');
  const notReady = dispatchDb({ ready: false, row: pending() });
  assert.equal(await changes.dispatchPendingChange({ database: notReady }, async () => { throw Error('must not deliver'); }), false);
  assert.equal(ran(notReady, 'update bp_monitor_changes').length, 0);
});

test('a pending receipt is handed to the Team Lead once and a failed delivery backs off', async () => {
  const delivered = [];
  const db = dispatchDb({ row: pending() });
  assert.equal(await changes.dispatchPendingChange({ database: db }, async input => { delivered.push(input); }), true);
  assert.deepEqual(delivered, [{ projectId: 'project', changeId: 'c'.repeat(64), leadAssignmentId: 'lead', leadBotId: 'team-lead', principalId: 'principal', summary: { kind: 'file' } }]);
  const [evaluating] = ran(db, "set state='Evaluating'");
  assert.match(evaluating.sql, /evaluation_lease_until=now\(\)\+interval '5 minutes'/);
  const failing = dispatchDb({ row: pending() });
  await assert.rejects(changes.dispatchPendingChange({ database: failing }, async () => { throw Error('lead unavailable'); }), /lead unavailable/);
  const backoff = ran(failing, "interval '30 seconds'");
  assert.equal(backoff.length, 1);
  assert.match(backoff[0].sql, /case when state='Evaluating' then 'Pending'/);
});

test('a retry rechecks authority and fails closed when the registering principal lost access', async () => {
  const delivered = [];
  const lost = dispatchDb({ row: pending(), matches: [] });
  assert.equal(await changes.dispatchPendingChange({ database: lost }, async input => { delivered.push(input); }), true);
  assert.deepEqual(delivered, []);
  const [suspended] = ran(lost, 'update bp_monitor_changes');
  assert.equal(suspended.args[2], 'Suspended');
  // Another principal's current declaration can still authorize the same change.
  const other = dispatchDb({ row: pending(), matches: [{ ...fileInterest, registeredBy: 'other' }] });
  await changes.dispatchPendingChange({ database: other }, async input => { delivered.push(input); });
  assert.equal(delivered[0].principalId, 'other');
  // Repeated failed deliveries are held rather than retried forever.
  const exhausted = dispatchDb({ row: pending({ attempts: 10 }) });
  await changes.dispatchPendingChange({ database: exhausted }, async () => { throw Error('must not deliver'); });
  assert.equal(ran(exhausted, 'update bp_monitor_changes')[0].args[2], 'Held');
  const noLead = dispatchDb({ row: pending(), lead: [] });
  await changes.dispatchPendingChange({ database: noLead }, async () => { throw Error('must not deliver'); });
  assert.equal(ran(noLead, 'update bp_monitor_changes')[0].args[2], 'Held');
});

test('the scheduler publishes notices first and evaluates changes last, only when delivery is configured', async t => {
  const saved = { url: process.env.WORKFLOW_ENGINE_URL, token: process.env.WORKFLOW_ENGINE_TOKEN };
  process.env.WORKFLOW_ENGINE_URL = 'http://workflow.invalid';
  process.env.WORKFLOW_ENGINE_TOKEN = 'x'.repeat(32);
  t.after(() => { for (const [key, value] of [['WORKFLOW_ENGINE_URL', saved.url], ['WORKFLOW_ENGINE_TOKEN', saved.token]]) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const order = [];
  const db = fake([["state='Held' and trigger_kind<>'legacy' and notice_next_attempt_at", () => { order.push('notice'); return []; }],
    ['to_regclass', () => { order.push('change'); return [{ ready: true }]; }], ['', () => { order.push('other'); return []; }]]);
  const module = { database: db };
  await createDispatchScheduler(module, {}).tick();
  assert.equal(order.includes('change'), false, 'no delivery, no event evaluation');
  assert.equal(order[0], 'notice');
  order.length = 0;
  await createDispatchScheduler(module, { deliverChange: async () => {} }).tick();
  assert.equal(order[0], 'notice');
  assert.ok(order.indexOf('change') >= 4, `event evaluation follows request notices and the decision, reconciliation and workflow intents: ${order}`);
  // A notice that cannot publish does not stop other intents, and is reported.
  const errors = [];
  const failing = fake([["state='Held' and trigger_kind<>'legacy' and notice_next_attempt_at", () => { throw Error('publication failed'); }], ['', () => []]]);
  await createDispatchScheduler({ database: failing }, { onError: error => errors.push(error.message) }).tick();
  assert.deepEqual(errors, ['publication failed']);

  const failedRefresh = fake([['from bp_work_dependencies d', () => { throw Error('dependency refresh failed'); }], ['', () => []]]);
  let threadChecked = false;
  await createDispatchScheduler({ database: failedRefresh }, {
    onError: error => errors.push(error.message),
    dispatchLeadTurn: async () => { threadChecked = true; return false; },
  }).tick();
  assert.equal(threadChecked, true, 'a dependency refresh failure leaves the thread queue eligible');
  assert.deepEqual(errors, ['publication failed', 'dependency refresh failed']);
});

const lead = { assignmentId: 'lead', botId: 'team-lead' };
const decisionDb = (state = 'Evaluating', principalId = 'principal', { leadFound = true, matches = [fileInterest] } = {}) => fake([
  ['select a.id from bp_assignments a', leadFound ? [{ id: 'lead' }] : []],
  ['from bp_monitor_changes where project_id=$1 and id=$2 for update', [{ state, principalId, artifactId: 'source-code', observation: file() }]],
  ['from bp_monitor_declarations d', matches],
  ['update bp_monitor_changes', []],
  ['insert into bp_monitor_change_requests', []],
]);
const decision = (overrides = {}) => ({ projectId: 'project', changeId: 'c'.repeat(64), actorId: 'principal', lead, decision: 'dismiss', reason: 'Not warranted', ...overrides });

test('dismiss and hold persist for the signed Lead and the receipt principal only', async () => {
  const db = decisionDb();
  assert.deepEqual(await changes.decideChange(db, decision()), { changeId: 'c'.repeat(64), state: 'Dismissed' });
  assert.equal(ran(db, 'update bp_monitor_changes')[0].args[2], 'Dismissed');
  assert.equal((await changes.decideChange(decisionDb(), decision({ decision: 'hold', reason: 'Wait for the release' }))).state, 'Held');
  // Repeating a settled decision is a no-op; a different one is refused.
  const settled = decisionDb('Dismissed');
  assert.equal((await changes.decideChange(settled, decision())).state, 'Dismissed');
  assert.equal(ran(settled, 'update bp_monitor_changes').length, 0);
  await assert.rejects(changes.decideChange(decisionDb('Dismissed'), decision({ decision: 'hold' })), error => error.code === 'change_unavailable');
  await assert.rejects(changes.decideChange(decisionDb('Pending'), decision()), error => error.code === 'change_unavailable');
  await assert.rejects(changes.decideChange(decisionDb('Evaluating', 'someone-else'), decision()), error => error.code === 'change_unavailable');
  await assert.rejects(changes.decideChange(decisionDb('Evaluating', 'principal', { leadFound: false }), decision()), error => error.status === 403);
  for (const bad of [{ decision: 'request' }, { reason: ' ' }, { reason: 'x'.repeat(2001) }]) {
    await assert.rejects(changes.decideChange(decisionDb(), decision(bad)), error => error.code === 'invalid_interests');
  }
});

test('accepting a change links each distinct request and rechecks the current authorized interest', async () => {
  const db = decisionDb();
  await changes.acceptChange(db, { projectId: 'project', changeId: 'c'.repeat(64), actorId: 'principal', lead, requestId: 'request-1' });
  assert.deepEqual(ran(db, 'insert into bp_monitor_change_requests')[0].args, ['project', 'c'.repeat(64), 'request-1']);
  // An already accepted change can carry another distinct request.
  await changes.acceptChange(decisionDb('Accepted'), { projectId: 'project', changeId: 'c'.repeat(64), actorId: 'principal', lead, requestId: 'request-2' });
  for (const [label, db2] of [['dismissed', decisionDb('Dismissed')], ['held', decisionDb('Held')], ['other principal', decisionDb('Evaluating', 'someone-else')],
    ['interest gone', decisionDb('Evaluating', 'principal', { matches: [] })], ['interest owned by another principal', decisionDb('Evaluating', 'principal', { matches: [{ ...fileInterest, registeredBy: 'other' }] })],
    ['not the Lead', decisionDb('Evaluating', 'principal', { leadFound: false })]]) {
    await assert.rejects(changes.acceptChange(db2, { projectId: 'project', changeId: 'c'.repeat(64), actorId: 'principal', lead, requestId: 'r' }), () => true, label);
    assert.equal(ran(db2, 'insert into bp_monitor_change_requests').length, 0, label);
  }
});

function declareModule({ assignmentRole = 'engineer', sourceReadable = true, current = 0, stored = [] } = {}) {
  const inserts = [];
  const db = fake([
    ['join bp_memberships', [{ id: 'project', state: 'Operational', blueprintKey: blueprint.id, blueprintVersion: blueprint.version, permissions: ['read', 'manage'] }]],
    ['pg_advisory_xact_lock', []],
    ['select role_key as "roleKey" from bp_assignments', [{ roleKey: assignmentRole }]],
    ['select id from bp_artifacts', sourceReadable ? [{ id: 'source-code' }] : []],
    ['select max(version) as version from bp_monitor_sets', [{ version: current }]],
    ['select declaration_digest as digest', stored],
    ['update bp_monitor_declarations set status', []],
    ['insert into bp_monitor_sets', (_sql, args) => { inserts.push(['set', args]); return []; }],
    ['insert into bp_monitor_declarations', (_sql, args) => { inserts.push(['declaration', args]); return []; }],
  ]);
  return { db, inserts, module: { database: db, schema, async definitionFor() { return blueprint; } } };
}
const engineerInterest = { id: 'build-changes', description: 'Source changed.', source: { kind: 'file', artifactType: 'source-code' }, scope: { paths: ['src/'] }, condition: { change: 'modified' } };

test('a project-level change registers a new version under the registering principal', async () => {
  const { module, inserts, db } = declareModule();
  const result = await changes.declareInterests(module, { id: 'manager', role: 'user' }, 'project', { assignmentId: 'engineer-assignment', expectedVersion: 0, items: [engineerInterest] });
  assert.deepEqual(result, { assignmentId: 'engineer-assignment', version: 1, changed: true });
  assert.deepEqual(inserts[0][1].slice(2), [1, 'project', 'manager']);
  assert.equal(inserts[1][1][2], 'build-changes');
  assert.equal(inserts[1][1].at(-1), 'manager');
  assert.equal(ran(db, 'update bp_monitor_declarations set status').length, 1, 'the previous version is retired');
  // An explicit empty set is a valid declaration.
  const empty = declareModule({ current: 1 });
  assert.equal((await changes.declareInterests(empty.module, { id: 'manager', role: 'user' }, 'project', { assignmentId: 'a', expectedVersion: 1, items: [] })).version, 2);
});

test('invalid, unauthorized, unreadable or stale declarations are refused without writes', async () => {
  const refuse = async (setup, input, code) => {
    const { module, inserts } = declareModule(setup);
    await assert.rejects(changes.declareInterests(module, { id: 'manager', role: 'user' }, 'project', { assignmentId: 'a', expectedVersion: 0, items: [engineerInterest], ...input }), error => error.code === code, code);
    assert.equal(inserts.length, 0);
  };
  await refuse({ sourceReadable: false }, {}, 'interest_source_unavailable');
  await refuse({ assignmentRole: 'qa' }, { items: [{ ...engineerInterest, source: { kind: 'file', artifactType: 'ci-cd' } }] }, 'invalid_interests');
  await refuse({}, { items: [{ ...engineerInterest, scope: { paths: ['../escape'] } }] }, 'invalid_interests');
  await refuse({}, { items: [{ ...engineerInterest, source: { kind: 'file', artifactType: 'unknown' } }] }, 'invalid_interests');
  await refuse({}, { items: [engineerInterest, engineerInterest] }, 'invalid_interests');
  await refuse({}, { items: [{ ...engineerInterest, extra: true }] }, 'invalid_interests');
  await refuse({}, { expectedVersion: -1 }, 'invalid_interests');
  await refuse({ current: 3 }, { expectedVersion: 1 }, 'interests_changed');
  // Retrying the identical change after it won is a no-op rather than a conflict.
  const digest = changes.declareInterests.length >= 0 && (await (async () => {
    const probe = declareModule();
    await changes.declareInterests(probe.module, { id: 'manager', role: 'user' }, 'project', { assignmentId: 'a', expectedVersion: 0, items: [engineerInterest] });
    return probe.inserts[1][1][8];
  })());
  const retry = declareModule({ current: 1, stored: [{ digest }] });
  assert.deepEqual(await changes.declareInterests(retry.module, { id: 'manager', role: 'user' }, 'project', { assignmentId: 'a', expectedVersion: 0, items: [engineerInterest] }),
    { assignmentId: 'a', version: 1, changed: false });
  assert.equal(retry.inserts.length, 0);
});

test('blueprint defaults register for each assignment once, including the explicit empty set', async () => {
  const sets = [];
  const db = fake([
    ['select distinct assignment_id', [{ assignmentId: 'seeded' }]],
    ['update bp_monitor_declarations set status', []],
    ['insert into bp_monitor_sets', (_sql, args) => { sets.push(args); return []; }],
    ['insert into bp_monitor_declarations', []],
  ]);
  const assignments = blueprint.business.roles.map(role => ({ id: role.id === 'qa' ? 'seeded' : `assignment-${role.id}`, roleKey: role.id }));
  await changes.seedDefaultInterests(db, 'project', blueprint.business, 'manager', assignments);
  assert.deepEqual(sets.map(args => args[1]).sort(), assignments.filter(assignment => assignment.id !== 'seeded').map(assignment => assignment.id).sort());
  assert.ok(sets.every(args => args[2] === 1 && args[3] === 'blueprint' && args[4] === 'manager'));
  assert.equal(ran(db, 'insert into bp_monitor_declarations').length, blueprint.business.roles.find(role => role.id === 'team-lead').interests.items.length);
  // A definition published before interests were declared registers the explicit empty set.
  const legacy = structuredClone(blueprint.business);
  for (const role of legacy.roles) delete role.interests;
  const old = fake([['select distinct assignment_id', []], ['update bp_monitor_declarations set status', []], ['insert into bp_monitor_sets', []], ['insert into bp_monitor_declarations', []]]);
  await changes.seedDefaultInterests(old, 'project', legacy, 'manager', assignments);
  assert.equal(ran(old, 'insert into bp_monitor_declarations').length, 0);
  assert.equal(ran(old, 'insert into bp_monitor_sets').length, assignments.length);
});

test('worker interests show permitted declarations and expose access issues only to managers', async () => {
  const row = (extra = {}) => ({ assignmentId: 'lead', interestId: 'source-changes', version: 2, kind: 'file', artifactType: 'source-code', scope: { paths: ['.'] },
    condition: { change: 'any' }, origin: 'blueprint', viewerCanRead: true, operational: true, principalAccess: true, sourceSupplied: true, principalCanRead: true, ...extra });
  const db = (rows) => fake([['from bp_monitor_declarations d', rows], ['from bp_monitor_sets where project_id=$1 group by', [{ assignmentId: 'lead', version: 2 }, { assignmentId: 'qa', version: 1 }]]]);
  const rows = [row(), row({ interestId: 'revoked', principalAccess: false }), row({ interestId: 'gone', sourceSupplied: false }), row({ interestId: 'private', principalCanRead: false }),
    row({ interestId: 'hidden', viewerCanRead: false })];
  const manager = (await changes.readWorkerInterests(db(rows), 'manager', 'project', true));
  assert.deepEqual(manager.get('lead').declarations.map(item => item.id), ['source-changes', 'revoked', 'gone', 'private']);
  assert.deepEqual(manager.get('lead').accessIssues, [{ interestId: 'revoked', reason: 'principal-access-lost' }, { interestId: 'gone', reason: 'source-unavailable' }, { interestId: 'private', reason: 'source-restricted' }]);
  assert.equal(manager.get('lead').restricted, 1, 'a restricted source is counted, not described');
  assert.deepEqual(manager.get('qa'), { version: 1, declarations: [], accessIssues: [], restricted: 0 }, 'an explicit empty set is reported');
  const member = await changes.readWorkerInterests(db(rows), 'member', 'project', false);
  assert.deepEqual(member.get('lead').accessIssues, []);
  const archived = await changes.readWorkerInterests(db([row({ operational: false })]), 'manager', 'project', true);
  assert.deepEqual(archived.get('lead').accessIssues, [{ interestId: 'source-changes', reason: 'project-not-operational' }]);
});

test('the request notice names the monitored change by source type without paths or values', async () => {
  const notices = [];
  const db = fake([
    ['for update of lr', [{ state: 'Held', outcome: 'Investigate', reason: 'Source changed', requestedBy: 'principal', triggerKind: 'accepted-change', triggerRef: 'c'.repeat(64), assigneeRole: 'engineer', workChannelId: 'channel' }]],
    ['pc.native_channel_id is not null or c.native_channel_id=$3', [{ channelId: 'channel' }]],
    ['insert into bp_chat_sources', [{ projectId: 'project' }]],
    ['from bp_monitor_changes c', [{ kind: 'file', artifactType: 'source-code', interests: ['source-changes'] }]],
    ['insert into bp_chat_notices', (_sql, args) => { notices.push(args); return []; }],
    ['update bp_lead_requests', []],
  ]);
  assert.equal(await publishLeadNotice(db, 'project', 'request'), 'published');
  const body = JSON.parse(notices[0][4]);
  assert.match(body.text, /Triggered by a file change on source-code that matched a declared interest/);
  assert.deepEqual(body.origin.change, { kind: 'file', artifactType: 'source-code', interests: ['source-changes'] });
  assert.ok(!JSON.stringify(body).includes('src/'));
  // A request whose change receipt is missing stays held.
  const missing = fake([['for update of lr', [{ state: 'Held', outcome: 'o', reason: 'r', requestedBy: 'principal', triggerKind: 'accepted-change', triggerRef: 'x', assigneeRole: 'pm', workChannelId: 'channel' }]], ['pc.native_channel_id is not null or c.native_channel_id=$3', [{ channelId: 'channel' }]],
    ['insert into bp_chat_sources', [{ projectId: 'project' }]], ['from bp_monitor_changes c', []]]);
  assert.equal(await publishLeadNotice(missing, 'project', 'request'), 'held');
});

function toolModule(handler) {
  const database = { async begin(callback) { return callback({ async unsafe(sql, args) {
    if (sql.includes('from intelligence_channel_mappings')) return [{ channelId: 'channel' }];
    if (sql.includes('from group_bot_threads')) return [];
    if (sql.includes('from bp_conversations')) return [{ projectId: 'project', assignmentId: 'lead' }];
    if (sql.includes('from bp_projects')) return [{ id: 'project', state: 'Operational', permissions: ['read', 'work'] }];
    return handler(sql, args);
  } }); } };
  return { database, schema };
}

test('the Lead tool decides a change only for the signed Lead, the receipt principal and a non-delegated turn', async () => {
  const updates = [];
  const module = toolModule((sql, args) => {
    if (sql.includes('select a.id from bp_assignments a')) return [{ id: 'lead' }];
    if (sql.includes('for update')) return [{ state: 'Evaluating', principalId: 'principal', artifactId: 'source-code', observation: file() }];
    if (sql.includes('update bp_monitor_changes')) { updates.push(args); return []; }
    throw Error(`Unexpected ${sql.slice(0, 60)}`);
  });
  const person = { id: 'principal', role: 'user' };
  const run = { actorId: 'principal', botId: 'team-lead', runId: 'run', threadId: 'thread' };
  const call = (change = {}, args = {}, runChange = {}) => callNativeWorkflowTool(module, person, { name: 'project_decide_change', args: { changeId: 'c'.repeat(64), decision: 'dismiss', reason: 'Not needed', ...args },
    botId: 'team-lead', actorId: 'principal', run: { ...run, ...runChange, ...change } });
  const accepted = await call();
  assert.equal(accepted.isError, false);
  assert.deepEqual(JSON.parse(accepted.text), { status: 'recorded', state: 'Dismissed', execution: 'none' });
  assert.equal(updates[0][2], 'Dismissed');
  assert.equal((await call({ initiator: { kind: 'responsibility', id: 'watch' } })).isError, false);
  assert.equal((await call({}, { decision: 'hold', reason: 'Later' })).isError, false);
  const before = updates.length;
  for (const refused of [call({ handoff: { key: 'k', owner: 'o' } }), call({ initiator: { kind: 'memory', id: 'm' } }), call({ initiator: { kind: 'deployment' } }),
    call({}, { decision: 'request' }), call({}, { changeId: 'short' }), call({}, { extra: 1 }), call({}, { reason: 5 }), call({ actorId: 'someone-else' })]) {
    assert.equal((await refused).isError, true);
  }
  assert.equal(updates.length, before, 'refused calls reach no storage');
});

test('a change-driven request goes through the same signed path and rolls back when the change is not the Lead\'s to accept', async () => {
  const saved = [];
  const module = toolModule(() => { throw Error('unexpected'); });
  module.database = { async begin(callback) { return callback({ async unsafe(sql) {
    if (sql.includes('from intelligence_channel_mappings')) return [{ channelId: 'channel' }];
    if (sql.includes('from group_bot_threads')) return [];
    if (sql.includes('from bp_conversations')) return [{ projectId: 'project', assignmentId: 'lead' }];
    if (sql.includes('from bp_projects')) return [{ id: 'project', state: 'Operational', permissions: ['read', 'work'] }];
    if (sql.includes('from bp_assignments a')) return [{ role: 'team-lead', leadRole: 'team-lead' }];
    if (sql.includes("e.records @> '[{\"type\":\"monitored-change\"}]'")) return [];
    throw Error('unexpected');
  } }); } };
  module.store = { async mutate(_actor, projectId, _permission, key, payload) { saved.push({ projectId, key, payload }); return { status: 'saved', notice: 'pending', requestId: 'request' }; } };
  const person = { id: 'principal', role: 'user' };
  const args = { request: 'Investigate the change', interpretation: { workflowId: blueprint.business.workflows[0].id }, changeId: 'c'.repeat(64) };
  const call = (run = {}, extra = {}) => callNativeWorkflowTool(module, person, { name: 'project_prepare_workflow', args: { ...args, ...extra }, botId: 'team-lead', actorId: 'principal',
    run: { actorId: 'principal', botId: 'team-lead', runId: 'run', threadId: 'thread', ...run } });
  assert.equal((await call({ initiator: { kind: 'responsibility', id: 'watch' } })).isError, false);
  assert.deepEqual(saved[0].payload.change, { id: 'c'.repeat(64) });
  assert.notEqual(saved[0].key, 'native-workflow:' + 'x', 'the idempotency key covers the change');
  for (const refused of [call({ initiator: { kind: 'memory', id: 'm' } }), call({ handoff: { key: 'k', owner: 'o' } }), call({}, { changeId: 'nope' }),
    // Without a change, a non-person turn still cannot start work.
    callNativeWorkflowTool(module, person, { name: 'project_prepare_workflow', args: { request: 'x', interpretation: args.interpretation }, botId: 'team-lead', actorId: 'principal',
      run: { actorId: 'principal', botId: 'team-lead', runId: 'run', threadId: 'thread', initiator: { kind: 'responsibility', id: 'watch' } } })]) {
    assert.equal((await refused).isError, true);
  }
  assert.equal(saved.length, 1);
});

test('saving a plan for a change records the accepted-change trigger and links it in the same transaction', async () => {
  const requests = [], links = [];
  const transaction = { async unsafe(sql, values) {
    if (sql.includes('insert into bp_lead_requests')) { requests.push(values); return [{ id: values[1] }]; }
    if (sql.includes('insert into bp_lead_request_phases')) return [];
    if (sql.includes('insert into bp_chat_sources')) return [{ projectId: 'project' }];
    if (sql.includes('join bp_work_items w on w.project_id=a.project_id')) return [{ id: 'lead' }];
    if (sql.includes('select a.id from bp_assignments a')) return [{ id: 'lead' }];
    if (sql.includes('for update of lr')) return [{ state: 'Held', outcome: 'o', reason: 'r', requestedBy: 'principal', triggerKind: 'accepted-change', triggerRef: 'c'.repeat(64), assigneeRole: 'pm', workChannelId: 'channel' }];
    if (sql.includes('from bp_monitor_changes where project_id=$1 and id=$2 for update')) return [{ state: 'Evaluating', principalId: 'principal', artifactId: 'source-code', observation: file() }];
    if (sql.includes('from bp_monitor_declarations d')) return [fileInterest];
    if (sql.includes('insert into bp_monitor_change_requests')) { links.push(values); return []; }
    if (sql.includes('from bp_monitor_changes c')) return [{ kind: 'file', artifactType: 'source-code', interests: ['source-changes'] }];
    if (sql.includes('pc.native_channel_id is not null or c.native_channel_id=$3')) return [{ channelId: 'channel' }];
    if (sql.includes('from bp_conversations')) return [{ id: 'channel' }];
    if (sql.includes('join bp_readiness')) return blueprint.business.roles.map(role => ({ roleKey: role.id, revision: 1, reportedRevision: 1, status: 'Ready' }));
    if (sql.includes('"roleKey"') && sql.includes('from bp_assignments')) return blueprint.business.roles.map(role => ({ id: `assignment-${role.id}`, roleKey: role.id, botId: role.agentId }));
    if (sql.includes('from bp_assignments')) return [{ id: 'assignment' }];
    return [];
  } };
  const project = { id: 'project', state: 'Operational', blueprintKey: blueprint.id, blueprintVersion: blueprint.version };
  const definition = structuredClone(blueprint);
  definition.business.initialization.workspace = { kind: 'none' };
  const module = { store: { async mutate(_actor, _project, _permission, _key, _payload, action, authorize) { await authorize(transaction, project); return action(transaction, project); } }, async definitionFor() { return definition; } };
  const input = { channelId: 'channel', request: 'Investigate the change', interpretation: { workflowId: blueprint.business.workflows[0].id }, change: { id: 'c'.repeat(64) },
    lead: { assignmentId: 'lead', botId: 'team-lead', runId: 'lead-run' } };
  const result = await saveWorkflowSelection(module, { id: 'principal', role: 'user' }, 'project', input, 'key', schema);
  assert.equal(result.notice, 'visible');
  assert.deepEqual([requests[0][7], requests[0][8]], ['accepted-change', 'c'.repeat(64)]);
  assert.deepEqual(links[0], ['project', 'c'.repeat(64), result.requestId]);
  for (const bad of ['', 'xyz', 5, null]) {
    await assert.rejects(saveWorkflowSelection(module, { id: 'principal', role: 'user' }, 'project', { ...input, change: { id: bad } }, 'bad', schema), error => error.code === 'invalid_request');
  }
});

test('direct peer execution stays refused even for a ready project with admitted requests and monitored changes', async () => {
  const guardDb = (ready = true, projects = [{ projectId: 'project' }]) => fake([
    ['c.project_id as "projectId" from intelligence_channel_mappings', projects],
    ['from group_bot_threads', []],
    ['select m.channel_id as "channelId" from intelligence_channel_mappings', [{ channelId: 'channel' }]],
    ['join channel_memberships cm on cm.channel_id = c.native_channel_id', [{ projectId: 'project', assignmentId: 'lead' }]],
    ['join bp_memberships', [{ id: 'project', state: 'Operational', permissions: ['read', 'work'] }]],
    ['select definition from bp_blueprint_versions', [{ definition: { business: { roles: [{ id: 'team-lead' }], initialization: { workspace: { kind: 'none' } } } } }]],
    ['join bp_readiness r', ready ? [{ roleKey: 'team-lead', revision: 1, reportedRevision: 1, status: 'Ready' }] : []],
  ]);
  const run = { actorId: 'principal', botId: 'team-lead', runId: 'run', threadId: 'thread', initiator: { kind: 'responsibility', id: 'watch' } };
  const ready = await guardProjectDelegation({ database: guardDb() }, actor, run);
  assert.match(ready.text, /workflow delegation is not available/);
  assert.equal(ready.isError, true);
  assert.match((await guardProjectDelegation({ database: guardDb(false) }, actor, run)).text, /readiness/);
  assert.equal(await guardProjectDelegation({ database: guardDb(true, []) }, actor, run), null, 'ordinary nonproject conversations are left to OpenBot');
});
