import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProduct } from './support/compile-product.js';

const gate = await compileProduct('stage-gate');
const decisions = await compileProduct('user-decisions');
const review = await compileProduct('stage-review', ['stage-participants.ts', 'user-decisions.ts']);

const facts = extra => ({ stage: 'brief', round: 2, minimumRoles: ['pm', 'qa'], participants: [{ role: 'pm', slot: 'minimum', state: 'scored' }, { role: 'qa', slot: 'minimum', state: 'scored' }],
  assessments: [{ role: 'pm', score: 9, sequence: 1 }, { role: 'qa', score: 9, sequence: 2 }], findings: [], reviewsComplete: true, acknowledgment: null, withdrawn: false, ...extra });
const waiting = { threadId: 't1', stage: 'brief', round: 2, revision: 'rev-3' };
const reply = extra => ({ kind: 'text', text: 'approved', threadId: 't1', stage: 'brief', round: 2, revision: 'rev-3', ...extra });

test('a partial or hedged reply leaves the stage waiting', () => {
  for (const text of ['looks good, but the export should cover the empty case', 'approved unless QA objects', 'ok...', 'Is this final?']) {
    assert.deepEqual(decisions.replyOutcome(reply({ text }), waiting), { settled: false, reason: 'partial-answer' }, text);
  }
  assert.deepEqual(decisions.replyOutcome(reply({ kind: 'silence', text: undefined }), waiting), { settled: false, reason: 'silence' });
  assert.deepEqual(decisions.replyOutcome(reply({ text: 'approved' }), waiting), { settled: false, reason: 'ambiguous-assent' });
});

test('an acknowledgment of a stale revision or round does not count', () => {
  assert.deepEqual(decisions.replyOutcome(reply({ kind: 'acknowledgment', revision: 'rev-2' }), waiting), { settled: false, reason: 'superseded' });
  assert.deepEqual(decisions.replyOutcome(reply({ kind: 'acknowledgment', round: 1 }), waiting), { settled: false, reason: 'superseded' });
  assert.deepEqual(decisions.replyOutcome(reply({ kind: 'acknowledgment' }), waiting), { settled: true });
  assert.deepEqual(gate.evaluateStage(facts({ acknowledgment: { entryId: 'e9', round: 1 } })).blockers, ['stale-acknowledgment']);
});

test('a reply in another thread does not count', () => {
  assert.deepEqual(decisions.replyOutcome(reply({ kind: 'acknowledgment', threadId: 't-other' }), waiting), { settled: false, reason: 'foreign-thread' });
});

test('a replayed acknowledgment advances once and the handoff names the round, revision and cases', async () => {
  const rows = { round: [{ round: 2, artifactId: 'a1', artifactRevisionId: 'rev-3' }], participants: facts().participants, assessments: [{ role: 'pm', score: 9, sequence: '1', revision: 'rev-3' }, { role: 'qa', score: 9, sequence: '2', revision: 'rev-3' }],
    findings: [], acknowledgment: [{ entryId: 'ack1', round: 2 }], withdrawn: [], cases: [{ caseIds: ['c1', 'c2'] }] };
  const db = { async unsafe(sql) { return rows[/\/\*gate:(\w+)\*\//.exec(sql)?.[1]] ?? []; } };
  const first = await gate.requireStageAdvanced(db, { projectId: 'p', threadId: 't1' }, 'brief');
  const second = await gate.requireStageAdvanced(db, { projectId: 'p', threadId: 't1' }, 'brief');
  assert.deepEqual({ ...first }, { ...second });
  assert.deepEqual({ round: first.round, revision: first.artifactRevisionId, cases: first.caseIds }, { round: 2, revision: 'rev-3', cases: ['c1', 'c2'] });
  // the projection writes one outcome per acknowledgment entry, keyed on the entry
  const plan = review.planProjection({ entryId: 'ack1', type: 'stage-acknowledgment', author: { kind: 'user', userId: 'u1' }, payload: { stage: 'brief', round: 2 } }, review.emptyContext());
  assert.deepEqual(plan.writes.map(write => [write.item, write.sourceEntryId]), [['outcome', 'ack1']]);
});

test('a withdrawal ends eligibility and is recorded once', () => {
  assert.deepEqual(decisions.withdrawalEffect({ withdrawn: false }), { withdrawn: true, eligible: false, record: true });
  assert.deepEqual(decisions.withdrawalEffect({ withdrawn: true }), { withdrawn: true, eligible: false, record: false });
  const blockers = gate.evaluateStage(facts({ withdrawn: true, acknowledgment: { entryId: 'e9', round: 2 } })).blockers;
  assert.deepEqual(blockers, ['withdrawn']);
});

test('informational questions open no request', () => {
  assert.equal(decisions.questionOpensRequest({ blocksWork: false }), false);
});
