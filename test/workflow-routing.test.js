import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-routing-test-'));
const source = join(directory, 'source');
await mkdir(join(source, 'contract'), { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
for (const name of ['workflow-routing.ts', 'workflow-inputs.ts', 'access.ts', 'store.ts', 'canonical-chat.ts', 'readiness-gate.ts', 'workspace.ts', 'lead-requests.ts', 'chat-events.ts', 'work-query.ts', 'native-workflow-tool.ts', 'native-context.ts', 'team-lead-threads.ts', 'thread-entries.ts', 'thread-deliveries.ts', 'thread-review-entries.ts', 'brief-structure.ts', 'swe-brief.ts', 'stage-review.ts', 'stage-gate.ts', 'pattern-decisions.ts', 'method-evidence.ts', 'stage-participants.ts', 'user-decisions.ts', 'confidence.ts', 'message-types.ts', 'thread-specialist-data.ts', 'project-history.ts', 'monitored-changes.ts', 'work-strategy.ts', 'workflow-reconcile.ts']) await copyFile(resolve('deploy/openbot/product', name), join(source, name));
for (const name of ['blueprint-contract.ts', 'review-contract.ts', 'business.ts', 'schema.ts', 'types.ts', 'readiness.ts']) await copyFile(resolve('src', name), join(source, 'contract', name));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', join(directory, 'out'), join(source, 'workflow-routing.ts'), join(source, 'native-workflow-tool.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'out', 'package.json'), '{"type":"module"}');
const { selectWorkflow, saveWorkflowSelection } = await import(pathToFileURL(join(directory, 'out', 'workflow-routing.js')).href);
const { callNativeWorkflowTool } = await import(pathToFileURL(join(directory, 'out', 'native-workflow-tool.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));
const blueprint = JSON.parse(await readFile('blueprints/software-development/blueprint.json', 'utf8'));
const schema = JSON.parse(await readFile('schemas/blueprint.schema.json', 'utf8'));

test('workflow routing prefers a known interpretation and holds ambiguous requests', () => {
  const published = blueprint.business.workflows[0];
  assert.equal(selectWorkflow(blueprint, schema, { workflowId: published.id }).workflow.id, published.id);
  assert.equal(selectWorkflow(blueprint, schema, { needsClarification: 'Which outcome?' }).status, 'needs-input');
  assert.throws(() => selectWorkflow(blueprint, schema, { workflowId: 'missing' }), error => error.code === 'unknown_workflow');
});

test('malformed workflow interpretations produce a structured validation error', () => {
  for (const interpretation of [{ needsClarification: 42 }, { workflowId: {} }, { needsClarification: '' },
    { needsClarification: 'x'.repeat(4001) }, { needsClarification: 'a\0b' }, { workflowId: 'x'.repeat(201) }, { workflowId: 'x\0y' },
    { workflowId: 'first', needsClarification: 'Which one?' }, { workflowId: 'first', unexpected: true }, {}, null, []]) {
    assert.throws(() => selectWorkflow(blueprint, schema, interpretation), error => error.status === 422 && error.code === 'invalid_workflow_interpretation');
  }
});

test('temporary workflows require guidance and obey published contract validation', () => {
  const workflow = structuredClone(blueprint.business.workflows[0]);
  const selected = selectWorkflow(blueprint, schema, { temporary: { workflow, rationale: 'A focused request', guidance: ['internal-guide'] } });
  assert.equal(selected.temporary, true);
  assert.equal(selected.digest.length, 64);
  assert.throws(() => selectWorkflow(blueprint, schema, { temporary: { workflow, rationale: 'Reason', guidance: [] } }), error => error.code === 'workflow_guidance_required');
  assert.throws(() => selectWorkflow(blueprint, schema, { temporary: { workflow, rationale: 'x'.repeat(4001), guidance: ['guide'] } }), error => error.code === 'workflow_guidance_required');
  assert.throws(() => selectWorkflow(blueprint, schema, { temporary: { workflow, rationale: 'Reason', guidance: Array(51).fill('guide') } }), error => error.code === 'workflow_guidance_required');
  assert.throws(() => selectWorkflow(blueprint, schema, { temporary: { workflow, rationale: 'Reason', guidance: ['x'.repeat(2001)] } }), error => error.code === 'workflow_guidance_required');
  assert.throws(() => selectWorkflow(blueprint, schema, { temporary: { workflow, rationale: 'Reason', guidance: ['a\0b'] } }), error => error.code === 'workflow_guidance_required');
  workflow.startPhase = 'missing';
  assert.throws(() => selectWorkflow(blueprint, schema, { temporary: { workflow, rationale: 'Reason', guidance: ['guide'] } }), error => error.code === 'invalid_workflow');
});

test('temporary SWE releases use the supported staging gate', () => {
  const workflow = structuredClone(blueprint.business.workflows.find(item => item.id === 'feature-development'));
  const choose = workflow => selectWorkflow(blueprint, schema, { temporary: { workflow, rationale: 'A focused delivery', guidance: ['engineering guide'] } });
  assert.equal(choose(workflow).temporary, true);
  const wrongPhase = structuredClone(workflow);
  wrongPhase.phases.find(phase => phase.id === 'deploy').action = 'prepare-release';
  wrongPhase.phases.find(phase => phase.id === 'prepare-release').action = 'deploy';
  assert.throws(() => choose(wrongPhase), error => ['release_gate_unavailable', 'invalid_workflow'].includes(error.code));
  const bypass = structuredClone(workflow);
  bypass.transitions.push({ from: 'verify', to: 'deploy', when: { status: 'succeeded' } });
  assert.throws(() => choose(bypass), error => ['release_gate_unavailable', 'invalid_workflow'].includes(error.code));
  const unsupported = structuredClone(blueprint);
  unsupported.business.actions.find(action => action.id === 'implement').approvalRequired = true;
  assert.throws(() => selectWorkflow(unsupported, schema, { temporary: { workflow, rationale: 'Delivery', guidance: ['guide'] } }),
    error => ['release_gate_unavailable', 'invalid_workflow'].includes(error.code));
});

test('saving a selection requires project and conversation access, pins the plan and records a visible Lead request', async () => {
  const writes = [], requests = [], coverage = [], notices = [];
  let allowed = true;
  let readiness = 'Ready';
  let assigned = true;
  let leadVerified = true;
  const transaction = { async unsafe(sql, values) {
    if (sql.includes('insert into bp_lead_requests')) { requests.push(values); return [{ id: values[1] }]; }
    if (sql.includes('insert into bp_lead_request_phases')) { coverage.push(values); return []; }
    if (sql.includes('join bp_work_items w on w.project_id=a.project_id')) return leadVerified ? [{ id: 'lead' }] : [];
    if (sql.includes('for update of lr')) return [{ state: 'Held', outcome: 'Help with the product', reason: 'Selected', requestedBy: 'owner', triggerKind: 'user-request', triggerRef: 'ref', assigneeRole: 'pm', workChannelId: 'channel' }];
    if (sql.includes('pc.native_channel_id is not null or c.native_channel_id=$3')) return [{ channelId: 'channel' }];
    if (sql.includes('insert into bp_chat_sources')) return [{ projectId: 'project' }];
    if (sql.includes('insert into bp_chat_notices')) { notices.push(values); return []; }
    if (sql.includes('update bp_lead_requests')) return [];
    if (sql.includes('from bp_conversations')) return allowed ? [{ id: 'channel' }] : [];
    if (sql.includes('join bp_readiness')) return blueprint.business.roles.map(role => ({ roleKey: role.id, revision: 1, reportedRevision: 1, status: readiness }));
    if (sql.includes('"roleKey"') && sql.includes('from bp_assignments')) return assigned ? blueprint.business.roles.map(role => ({ id: `assignment-${role.id}`, roleKey: role.id, botId: role.agentId })) : [];
    if (sql.includes('from bp_assignments')) {
      const action = blueprint.business.actions.find(item => item.id === blueprint.business.workflows[0].phases.find(phase => phase.id === blueprint.business.workflows[0].startPhase).action);
      assert.equal(values[2], blueprint.business.roles.find(role => role.id === action.role).agentId);
      return assigned ? [{ id: 'assignment' }] : [];
    }
    writes.push({ sql, values }); return [];
  } };
  const project = { id: 'project', state: 'Operational', blueprintKey: blueprint.id, blueprintVersion: blueprint.version };
  const definition = structuredClone(blueprint);
  definition.business.initialization.workspace = { kind: 'none' };
  const module = { store: { async mutate(_actor, _project, _permission, _key, _payload, action, authorize) { await authorize(transaction, project); return action(transaction, project); } }, async definitionFor() { return definition; } };
  const lead = { assignmentId: 'lead', botId: 'team-lead', runId: 'lead-run', messageId: 'message-1', reason: 'The owner asked for it' };
  const input = { channelId: 'channel', request: 'Help with the product', interpretation: { workflowId: blueprint.business.workflows[0].id }, lead };
  await assert.rejects(saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', { ...input, request: 'x'.repeat(20001) }, 'oversized', schema), error => error.code === 'invalid_request');
  await assert.rejects(saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', { ...input, request: 'a\0b' }, 'nul', schema), error => error.code === 'invalid_request');
  for (const bad of [undefined, null, {}, { ...lead, runId: '' }, { ...lead, messageId: 5 }, { ...lead, reason: ' ' }]) {
    await assert.rejects(saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', { ...input, lead: bad }, 'no-lead', schema), error => error.code === 'lead_request_required');
  }
  assert.equal(writes.length, 0);
  let bindingChecks = 0;
  const result = await saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', input, 'stable', schema, async tx => {
    assert.equal(tx, transaction); bindingChecks++;
  });
  assert.equal(bindingChecks, 1);
  assert.equal(result.status, 'saved');
  assert.equal(result.notice, 'visible');
  assert.equal(writes.length, 5);
  // The signed request, its phase coverage (start phase first) and one notice are recorded with the plan.
  const published = blueprint.business.workflows[0];
  assert.equal(requests.length, 1);
  assert.equal(requests[0][1], result.requestId);
  assert.deepEqual([requests[0][4], requests[0][5], requests[0][6]], ['lead', 'team-lead', 'lead-run']);
  assert.equal(requests[0][8], 'message-1');
  assert.equal(requests[0][13], 'The owner asked for it');
  assert.equal(coverage[0][3], published.startPhase);
  assert.equal(new Set(coverage.map(row => row[3])).size, coverage.length);
  assert.ok(coverage.length >= 1 && coverage.every(row => row[1] === result.requestId));
  assert.equal(notices.length, 1);
  assert.equal(notices[0][1], `lead-request:${result.requestId}`);
  assert.match(JSON.parse(notices[0][4]).text, /Team Lead asked/);
  await assert.rejects(saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', input, 'revoked-binding', schema,
    async () => { throw new Error('binding revoked'); }), /binding revoked/);
  assert.equal(writes.length, 5);
  assert.match(writes[1].sql, /'Pending'/);
  assert.equal(JSON.parse(writes[1].values[7]).workflow.id, input.interpretation.workflowId);
  assert.equal(writes[2].values[6], `${result.runId}:1`);
  assert.equal(writes[4].values[3], `${result.runId}:1`);
  // A request that is not from the project's Team Lead is refused and nothing is persisted.
  leadVerified = false;
  await assert.rejects(saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', input, 'not-lead', schema), error => error.code === 'project_permission_denied');
  // The real transaction rolls the plan rows back with the refusal; this fake only records attempted writes.
  assert.equal(requests.length, 1);
  writes.length = 5;
  leadVerified = true;
  const clarification = await saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', { ...input, interpretation: { needsClarification: 'Which outcome?' } }, 'clarify', schema);
  assert.equal(clarification.status, 'needs-input');
  assert.equal(requests.length, 1, 'a question is not a work request');
  readiness = 'Blocked';
  await assert.rejects(saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', input, 'blocked', schema), error => error.code === 'readiness_stale');
  assert.equal(writes.length, 5);
  readiness = 'Ready';
  assigned = false;
  await assert.rejects(saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', input, 'unassigned', schema), error => error.code === 'assignment_unavailable');
  assert.equal(writes.length, 5);
  assigned = true;
  allowed = false;
  await assert.rejects(saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', input, 'other', schema), error => error.code === 'conversation_not_found');
  allowed = true;
  project.state = 'Initializing';
  await assert.rejects(saveWorkflowSelection(module, { id: 'owner', role: 'user' }, 'project', input, 'third', schema), error => error.code === 'project_not_operational');
});

test('the signed Team Lead tool records who asked and refuses turns that are not explicit user requests', async () => {
  const saved = [];
  const database = { async begin(callback) { return callback({ async unsafe(sql) {
    if (sql.includes('from intelligence_channel_mappings')) return [{ channelId: 'channel' }];
    if (sql.includes('from group_bot_threads')) return [];
    if (sql.includes('from bp_conversations')) return [{ projectId: 'project', assignmentId: 'lead-assignment' }];
    if (sql.includes('from bp_projects')) return [{ id: 'project', state: 'Operational', permissions: ['read', 'work'] }];
    if (sql.includes('from bp_assignments a')) return [{ role: 'team-lead', leadRole: 'team-lead' }];
    throw Error(`Unexpected ${sql.slice(0, 50)}`);
  } }); } };
  const module = { database, schema, store: { async mutate(_actor, projectId, _permission, key, payload) { saved.push({ projectId, key, payload }); return { status: 'saved', notice: 'visible', requestId: 'request' }; } } };
  const actor = { id: 'person', role: 'user' };
  const run = { actorId: 'person', botId: 'team-lead', runId: 'lead-run', threadId: 'thread' };
  const args = { request: 'Explore the idea', interpretation: { workflowId: blueprint.business.workflows[0].id }, reason: 'The owner asked', messageId: 'message-9' };
  const call = (change = {}, extra = {}) => callNativeWorkflowTool(module, actor, { name: 'project_prepare_workflow', args: { ...args, ...extra }, botId: 'team-lead', actorId: 'person', run: { ...run, ...change } });
  assert.equal(await callNativeWorkflowTool(module, actor, { name: 'other', args, botId: 'team-lead', actorId: 'person', run }), null);
  const accepted = await call();
  assert.equal(accepted.isError, false);
  assert.match(JSON.parse(accepted.text).message, /visible in chat/);
  // Identities come from the signed run, never from tool arguments.
  assert.deepEqual(saved[0].payload.lead, { assignmentId: 'lead-assignment', botId: 'team-lead', runId: 'lead-run', messageId: 'message-9', reason: 'The owner asked' });
  assert.equal((await call({ initiator: { kind: 'person' } })).isError, false);
  for (const initiator of [{ kind: 'routine', id: 'r' }, { kind: 'memory', id: 'm' }, { kind: 'responsibility', id: 'x' }, { kind: 'deployment' }, { kind: 'handoff', id: 'h' }, null]) {
    assert.equal((await call({ initiator })).isError, true, JSON.stringify(initiator));
  }
  assert.equal((await call({ handoff: { key: 'k', owner: 'o' } })).isError, true);
  for (const extra of [{ assignee: 'engineer' }, { reason: 5 }, { messageId: {} }]) assert.equal((await call({}, extra)).isError, true);
  assert.equal(saved.length, 2, 'refused calls reach no storage');
});

test('the Lead tool carries a strategy and revises it only from a signed person turn', async () => {
  const saved = [];
  const database = { async begin(callback) { return callback({ async unsafe(sql) {
    if (sql.includes('from intelligence_channel_mappings')) return [{ channelId: 'channel' }];
    if (sql.includes('from group_bot_threads')) return [];
    if (sql.includes('from bp_conversations')) return [{ projectId: 'project', assignmentId: 'lead-assignment' }];
    if (sql.includes('from bp_projects')) return [{ id: 'project', state: 'Operational', permissions: ['read', 'work'] }];
    if (sql.includes('from bp_assignments a')) return [{ role: 'team-lead', leadRole: 'team-lead' }];
    if (sql.includes('from bp_work_items where project_id=$1 and id=$2 and requested_by=$3')) return [{ id: 'item' }];
    if (sql.includes('from bp_work_strategies h')) return [];
    throw Error(`Unexpected ${sql.slice(0, 50)}`);
  } }); } };
  const module = { database, schema, store: { async mutate(_actor, projectId, _permission, key, payload) { saved.push({ projectId, key, payload }); return { status: 'revised', notice: 'visible', revision: 2 }; } } };
  const actor = { id: 'person', role: 'user' };
  const run = { actorId: 'person', botId: 'team-lead', runId: 'lead-run', threadId: 'thread' };
  const strategy = { baseRevision: 1, route: 'sandbox', rationale: 'No eligible target.', verification: { measures: ['QA runs'] } };
  const revise = (args, change = {}) => callNativeWorkflowTool(module, actor, { name: 'project_revise_strategy', args, botId: 'team-lead', actorId: 'person', run: { ...run, ...change } });
  const accepted = await revise({ workItemId: 'item', strategy, reason: 'Access changed' });
  assert.equal(accepted.isError, false);
  assert.match(JSON.parse(accepted.text).message, /explained in chat/);
  // Identities come from the signed run, never from tool arguments.
  assert.deepEqual(saved[0].payload.lead, { assignmentId: 'lead-assignment', botId: 'team-lead', runId: 'lead-run', reason: 'Access changed' });
  assert.deepEqual(saved[0].payload.strategy, strategy);
  // Reading the current strategy changes nothing and needs the same signed turn.
  const read = await revise({ workItemId: 'item' });
  assert.equal(read.isError, false);
  assert.deepEqual(JSON.parse(read.text), { status: 'current', strategy: { revision: 0 } });
  for (const initiator of [{ kind: 'routine', id: 'r' }, { kind: 'memory', id: 'm' }, { kind: 'responsibility', id: 'x' }, { kind: 'deployment' }, { kind: 'handoff', id: 'h' }, null]) {
    assert.equal((await revise({ workItemId: 'item', strategy }, { initiator })).isError, true, JSON.stringify(initiator));
  }
  assert.equal((await revise({ workItemId: 'item', strategy }, { handoff: { key: 'k', owner: 'o' } })).isError, true);
  assert.equal((await revise({ workItemId: 'item', strategy }, { actorId: 'someone-else' })).isError, true);
  for (const args of [{ strategy }, { workItemId: '', strategy }, { workItemId: 'item', strategy, assignee: 'qa' }, { workItemId: 'item', strategy, reason: 7 }]) assert.equal((await revise(args)).isError, true);
  // A malformed strategy is rejected with the validation sentence and reaches no storage.
  const malformed = await revise({ workItemId: 'item', strategy: { ...strategy, route: 'prod' } });
  assert.equal(malformed.isError, true);
  assert.match(malformed.text, /route must be/);
  assert.equal(saved.length, 1);
  // A prepared plan can carry the strategy that governs it.
  const withStrategy = await callNativeWorkflowTool(module, actor, { name: 'project_prepare_workflow', botId: 'team-lead', actorId: 'person', run,
    args: { request: 'Build it', interpretation: { workflowId: blueprint.business.workflows[1].id }, strategy: { ...strategy, baseRevision: 0 } } });
  assert.equal(withStrategy.isError, false);
  assert.equal(saved.at(-1).payload.strategy.baseRevision, 0);
});
