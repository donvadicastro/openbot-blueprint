import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-lead-requests-test-'));
const source = join(directory, 'source');
await mkdir(source, { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
for (const name of ['lead-requests.ts', 'chat-events.ts', 'work-query.ts', 'phase-retry.ts', 'access.ts', 'store.ts', 'canonical-chat.ts', 'thread-deliveries.ts']) await copyFile(resolve('deploy/openbot/product', name), join(source, name));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', join(directory, 'out'),
  join(source, 'lead-requests.ts'), join(source, 'chat-events.ts'), join(source, 'phase-retry.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'out', 'package.json'), '{"type":"module"}');
const load = name => import(pathToFileURL(join(directory, 'out', name)).href);
const { recordLeadRequest, requireLeadAdmission, markLeadRequestStarted, closeLeadRequests } = await load('lead-requests.js');
const { publishLeadNotice, dispatchPendingNotice } = await load('chat-events.js');
const { settleIncompletePhase } = await load('phase-retry.js');
test.after(() => rm(directory, { recursive: true, force: true }));

const input = () => ({ projectId: 'project', workItemId: 'item', runId: 'run', planDigest: 'a'.repeat(64),
  lead: { assignmentId: 'lead', botId: 'team-lead', runId: 'lead-run' }, trigger: { kind: 'user-request', ref: 'message-1' },
  requestedBy: 'owner', outcome: 'Explore the idea', reason: 'The owner asked for it',
  coverage: [{ phaseKey: 'clarify', assignmentId: 'pm', actionKey: 'clarify' }, { phaseKey: 'discover', assignmentId: 'pm', actionKey: 'discover' }] });

test('migration adds immutable requests, phase coverage and one notice receipt per request', async () => {
  const sql = await readFile(resolve('deploy/openbot/product/migrations/035-lead-requests.sql'), 'utf8');
  assert.match(sql, /create table if not exists bp_lead_requests/);
  assert.match(sql, /unique \(project_id, trigger_kind, trigger_ref, assignee_assignment_id, action_key\)/);
  assert.match(sql, /primary key \(project_id, run_id, phase_key\)/);
  assert.match(sql, /unique \(project_id, request_id\)/);
  assert.match(sql, /request_digest ~ '\^\[a-f0-9\]\{64\}\$'/);
  assert.match(sql, /bp_preserve_lead_request/);
  assert.match(sql, /published chat notices cannot be changed/);
  assert.ok(!/\b(drop table|delete from|alter table bp_work_items|alter table bp_workflow_runs)\b/i.test(sql));
  // Only running or blocked pre-feature runs are carried over, and only once.
  assert.match(sql, /where r.state in \('Running', 'Blocked'\)/);
  assert.match(sql, /not exists \(select 1 from bp_lead_requests existing/);
  const guidance = await readFile(resolve('deploy/openbot/product/migrations/034-guidance-proposals.sql'), 'utf8');
  assert.ok(!/\b(drop table|delete from|truncate)\b/i.test(guidance));
  assert.match(guidance, /add column if not exists/);
});

test('a Lead request is signed, idempotent and never silently replaced', async () => {
  const inserted = [], phases = [];
  let leadVerified = true, existing;
  const tx = { async unsafe(sql, args) {
    if (sql.includes('join bp_work_items w on w.project_id=a.project_id')) { assert.deepEqual(args, ['project', 'lead', 'team-lead', 'item', 'owner']); return leadVerified ? [{ id: 'lead' }] : []; }
    if (sql.includes('insert into bp_lead_requests')) { if (existing) return []; inserted.push(args); return [{ id: args[1] }]; }
    if (sql.includes('select id,request_digest')) return existing ? [existing] : [];
    if (sql.includes('insert into bp_lead_request_phases')) { phases.push(args); return []; }
    throw Error(`Unexpected ${sql.slice(0, 50)}`);
  } };
  const created = await recordLeadRequest(tx, input());
  assert.equal(created.created, true);
  assert.equal(inserted.length, 1);
  assert.deepEqual(phases.map(row => row[3]), ['clarify', 'discover']);
  assert.ok(phases.every(row => row[1] === created.id && row[2] === 'run'));
  // The request records the signed Lead turn, trigger, assignee, outcome and reason.
  const row = inserted[0];
  assert.deepEqual([row[4], row[5], row[6], row[7], row[8], row[9], row[10], row[11], row[12], row[13]],
    ['lead', 'team-lead', 'lead-run', 'user-request', 'message-1', 'owner', 'pm', 'clarify', 'Explore the idea', 'The owner asked for it']);
  assert.match(row[14], /^[a-f0-9]{64}$/);
  // Repeating the same request returns it; a different one for the same trigger is refused.
  existing = { id: created.id, digest: row[14] };
  assert.deepEqual(await recordLeadRequest(tx, input()), { id: created.id, created: false });
  assert.equal(phases.length, 2);
  existing = { id: created.id, digest: 'f'.repeat(64) };
  await assert.rejects(recordLeadRequest(tx, input()), error => error.code === 'lead_request_conflict');
  existing = undefined;
  leadVerified = false;
  await assert.rejects(recordLeadRequest(tx, input()), error => error.status === 403 && error.code === 'project_permission_denied');
  leadVerified = true;
  const invalid = [{ outcome: ' ' }, { reason: 'x'.repeat(2001) }, { trigger: { kind: 'event', ref: 'x' } }, { trigger: { kind: 'user-request', ref: '' } }, { coverage: [] },
    { coverage: [{ phaseKey: 'a', assignmentId: 'pm', actionKey: 'x' }, { phaseKey: 'a', assignmentId: 'pm', actionKey: 'x' }] }, { lead: { assignmentId: '', botId: 'b', runId: 'r' } }];
  for (const change of invalid) await assert.rejects(recordLeadRequest(tx, { ...input(), ...change }), error => error.code === 'invalid_lead_request');
});

test('admission needs the verified request, a durable notice and current authority at every start', async () => {
  const sql = [];
  const scenario = { admitted: [{ id: 'request' }], legacy: [] };
  const tx = { async unsafe(text, args) {
    sql.push({ text, args });
    return text.includes("lr.trigger_kind='legacy'") ? scenario.legacy : scenario.admitted;
  } };
  const phase = { projectId: 'project', runId: 'run', phaseKey: 'discover', assignmentId: 'pm', actionKey: 'discover' };
  assert.deepEqual(await requireLeadAdmission(tx, phase), { requestId: 'request', legacy: false });
  const [admission] = sql;
  assert.deepEqual(admission.args, ['project', 'run', 'discover', 'pm', 'discover']);
  for (const pattern of [/n.state='Published'/, /lr.state in \('Eligible','Started'\)/, /p.state='Operational'/, /lead.native_bot_id=lr.lead_bot_id/,
    /lead.role_key=b.definition#>>'\{business,teamLeadRole\}'/, /'read'=any\(m.permissions\) and 'work'=any\(m.permissions\)/,
    /join channel_memberships cm on cm.channel_id=n.channel_id and cm.user_id=lr.requested_by/, /ch.deleted_at is null/,
    /cp.phase_key=\$3 and cp.assignment_id=\$4 and cp.action_key=\$5/, /lr.trigger_kind<>'legacy'/]) {
    assert.match(admission.text, pattern);
  }
  scenario.admitted = [];
  await assert.rejects(requireLeadAdmission(tx, phase), error => error.status === 409 && error.code === 'lead_request_required');
  scenario.legacy = [{ id: 'legacy-request' }];
  assert.deepEqual(await requireLeadAdmission(tx, phase), { requestId: 'legacy-request', legacy: true });
  const legacy = sql.at(-1).text;
  assert.match(legacy, /lr.state='Started'/); assert.match(legacy, /p.state='Operational'/); assert.match(legacy, /'work'=any\(m.permissions\)/);
  const updates = [];
  await markLeadRequestStarted({ unsafe: async (text, args) => { updates.push({ text, args }); return []; } }, 'project', 'request');
  await closeLeadRequests({ unsafe: async (text, args) => { updates.push({ text, args }); return []; } }, 'project', 'run');
  assert.match(updates[0].text, /state='Started'.*state='Eligible'/s);
  assert.match(updates[1].text, /state='Terminal'/);
  assert.match(updates[1].text, /trigger_kind<>'legacy'/);
});

test('notice receipts are idempotent and a request stays held when its notice cannot be made visible', async () => {
  const state = { request: { state: 'Held', outcome: 'Explore', reason: 'Asked', requestedBy: 'owner', triggerKind: 'user-request', triggerRef: 'message-1', assigneeRole: 'pm', workChannelId: 'work' },
    channel: [{ channelId: 'canonical' }], notices: new Map(), linked: [], eligible: 0 };
  const tx = { async unsafe(sql, args = []) {
    if (sql.includes('for update of lr')) return state.request ? [state.request] : [];
    if (sql.includes('pc.native_channel_id is not null or c.native_channel_id=$3')) { assert.deepEqual(args, ['project', 'owner', 'work']); return state.channel; }
    if (sql.includes('insert into bp_chat_sources')) { state.linked.push(args[1]); return [{ projectId: 'project' }]; }
    if (sql.includes('insert into bp_chat_notices')) {
      assert.match(sql, /on conflict \(project_id,request_id\) do update/);
      if (!state.notices.has(args[2])) state.notices.set(args[2], { key: args[1], channel: args[3], body: JSON.parse(args[4]) });
      return [];
    }
    if (sql.includes("update bp_lead_requests set state='Eligible'")) { state.eligible++; if (state.request.state === 'Held') state.request.state = 'Eligible'; return []; }
    throw Error(`Unexpected ${sql.slice(0, 50)}`);
  } };
  assert.equal(await publishLeadNotice(tx, 'project', 'request'), 'published');
  assert.equal(state.notices.size, 1);
  const notice = state.notices.get('request');
  assert.equal(notice.key, 'lead-request:request'); assert.equal(notice.channel, 'canonical');
  assert.deepEqual(notice.body.origin, { kind: 'user-request', userId: 'owner', ref: 'message-1' });
  assert.match(notice.body.text, /asked pm/); assert.match(notice.body.text, /Explore/); assert.match(notice.body.text, /Asked/);
  assert.deepEqual(Object.keys(notice.body).sort(), ['assignee', 'kind', 'origin', 'outcome', 'reason', 'requestId', 'text']);
  // A repeat publishes nothing more and reports the request as already visible.
  assert.equal(await publishLeadNotice(tx, 'project', 'request'), 'published');
  assert.equal(state.notices.size, 1); assert.equal(state.linked.length, 1); assert.equal(state.eligible, 1);
  // No readable channel for the requester: nothing is published and the request stays held.
  state.request.state = 'Held'; state.notices.clear(); state.channel = [];
  assert.equal(await publishLeadNotice(tx, 'project', 'request2'), 'held');
  assert.equal(state.notices.size, 0);
  // Lost authority (no matching verified request) also holds it.
  state.request = undefined;
  assert.equal(await publishLeadNotice(tx, 'project', 'request3'), 'held');
});

test('notice recovery retries one held request, backs it off on failure and never repeats a published one', async () => {
  const log = [];
  let publishable = false, row = { projectId: 'project', id: 'request' };
  const tx = { async unsafe(sql, args) {
    if (sql.includes("where state='Held' and trigger_kind<>'legacy' and notice_next_attempt_at<=now()")) { assert.match(sql, /for update skip locked/); return row ? [row] : []; }
    if (sql.includes('for update of lr')) return publishable ? [{ state: 'Held', outcome: 'o', reason: 'r', requestedBy: 'owner', triggerKind: 'user-request', triggerRef: 'x', assigneeRole: 'pm', workChannelId: 'work' }] : [];
    if (sql.includes('pc.native_channel_id is not null or c.native_channel_id=$3')) return [{ channelId: 'canonical' }];
    if (sql.includes('insert into bp_chat_sources')) return [{ projectId: 'project' }];
    if (sql.includes('insert into bp_chat_notices')) { log.push('notice'); row = undefined; return []; }
    if (sql.includes("update bp_lead_requests set state='Eligible'")) return [];
    if (sql.includes('notice_failures=notice_failures+1')) { log.push(['backoff', args]); return []; }
    throw Error(`Unexpected ${sql.slice(0, 50)}`);
  } };
  const module = { database: { async begin(callback) { return callback(tx); }, unsafe: tx.unsafe } };
  await assert.rejects(dispatchPendingNotice(module), error => error.code === 'notice_unavailable');
  assert.deepEqual(log, [['backoff', ['project', 'request']]]);
  publishable = true;
  assert.equal(await dispatchPendingNotice(module), true);
  assert.equal(await dispatchPendingNotice(module), false);
  assert.equal(log.filter(item => item === 'notice').length, 1);
});

test('a retry is admitted only under its original verified request', async () => {
  const inserts = [], updates = [];
  let admitted = true;
  const tx = { async unsafe(sql, args) {
    if (sql.includes('bp_phase_workspace_grants')) return [];
    if (sql.includes('from bp_artifacts')) return [];
    if (sql.includes('bp_phase_retry_lineage') && sql.includes('select')) return [];
    if (sql.includes('join bp_lead_request_phases cp')) return admitted ? [{ id: 'request' }] : [];
    if (sql.includes("lr.trigger_kind='legacy'")) return [];
    if (/^\s*insert into/.test(sql)) { inserts.push(sql.match(/insert into (\w+)/)[1]); return []; }
    if (/^\s*update/.test(sql)) { updates.push(sql.match(/update (\w+)/)[1]); return []; }
    throw Error(`Unexpected ${sql.slice(0, 60)}`);
  } };
  const request = { projectId: 'project', runId: 'run', phase: 'implement', occurrence: 1 };
  const phase = { plan: {}, action: { retry: { maxAttempts: 3, delaySeconds: 0 }, outputTypes: [] }, occurrenceId: 'occ', attempt: 1, actionId: 'implement', assignmentId: 'engineer', inputRevisions: [] };
  const failed = { status: 'failed', outputs: [], evidence: {}, reason: 'timeout' };
  const retried = await settleIncompletePhase(tx, request, failed, phase);
  assert.equal(retried.kind, 'advance');
  assert.ok(inserts.includes('bp_phase_occurrences') && inserts.includes('bp_action_attempts') && inserts.includes('bp_dispatch_intents'));
  inserts.length = 0; updates.length = 0;
  admitted = false;
  const blocked = await settleIncompletePhase(tx, request, failed, phase);
  assert.equal(blocked.kind, 'blocked');
  assert.match(blocked.reason, /Team Lead request/);
  assert.deepEqual(inserts, [], 'no new attempt is created without a verified request');
  assert.ok(updates.includes('bp_workflow_runs'));
});

test('a reviewed phase failure fails its delivery and leaves the next attempt waiting for an assignment, capped by the retry limit', async () => {
  const failures = [], inserts = [];
  let attemptNumber;
  const tx = { async unsafe(sql, args) {
    if (sql.includes('delivery:fail')) { failures.push(args[3]); return [{ id: args[1], errorClass: args[3] }]; }
    if (sql.includes('bp_phase_workspace_grants') || sql.includes('from bp_artifacts')) return [];
    if (sql.includes('bp_phase_retry_lineage') && sql.includes('select')) return attemptNumber ? [{ root: 'occ0', attemptNumber }] : [];
    if (sql.includes('join bp_lead_request_phases cp')) return [{ id: 'request' }];
    if (sql.includes("lr.trigger_kind='legacy'")) return [];
    if (/^\s*insert into/.test(sql)) { inserts.push(sql.match(/insert into (\w+)/)[1]); return []; }
    if (/^\s*update/.test(sql)) return [];
    throw Error(`Unexpected ${sql.slice(0, 60)}`);
  } };
  const request = { projectId: 'project', runId: 'run', phase: 'implement', occurrence: 1 };
  const phase = { plan: { reviewed: true }, definition: { business: { messageLimits: { maxRetries: 1 } } },
    delivery: { deliveryId: 'd1', claimId: 'c1' },
    action: { retry: { maxAttempts: 5, delaySeconds: 600 }, outputTypes: [] }, occurrenceId: 'occ', attempt: 1, actionId: 'implement', assignmentId: 'engineer', inputRevisions: [] };
  const failed = { status: 'failed', outputs: [], evidence: {}, reason: 'timeout' };
  const first = await settleIncompletePhase(tx, request, failed, phase);
  assert.deepEqual(failures, ['turn-failed'], 'the delivery fails so the Team Lead gets a notice');
  assert.equal(first.kind, 'advance');
  assert.equal(first.delaySeconds, undefined, 'no timer starts the next attempt');
  assert.ok(inserts.includes('bp_phase_occurrences'));
  inserts.length = 0; attemptNumber = 2;
  const capped = await settleIncompletePhase(tx, request, failed, phase);
  assert.equal(capped.kind, 'blocked');
  assert.match(capped.reason, /after 2 attempts/);
  assert.deepEqual(inserts, []);
});
