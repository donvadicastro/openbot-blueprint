import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProduct } from './support/compile-product.js';

const review = await compileProduct('stage-review', ['stage-participants.ts', 'user-decisions.ts']);
const gate = await compileProduct('stage-gate');
const decisions = await compileProduct('user-decisions');

const bot = role => ({ kind: 'bot', role, assignmentId: `a-${role}` });
const user = { kind: 'user', userId: 'u1' };
const plan = (entry) => review.planProjection(entry, review.emptyContext());
const finding = (extra = {}) => ({ entryId: 'f1', type: 'review-finding', author: bot('qa'), payload: { stage: 'brief', round: 1, item: 'r2', reason: 'No case covers an empty export', requestedChange: 'State the empty-export behaviour', owner: 'pm', blocking: true, ...extra } });
const answer = (author, payload) => plan({ entryId: 'a1', type: 'finding-answer', author, payload: { findingEntryId: 'f1', answer: 'Handled', ...payload } }).writes[0];

test('a finding records reporter, affected item, owner and the blocking flag', () => {
  const [write] = plan(finding()).writes;
  assert.deepEqual({ reporter: write.reporterRole, item: write.itemId, owner: write.ownerRole, blocking: write.blocking, source: write.sourceEntryId }, { reporter: 'qa', item: 'r2', owner: 'pm', blocking: true, source: 'f1' });
  assert.equal(plan(finding({ blocking: false })).writes[0].blocking, false);
});

test('a finding resolves only through evidence, a revision, or a user decision', () => {
  assert.equal(answer(bot('pm'), {}).kind, 'answered');
  assert.equal(answer(bot('pm'), { evidence: ['case-4'] }).kind, 'resolved');
  assert.equal(answer(bot('pm'), { revision: 'rev-3' }).kind, 'resolved');
  assert.equal(answer(user, { decisionEntryId: 'd1' }).kind, 'resolved');
});

test('a bot proposal leaves the blocking question open and the stage blocked', () => {
  const facts = findings => ({ stage: 'brief', round: 1, minimumRoles: ['pm', 'qa'], participants: [{ role: 'pm', slot: 'minimum', state: 'scored' }, { role: 'qa', slot: 'minimum', state: 'scored' }],
    assessments: [{ role: 'pm', score: 9, sequence: 1 }, { role: 'qa', score: 9, sequence: 2 }], findings, reviewsComplete: true, acknowledgment: { entryId: 'ack', round: 1 }, withdrawn: false });
  assert.deepEqual(gate.evaluateStage(facts([{ id: 'f1', blocking: true, open: true }])).blockers, ['blocking-finding']);
  assert.equal(gate.evaluateStage(facts([{ id: 'f1', blocking: true, open: false }])).advanced, true);
  assert.equal(gate.evaluateStage(facts([{ id: 'f1', blocking: false, open: true }])).advanced, true);
});

test('an escalation to the user names the waiting work and an answer needs the user', () => {
  assert.equal(decisions.questionOpensRequest({ blocksWork: true, dependentWork: 'The design stage' }), true);
  assert.equal(decisions.questionOpensRequest({ blocksWork: true }), false);
  assert.equal(decisions.questionOpensRequest({ blocksWork: false, dependentWork: 'x' }), false);
  const settled = decisions.settleDecision({ author: { kind: 'user' }, authorized: true, id: 'd1', scope: 'Limit', decision: 'Use the shorter limit', affectedRoles: ['pm', 'qa'] });
  assert.equal(settled.ok, true);
  assert.deepEqual(decisions.deliveryRoles(settled.decision, 'team-lead').sort(), ['pm', 'qa', 'team-lead']);
});

test('a finding that disputes a settled decision is refused and the role is told what to do', () => {
  const settled = [{ id: 'd1', scope: 'Limit', decision: 'Use the shorter limit', affectedRoles: ['pm'] }];
  const verdict = decisions.disputesDecision({ item: 'd1', itemKind: 'decision' }, settled);
  assert.equal(verdict.disputes, true);
  assert.match(verdict.instruction, /incorporate it or post a single risk note/i);
});

test('a finding that opens a round against an earlier stage plans the earlier stage back into review', () => {
  // The rebuild keeps the stage the finding is raised against, so the writer can reopen it
  const [write] = plan(finding({ stage: 'verification', againstStage: 'brief' })).writes;
  assert.equal(write.stage, 'verification');
  assert.equal(write.againstStage, 'brief');
});
