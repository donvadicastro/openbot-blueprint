import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProduct } from './support/compile-product.js';
import { AREAS, requirement, acceptanceCase, brief } from './support/brief-fixture.js';

const swe = await compileProduct('swe-brief', ['store.ts', 'canonical-chat.ts', 'message-types.ts']);
const read = items => swe.readReviewedBrief(brief(items), AREAS);

test('every in-scope requirement is mapped to an acceptance case with an observable result', () => {
  const covered = read([requirement('r1'), requirement('r2'), acceptanceCase('c1', 'r1'), acceptanceCase('c2', 'r2', { expected: 'A file with headers only' })]);
  assert.deepEqual(swe.briefCoverage(covered).uncovered, []);
});

test('a requirement with no case is returned as a gap for PM or the Business Analyst', () => {
  const gap = read([requirement('r1'), requirement('r2'), acceptanceCase('c1', 'r1')]);
  assert.deepEqual(swe.briefCoverage(gap).uncovered, ['r2']);
});

test('a case without an observable result, an action, or conditions is refused', () => {
  for (const missing of [{ expected: '' }, { action: '' }, { conditions: ' ' }, { caseKind: 'happy' }]) {
    assert.throws(() => read([requirement('r1'), acceptanceCase('c1', 'r1', missing)]), error => /^invalid_/.test(error.code), JSON.stringify(missing));
  }
});

test('a case that names no requirement or an unknown one is refused', () => {
  assert.throws(() => read([requirement('r1'), acceptanceCase('c1', 'r9')]), { code: 'invalid_reviewed_cases' });
  assert.throws(() => read([requirement('r1'), acceptanceCase('c1', undefined)]), { code: 'invalid_reviewed_cases' });
});

test('after a revision the coverage is recomputed from the revised brief', () => {
  const first = read([requirement('r1'), acceptanceCase('c1', 'r1')]);
  const revised = read([requirement('r1'), requirement('r3'), acceptanceCase('c1', 'r1')]);
  assert.deepEqual(swe.briefCoverage(first).uncovered, []);
  assert.deepEqual(swe.briefCoverage(revised).uncovered, ['r3']);
});
