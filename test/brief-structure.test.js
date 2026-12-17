import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProduct } from './support/compile-product.js';
import { AREAS, requirement, acceptanceCase, brief } from './support/brief-fixture.js';

const swe = await compileProduct('swe-brief', ['store.ts', 'canonical-chat.ts', 'message-types.ts']);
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
