import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-swe-brief-'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--rootDir', resolve('deploy/openbot/product'), '--outDir', directory, resolve('deploy/openbot/product/brief-structure.ts')]);
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { requireChangeBrief, briefCoverage, readReviewedBrief } = await import(pathToFileURL(join(directory, 'swe-brief.js')).href);
const { saveReviewedBrief } = await import(pathToFileURL(join(directory, 'brief-structure.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

test('change briefs require distinct, meaningful acceptance scenarios', () => {
  const brief = { scope: 'Add search', scenarios: [{ id: 'found', expected: 'Shows a match' }, { id: 'empty', expected: 'Shows an empty state' }] };
  assert.doesNotThrow(() => requireChangeBrief(brief));
  for (const invalid of [
    { ...brief, scope: '  ' },
    { ...brief, scenarios: [brief.scenarios[0], brief.scenarios[0]] },
    { ...brief, scenarios: [{ id: '', expected: 'Shows a match' }] },
    { ...brief, scenarios: [{ id: 'found', expected: ' ' }] },
  ]) assert.throws(() => requireChangeBrief(invalid), error => error.code === 'invalid_change_brief');
});

const reviewedBrief = {
  outcome: 'Find matching records', scope: 'Search the project',
  scenarios: [{ id: 'empty', expected: 'The empty-state message appears' }],
  items: [
    { id: 'search', kind: 'requirement', text: 'Show whether any records match', areas: ['product'] },
    { id: 'empty', kind: 'acceptance-case', text: 'Show the empty state', areas: ['product'], requirement: 'search',
      conditions: 'No records match', action: 'Submit the search', expected: 'The empty-state message appears', caseKind: 'boundary' },
  ],
};

test('acceptance cases map to the exact brief requirements and preserve observable outcomes', () => {
  const read = readReviewedBrief(reviewedBrief, ['product']);
  assert.deepEqual(briefCoverage(read), { uncovered: [], untagged: [], open: [] });
  const items = [...reviewedBrief.items, { id: 'retry', kind: 'requirement', text: 'Users can retry', areas: [] }];
  assert.deepEqual(briefCoverage(readReviewedBrief({ ...reviewedBrief, items }, ['product'])),
    { uncovered: ['retry'], untagged: ['retry'], open: [] });
  const scenarios = [{ id: 'empty', expected: 'No message appears' }];
  assert.throws(() => readReviewedBrief({ ...reviewedBrief, scenarios }, ['product']), error => error.code === 'invalid_reviewed_cases');
});

test('a new brief revision invalidates later reviews only when the reviewed content changes', async () => {
  const saved = [];
  const invalidated = [];
  const tx = { async unsafe(sql, args) {
    if (sql.includes('select revision,digest')) return saved.length ? [saved.at(-1)] : [];
    if (sql.includes('insert into bp_brief_revisions')) {
      saved.push({ revision: args[2], digest: args[9], artifactRevisionId: args[12] });
    }
    if (sql.includes('update bp_stage_rounds')) invalidated.push(JSON.parse(args[2]));
    return [];
  } };
  const save = (revisionId, content) => saveReviewedBrief(tx, { projectId: 'project', threadId: 'request' },
    'pm', `source-${revisionId}`, { artifactId: 'brief', revisionId }, content, ['product']);
  assert.deepEqual(await save('one', reviewedBrief), { revision: 1, changed: true });
  assert.deepEqual(await save('one', reviewedBrief), { revision: 1, changed: false });
  assert.deepEqual(await save('two', { ...reviewedBrief, items: [...reviewedBrief.items].reverse() }), { revision: 2, changed: false });
  assert.deepEqual(await save('three', { ...reviewedBrief, scope: 'Search active records only' }), { revision: 3, changed: true });
  assert.deepEqual(invalidated, [['brief', 'design', 'implementation', 'verification', 'release']]);
});
