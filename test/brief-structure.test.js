import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProduct } from './support/compile-product.js';
import { AREAS, requirement, acceptanceCase, brief } from './support/brief-fixture.js';

const swe = await compileProduct('swe-brief', ['store.ts', 'canonical-chat.ts', 'message-types.ts']);
const structure = await compileProduct('brief-structure', ['swe-brief.ts', 'store.ts', 'canonical-chat.ts', 'message-types.ts']);
const review = await compileProduct('stage-review', ['stage-participants.ts', 'user-decisions.ts']);

test('brief items are typed and carry area tags from the declared set', () => {
  const read = swe.readReviewedBrief(brief([requirement('r1'), requirement('r2', ['security']), acceptanceCase('c1', 'r1'), acceptanceCase('c2', 'r2', { areas: ['security'] })]), AREAS);
  assert.deepEqual(read.items.map(item => [item.id, item.kind, item.areas]), [['r1', 'requirement', ['functional']], ['r2', 'requirement', ['security']], ['c1', 'acceptance-case', ['functional']], ['c2', 'acceptance-case', ['security']]]);
  assert.throws(() => swe.readReviewedBrief(brief([requirement('r1', ['made-up-area']), acceptanceCase('c1', 'r1')]), AREAS), { code: 'invalid_reviewed_brief' });
  assert.throws(() => swe.readReviewedBrief(brief([{ ...requirement('r1'), kind: 'idea' }, requirement('r2'), acceptanceCase('c1', 'r2')]), AREAS), { code: 'invalid_reviewed_brief' });
});

test('an untagged item is reported as incomplete before review', () => {
  // The reader refuses an item with a non-string area. Coverage reports an item whose area list is empty.
  const empty = { ...requirement('r9'), areas: [] };
  const read = swe.readReviewedBrief(brief([requirement('r1'), empty, acceptanceCase('c1', 'r1')]), AREAS);
  assert.deepEqual(swe.briefCoverage(read).untagged, ['r9']);
  assert.deepEqual(swe.briefCoverage(read).uncovered.sort(), ['r9']);
});

test('a duplicate item id is refused', () => {
  assert.throws(() => swe.readReviewedBrief(brief([requirement('r1'), requirement('r1'), acceptanceCase('c1', 'r1')]), AREAS), { code: 'invalid_reviewed_brief' });
});

test('a score and a finding identify the items they assessed', () => {
  const bot = (role) => ({ kind: 'bot', role, assignmentId: `a-${role}` });
  const assessment = review.planProjection({ entryId: 'e1', type: 'confidence-assessment', author: bot('qa'), payload: { stage: 'brief', round: 1, score: 8, explanation: 'ok', items: ['r2', 'c2'], inputDigest: 'a'.repeat(64) } }, review.emptyContext());
  assert.deepEqual(assessment.writes[0].itemIds, ['r2', 'c2']);
  const finding = review.planProjection({ entryId: 'e2', type: 'review-finding', author: bot('qa'), payload: { stage: 'brief', round: 1, item: 'r2', reason: 'Row access is untestable', requestedChange: 'Add a case', owner: 'pm', blocking: true } }, review.emptyContext());
  assert.equal(finding.writes[0].itemId, 'r2');
});

test('a material change returns the changed stage and every later stage to review with a new round', async () => {
  const calls = [];
  const tx = { async unsafe(sql, args) { calls.push({ sql, args }); return []; } };
  const thread = { projectId: 'p', threadId: 't' };
  await structure.returnStagesToReview(tx, thread, 'design', 'finding-1');
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].args[2]), ['design', 'implementation', 'verification', 'release']);
  assert.equal(calls[0].args[3], 'finding-1');
  assert.match(calls[0].sql, /update bp_stage_rounds set closed_at[\s\S]*insert into bp_stage_rounds[\s\S]*round\+1/);
  // The brief stage is the earliest, so a change to it reopens all five
  await structure.returnStagesToReview(tx, thread, 'brief', 'revision-2');
  assert.equal(JSON.parse(calls[1].args[2]).length, 5);
  // An unknown stage reopens nothing
  await structure.returnStagesToReview(tx, thread, 'made-up', 'x');
  assert.equal(calls.length, 2);
});

test('a review slice holds only the items that match the areas the request names, and an untagged item stops the request', async () => {
  let brief = [{ revision: 2 }];
  let items = [{ id: 'r1', areas: ['functional'] }, { id: 'r2', areas: ['security'] }];
  const calls = [];
  const tx = { async unsafe(sql, args) { calls.push({ sql, args }); return /from bp_brief_revisions/.test(sql) ? brief : /from bp_brief_items/.test(sql) ? items : []; } };
  const thread = { projectId: 'p', threadId: 't' };
  const slice = await structure.readReviewSlice(tx, thread, 'rev-2', ['security'], ['r2']);
  assert.deepEqual(slice, { revision: 2, areas: ['security'], itemIds: ['r2'] });
  await assert.rejects(structure.readReviewSlice(tx, thread, 'rev-2', ['security'], ['r1']), { code: 'review_slice_invalid', message: /r1/ });
  await assert.rejects(structure.readReviewSlice(tx, thread, 'rev-2', ['security'], ['missing']), { code: 'review_slice_invalid' });
  items = [...items, { id: 'r3', areas: [] }];
  await assert.rejects(structure.readReviewSlice(tx, thread, 'rev-2', ['security'], ['r2']), { code: 'brief_items_untagged', message: /r3/ });
  // Work with no stored brief has no slice to check
  brief = [];
  assert.equal(await structure.readReviewSlice(tx, thread, 'rev-x', ['security'], ['r2']), undefined);
  // Each addressed reviewer gets a row that references the brief revision
  calls.length = 0;
  await structure.recordReviewSlices(tx, thread, 'request-1', { revision: 2, areas: ['security'], itemIds: ['r2'] }, ['qa', 'security']);
  assert.deepEqual(calls.map(call => call.args.slice(2, 5)), [['request-1', 'qa', 2], ['request-1', 'security', 2]]);
  assert.deepEqual(JSON.parse(calls[0].args[6]), ['r2']);
});
