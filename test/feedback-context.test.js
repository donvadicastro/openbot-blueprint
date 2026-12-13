import test from 'node:test';
import assert from 'node:assert/strict';
import { boundGuidance, selectGuidance, intentTokens } from '../dist/src/feedback-context.js';

test('specialist memory is bounded and favors the newest project guidance', () => {
  const entries = [
    { id: 'old', guidance: 'older'.repeat(1200) },
    { id: 'middle', guidance: 'middle'.repeat(500) },
    { id: 'newest', guidance: 'newest'.repeat(500) },
  ];
  const result = boundGuidance(entries, 8000, 20);
  assert.deepEqual(result.entries.map(entry => entry.id), ['middle', 'newest']);
  assert.equal(result.entries.reduce((total, entry) => total + entry.guidance.length, 0), 6000);
  assert.equal(result.omitted, 1);
  assert.equal(boundGuidance(entries.slice(1), 1).entries.length, 0);
});

test('specialist memory also enforces an entry-count bound', () => {
  const entries = Array.from({ length: 25 }, (_, index) => ({ id: String(index), guidance: 'x' }));
  const result = boundGuidance(entries, 100, 20);
  assert.equal(result.entries.length, 20);
  assert.equal(result.entries[0].id, '5');
  assert.equal(result.entries.at(-1).id, '24');
  assert.equal(result.omitted, 5);
});

test('guidance selection keeps only relevant current entries and ranks them under the budget', () => {
  const entries = [
    { id: 'logo', guidance: 'The logo should be blue.' },
    { id: 'deploy', guidance: 'Ask before deploying to staging.', applicability: 'deployment requests' },
    { id: 'always', guidance: 'Answer in plain language.', applicability: 'always' },
    { id: 'tests', guidance: 'Run the unit tests before reporting a build.' },
  ];
  const result = selectGuidance(entries, { intent: 'Please deploy the new build to staging' });
  assert.deepEqual(result.entries.map(entry => entry.id), ['deploy', 'always', 'tests']);
  assert.equal(result.irrelevant, 1);
  assert.deepEqual(selectGuidance(entries).entries.map(entry => entry.id), ['logo', 'deploy', 'always', 'tests']);
  assert.deepEqual(selectGuidance(entries, { intent: '   ' }).entries.length, 4);
  assert.deepEqual(selectGuidance(entries, { intent: 'unrelated topic entirely' }).entries.map(entry => entry.id), ['always']);
  assert.ok(intentTokens('Tests and the building').has('test'));
  const budget = selectGuidance(entries, { intent: 'deploy build tests staging', maxEntries: 1 });
  assert.deepEqual(budget.entries.map(entry => entry.id), ['tests']);
  assert.equal(budget.omitted, 2);
});
