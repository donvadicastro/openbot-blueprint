import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const dir = await mkdtemp(join(tmpdir(), 'openbot-phase-assignment-'));
const source = join(dir, 'src');
await mkdir(join(source, 'contract'), { recursive: true });
await writeFile(join(dir, 'package.json'), '{"type":"module"}');
for (const file of ['phase-assignment.ts', 'stage-gate.ts', 'pattern-decisions.ts', 'access.ts']) {
  await copyFile(resolve('deploy/openbot/product', file), join(source, file));
}
for (const file of ['types.ts', 'readiness.ts']) await copyFile(resolve('src', file), join(source, 'contract', file));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node',
  '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
  '--rootDir', source, '--outDir', dir, join(source, 'phase-assignment.ts')], { stdio: 'pipe' });
const { assignmentDirection, preparePhaseAssignment, readPhaseAssignment, recordPhaseAssignment, requirePhaseDelivery } =
  await import(pathToFileURL(join(dir, 'phase-assignment.js')).href);
test.after(() => rm(dir, { recursive: true, force: true }));

const stage = { id: 'brief', minimumRoles: ['pm', 'qa'], unlocks: ['design'], nextOwnerRole: 'architect' };
const binding = { lead: 'team-lead', owner: 'pm', expectedRole: 'architect', phase: 'design', stage };
const record = { stage: 'brief', phase: 'design', role: 'architect', work: 'Design checkout accessibility.' };

test('accepts an assignment by the previous owner to the single responsible role', () => {
  assert.equal(assignmentDirection(binding, 'pm', ['architect'], record), 'assign');
  assert.equal(assignmentDirection(binding, 'team-lead', ['architect'], record), 'assign');
  assert.equal(assignmentDirection(binding, 'qa', ['architect'], record), 'refused');
  assert.equal(assignmentDirection(binding, 'pm', ['architect', 'qa'], record), 'refused');
  assert.equal(assignmentDirection(binding, 'pm', ['architect'], { ...record, work: '' }), 'redirect');
});

test('routes an unclear assignment to TEAM_LEAD and requires the expected phase', () => {
  assert.equal(assignmentDirection({ ...binding, stage: { ...stage, nextOwnerRole: undefined } }, 'pm', ['architect'], record), 'redirect');
  assert.equal(assignmentDirection(binding, 'team-lead', ['architect'], { ...record, phase: 'verify' }), 'refused');
});

test('an awaiting phase requires a matching delivery, review revision, and current acknowledgment', async () => {
  const thread = { projectId: 'project', threadId: 'thread' };
  const business = { teamLeadRole: 'team-lead', reviewStages: [{ ...stage, sourcePhase: 'discover' }],
    actions: [{ id: 'discover', role: 'pm' }, { id: 'design', role: 'architect' }] };
  const plan = { workflow: { startPhase: 'discover', phases: [{ id: 'discover', action: 'discover' }, { id: 'design', action: 'design' }] } };
  let currentAcknowledgment = false;
  let postedAssignment;
  let activeDelivery;
  const tx = { async unsafe(sql) {
    if (sql.includes('from bp_team_lead_thread_work')) return [{ id: 'run', definition: { business }, plan, currentPhase: 'design', occurrence: 2 }];
    if (sql.includes('/*gate:round*/')) return [{ round: 1, artifactId: 'brief', artifactRevisionId: 'revision-1' }];
    if (sql.includes('/*gate:participants*/')) return stage.minimumRoles.map(role => ({ role, slot: 'minimum', state: 'scored' }));
    if (sql.includes('/*gate:assessments*/')) return stage.minimumRoles.map(role => ({ role, score: 8, sequence: '1', revision: 'revision-1' }));
    if (sql.includes("action='acknowledge'")) return currentAcknowledgment ? [{ entryId: 'acknowledged', round: 1 }] : [];
    if (sql.includes('/*gate:cases*/')) return [{ caseIds: ['export-empty'] }];
    if (/\/\*gate:/.test(sql)) return [];
    if (sql.includes('join bp_thread_deliveries')) return activeDelivery ? [activeDelivery] : [];
    if (sql.includes('from bp_phase_assignments')) return postedAssignment ? [postedAssignment] : [];
    // The lookup of the thread a run belongs to, used to name an unmet stage when no assignment exists
    if (sql.includes('t.thread_id as "threadId"')) return [];
    throw Error('Unexpected fixture query');
  } };
  const prepare = (acknowledgmentEntryId) => preparePhaseAssignment(tx, thread, 'pm', ['architect'], { ...record, acknowledgmentEntryId });
  const claim = () => requirePhaseDelivery(tx, { projectId: 'project', runId: 'run', phase: 'design', occurrence: 2 }, 'architect-assignment', business);
  await assert.rejects(claim(), { code: 'assignment_required' });
  await assert.rejects(prepare('acknowledged'), { code: 'stage_not_advanced' });
  currentAcknowledgment = true;
  await assert.rejects(prepare('old'), { code: 'assignment_stale' });
  const assignment = await prepare('acknowledged');
  assert.deepEqual(assignment.review.caseIds, ['export-empty']);
  assert.equal(await readPhaseAssignment(tx, thread, assignment), undefined);
  postedAssignment = { entryId: 'assignment-entry' };
  assert.deepEqual(await readPhaseAssignment(tx, thread, assignment), postedAssignment);
  activeDelivery = { stage: 'brief', round: 1, threadId: 'thread', revisionId: 'old-revision', acknowledgmentEntryId: 'acknowledged' };
  await assert.rejects(claim(), { code: 'assignment_stale' });
  activeDelivery.revisionId = 'revision-1';
  assert.equal((await claim()).brief.artifactRevisionId, 'revision-1');
});

test('a recorded assignment is keyed by its entry, opens the round once and queues one dispatch', async () => {
  const writes = [];
  const tx = { async unsafe(sql, params) { writes.push({ sql, params }); return []; } };
  const assignment = { runId: 'run', phase: 'design', occurrence: 2, assigningRole: 'pm', responsibleRole: 'architect',
    previousOwner: 'pm', review: { stage: 'brief', round: 1, artifactId: 'a', artifactRevisionId: 'r', caseIds: ['c'], mean: 8 } };
  await recordPhaseAssignment(tx, { projectId: 'project', threadId: 'thread' }, assignment, 'entry-1');
  assert.equal(writes.length, 3);
  assert.match(writes[0].sql, /bp_stage_rounds[\s\S]*on conflict[\s\S]*do nothing/);
  assert.equal(writes[1].params[2], 'entry-1');
  assert.match(writes[2].sql, /bp_phase_assignment_dispatch/);
  assert.deepEqual(writes[2].params, ['project', 'thread', 'entry-1']);
});
