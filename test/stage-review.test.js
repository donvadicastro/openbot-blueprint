import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-stage-review-'));
const source = join(directory, 'source');
await mkdir(source, { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
await mkdir(join(source, 'contract'), { recursive: true });
for (const name of ['stage-review.ts', 'user-decisions.ts', 'stage-participants.ts', 'access.ts']) await copyFile(resolve('deploy/openbot/product', name), join(source, name));
await copyFile(resolve('src/types.ts'), join(source, 'contract/types.ts'));
await copyFile(resolve('src/readiness.ts'), join(source, 'contract/readiness.ts'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', directory, join(source, 'stage-review.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { planProjection, rebuildProjections, emptyContext, checkHandoff, applyProjection } = await import(pathToFileURL(join(directory, 'stage-review.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const user = { kind: 'user', userId: 'u1' };
const bot = (role, assignmentId = `a-${role}`) => ({ kind: 'bot', role, assignmentId });
const assessment = (entryId, role, score, extra = {}) => ({ entryId, type: 'confidence-assessment', author: bot(role),
  payload: { stage: 'brief', round: 1, score, explanation: 'Covers the scope.', items: ['r1', 'r2'], inputDigest: 'a'.repeat(64), ...extra } });

test('an assessment is projected with the item ids it names and links to its entry', () => {
  const plan = planProjection(assessment('e1', 'qa', 8), emptyContext());
  assert.deepEqual(plan.writes.map(w => ({ ...w })), [{ item: 'assessment', stage: 'brief', round: 1, role: 'qa', assignmentId: 'a-qa', score: 8, explanation: 'Covers the scope.',
    itemIds: ['r1', 'r2'], inputDigest: 'a'.repeat(64), replacesEntryId: null, basis: null, sourceEntryId: 'e1' }]);
});

test('a second assessment from the same role replaces the first and needs a basis', () => {
  const context = emptyContext();
  planProjection(assessment('e1', 'qa', 7), context);
  assert.deepEqual(planProjection(assessment('e2', 'qa', 9), context), { error: 'payload-invalid' });
  const plan = planProjection(assessment('e3', 'qa', 9, { basis: 'revised-work' }), context);
  assert.equal(plan.writes[0].replacesEntryId, 'e1');
  assert.equal(plan.writes[0].basis, 'revised-work');
  // another role is independent
  assert.equal(planProjection(assessment('e4', 'pm', 8), context).writes[0].replacesEntryId, null);
});

test('only a bot scores and only the user acknowledges, rejects, decides, or withdraws', () => {
  const asUser = { entryId: 'e1', type: 'confidence-assessment', author: user, payload: assessment('x', 'qa', 9).payload };
  assert.deepEqual(planProjection(asUser, emptyContext()), { error: 'bot-only' });
  for (const type of ['stage-acknowledgment', 'stage-rejection', 'user-decision', 'withdrawal', 'participant-change']) {
    assert.deepEqual(planProjection({ entryId: 'e', type, author: bot('pm'), payload: { stage: 'brief', round: 1, direction: 'x' } }, emptyContext()), { error: 'user-only' }, type);
  }
});

test('a rejection closes the round and opens the next with the direction', () => {
  const plan = planProjection({ entryId: 'e5', type: 'stage-rejection', author: user, payload: { stage: 'brief', round: 1, direction: 'Cover the export path' } }, emptyContext());
  assert.deepEqual(plan.writes.map(w => [w.item, w.round]), [['outcome', 1], ['round-closed', 1], ['round-opened', 2]]);
  assert.equal(plan.writes[2].direction, 'Cover the export path');
  assert.deepEqual(planProjection({ entryId: 'e6', type: 'stage-rejection', author: user, payload: { stage: 'brief', round: 1, direction: ' ' } }, emptyContext()), { error: 'payload-invalid' });
});

test('an answer resolves a finding only with evidence, a revision, or a user decision', () => {
  const answer = (author, payload) => planProjection({ entryId: 'e9', type: 'finding-answer', author, payload: { findingEntryId: 'f1', ...payload } }, emptyContext()).writes[0];
  assert.equal(answer(bot('pm'), { answer: 'Done' }).kind, 'answered');
  assert.equal(answer(bot('pm'), { answer: 'Done', evidence: ['t1'] }).kind, 'resolved');
  assert.equal(answer(bot('pm'), { answer: 'Done', revision: 'r3' }).kind, 'resolved');
  assert.equal(answer(user, { answer: 'Fine', decisionEntryId: 'd1' }).kind, 'resolved');
});

test('the projections rebuild from the entry log in order and skip refused entries', () => {
  const entries = [
    { entryId: 'e1', type: 'participant-proposal', author: bot('team-lead'), payload: { stage: 'brief', round: 1, participants: [{ role: 'qa', reason: 'tests' }] } },
    assessment('e2', 'qa', 7),
    { entryId: 'e3', type: 'confidence-assessment', author: user, payload: assessment('x', 'qa', 10).payload },
    assessment('e4', 'qa', 9, { basis: 'new-evidence' }),
    { entryId: 'e5', type: 'stage-acknowledgment', author: user, payload: { stage: 'brief', round: 1 } },
    { entryId: 'e6', type: 'review-request', author: bot('team-lead'), payload: {} },
  ];
  const writes = rebuildProjections(entries);
  assert.deepEqual(writes.map(w => `${w.item}:${w.sourceEntryId}`), ['round-opened:e1', 'participants-proposed:e1', 'assessment:e2', 'assessment:e4', 'outcome:e5']);
  assert.equal(writes[3].replacesEntryId, 'e2');
  assert.deepEqual(rebuildProjections(entries), writes);
});

const handoff = (extra = {}) => ({ sender: 'team-lead', recipient: 'pm', sourceType: 'direct-report-guidance', sourceReference: 'e1', teamLeadRole: 'team-lead', directReports: ['pm'],
  threadEntryIds: new Set(['e1']), authorizedEvidenceIds: new Set(['ev1']), settledDecisionIds: new Set(['d1']), ...extra });

test('direct-report guidance is accepted only from TEAM_LEAD to a declared direct report', () => {
  assert.deepEqual(checkHandoff(handoff()), { ok: true });
  assert.deepEqual(checkHandoff(handoff({ recipient: 'engineer' })), { ok: false, error: 'guidance-not-authorized' });
  assert.deepEqual(checkHandoff(handoff({ sender: 'pm', recipient: 'engineer', directReports: [] })), { ok: false, error: 'guidance-not-authorized' });
});

test('other source types relay as attributed handoffs from any role when the reference resolves', () => {
  assert.deepEqual(checkHandoff(handoff({ sender: 'engineer', recipient: 'qa', sourceType: 'user-instruction' })), { ok: true });
  assert.deepEqual(checkHandoff(handoff({ sourceType: 'confirmed-decision', sourceReference: 'd1' })), { ok: true });
  assert.deepEqual(checkHandoff(handoff({ sourceType: 'authorized-evidence', sourceReference: 'ev1' })), { ok: true });
});

test('an unknown source type or a reference that does not resolve is refused', () => {
  assert.deepEqual(checkHandoff(handoff({ sourceType: 'hearsay' })), { ok: false, error: 'unknown-source-type' });
  assert.deepEqual(checkHandoff(handoff({ sourceReference: 'zzz' })), { ok: false, error: 'reference-unresolved' });
  assert.deepEqual(checkHandoff(handoff({ sourceType: 'confirmed-decision', sourceReference: 'e1' })), { ok: false, error: 'reference-unresolved' });
  assert.deepEqual(checkHandoff(handoff({ sourceType: 'authorized-evidence', sourceReference: 'e1' })), { ok: false, error: 'reference-unresolved' });
});

// A recorder that answers the statements that return rows from a script.
function recorder(answers = {}) {
  const calls = [];
  return { calls, async unsafe(sql, args = []) { const tag = /\/\*review:([\w-]+)\*\//.exec(sql)?.[1]; calls.push({ tag, args }); return answers[tag] ?? []; } };
}
const thread = { projectId: 'p1', threadId: 't1' };
const options = { minimumRoles: () => ['pm', 'qa'], roster: ['pm', 'qa', 'engineer'] };

test('a proposal opens the round and writes the fixed minimum plus the added roles, all linked to the entry', async () => {
  const tx = recorder();
  const plan = planProjection({ entryId: 'e1', type: 'participant-proposal', author: bot('team-lead'), payload: { stage: 'brief', round: 1, participants: [{ role: 'engineer', reason: 'Owns the build' }] } }, emptyContext());
  await applyProjection(tx, thread, plan.writes, options);
  assert.deepEqual(tx.calls.map(c => c.tag), ['round-opened', 'participant-add', 'participant-add', 'participant-add']);
  assert.deepEqual(tx.calls.slice(1).map(c => [c.args[4], c.args[5], c.args[7]]), [['pm', 'minimum', 'e1'], ['qa', 'minimum', 'e1'], ['engineer', 'added', 'e1']]);
});

test('a rejection closes the round before it opens the next so one round is open at a time', async () => {
  const tx = recorder();
  const plan = planProjection({ entryId: 'e5', type: 'stage-rejection', author: user, payload: { stage: 'brief', round: 1, direction: 'Add the export path' } }, emptyContext());
  await applyProjection(tx, thread, plan.writes, options);
  // The revised round carries the earlier participants so each of them scores the revised work
  assert.deepEqual(tx.calls.map(c => c.tag), ['outcome', 'round-closed', 'round-opened', 'participants-carried']);
});

test('removing a fixed participant, an unknown role, or a second risk note is refused with a code', async () => {
  const change = (remove, add = []) => planProjection({ entryId: 'e2', type: 'participant-change', author: user, payload: { stage: 'brief', round: 1, reason: 'Not needed', add, remove } }, emptyContext()).writes;
  await assert.rejects(applyProjection(recorder({ 'participant-remove': [] }), thread, change(['pm']), options), error => error.code === 'minimum_participant');
  await assert.rejects(applyProjection(recorder(), thread, change([], ['ghost']), options), error => error.code === 'invalid_participants');
  await applyProjection(recorder({ 'participant-remove': [{ role: 'engineer' }] }), thread, change(['engineer']), options);
  const note = planProjection({ entryId: 'e7', type: 'risk-note', author: bot('qa'), payload: { decisionEntryId: 'd1', note: 'Risk' } }, emptyContext()).writes;
  await assert.rejects(applyProjection(recorder({ 'risk-note': [] }), thread, note, options), error => error.code === 'risk_note_refused');
  await applyProjection(recorder({ 'risk-note': [{ role: 'qa' }] }), thread, note, options);
});

test('an assessment writes the row and marks the participant scored', async () => {
  const tx = recorder();
  await applyProjection(tx, thread, planProjection(assessment('e3', 'qa', 8), emptyContext()).writes, options);
  assert.deepEqual(tx.calls.map(c => c.tag), ['assessment', 'participant-scored']);
  assert.equal(tx.calls[0].args[9], JSON.stringify(['r1', 'r2']));
});
