import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-confidence-'));
const source = join(directory, 'source');
await mkdir(source, { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
await copyFile(resolve('deploy/openbot/product/confidence.ts'), join(source, 'confidence.ts'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', directory, join(source, 'confidence.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const lib = await import(pathToFileURL(join(directory, 'confidence.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const { validateAssessment, needsClarification, canReassess, SCORE_THRESHOLD } = lib;
const ok = (extra = {}) => ({ role: 'qa', author: 'qa', score: 8, explanation: 'Every case has an observable result.', items: ['r1'], inputDigest: 'a'.repeat(64), ...extra });

test('a score is an integer from 0 through 10 and the threshold is 8', () => {
  assert.equal(SCORE_THRESHOLD, 8);
  for (const score of [0, 5, 10]) assert.equal(validateAssessment(ok({ score })).ok, true, String(score));
  for (const score of [-1, 11, 7.5, '8', null, undefined, Number.NaN]) assert.equal(validateAssessment(ok({ score })).error, 'invalid-score', String(score));
});

test('a missing score or a score below 8 without an actionable explanation gets a correction request', () => {
  assert.equal(validateAssessment(ok({ score: undefined })).correction, 'Send a score from 0 to 10.');
  const vague = validateAssessment(ok({ score: 6, explanation: 'meh' }));
  assert.equal(vague.error, 'explanation-required');
  assert.match(vague.correction, /what must change/i);
  assert.equal(validateAssessment(ok({ score: 6, explanation: 'The no-results case has no expected result; add one.' })).ok, true);
  assert.equal(validateAssessment(ok({ score: 9, explanation: '' })).error, 'explanation-required', 'every score is explained');
});

test('an assessment names the items it assessed and an input digest', () => {
  assert.equal(validateAssessment(ok({ items: [] })).error, 'items-required');
  assert.equal(validateAssessment(ok({ inputDigest: 'short' })).error, 'digest-required');
});

test('a clarification opens below 8 and not at 8', () => {
  assert.equal(needsClarification(7), true);
  assert.equal(needsClarification(8), false);
  assert.equal(needsClarification(10), false);
});

test('only the reporting bot reassesses, with a changed input digest and a basis', () => {
  const previous = { role: 'qa', author: 'qa', inputDigest: 'a'.repeat(64) };
  const next = ok({ inputDigest: 'b'.repeat(64), basis: 'revised-work' });
  assert.equal(canReassess(previous, next).ok, true);
  assert.equal(canReassess(previous, { ...next, author: 'pm' }).error, 'not-the-reporter');
  assert.equal(canReassess(previous, { ...next, inputDigest: previous.inputDigest }).error, 'unchanged-input');
  assert.equal(canReassess(previous, { ...next, basis: undefined }).error, 'basis-required');
  assert.equal(canReassess(previous, { ...next, basis: 'persuasion' }).error, 'basis-required');
});
