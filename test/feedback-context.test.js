import test from 'node:test';
import assert from 'node:assert/strict';
import * as context from '../dist/src/feedback-context.js';

const { memoryLines } = context;

test('a bot memory reaches the turn whole, led by the entry ID the bot cites', () => {
  const entries = [
    { id: 'logo', guidance: 'The logo should be blue.' },
    { id: 'deploy', guidance: 'Ask before deploying to staging.', applicability: 'deployment requests' },
  ];
  assert.deepEqual(memoryLines(entries), ['logo: The logo should be blue.', 'deploy: Ask before deploying to staging. · deployment requests']);
});

test('no entry is dropped or shortened however many or long they are', () => {
  const entries = Array.from({ length: 60 }, (_, index) => ({ id: `e${index}`, guidance: 'x'.repeat(500), applicability: null }));
  const lines = memoryLines(entries);
  assert.equal(lines.length, 60);
  assert.ok(lines.every((line, index) => line === `e${index}: ${'x'.repeat(500)}`));
  assert.deepEqual(memoryLines([]), []);
});

test('the bounded and intent-filtered selection of earlier guidance no longer exists', () => {
  assert.deepEqual(Object.keys(context), ['memoryLines']);
});
