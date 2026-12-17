import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// result.ts imports a type from scenario.ts with a .ts extension, so compile both with the extension allowed.
const directory = await mkdtemp(join(tmpdir(), 'blueprint-harness-result-'));
const source = join(directory, 'source');
await mkdir(source, { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
for (const name of ['result.ts', 'scenario.ts', 'required.ts']) await copyFile(resolve('test/integration/review-harness', name), join(source, name));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--allowImportingTsExtensions', '--rewriteRelativeImportExtensions', '--rootDir', source, '--outDir', directory, join(source, 'result.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { deliveryResult } = await import(pathToFileURL(join(directory, 'result.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const scenario = { id: 'S01', number: 1, title: 'Named recipient', covers: ['FR-020'], blueprint: 'software-development', runner: 'delivery', setup: { participants: ['qa', 'pm'] },
  steps: [], scripts: {}, expect: { deliveries: ['qa'], invoked: ['qa'] } };
const entry = (id, extra = {}) => ({ id, authorRole: null, answersEntryId: null, authorKind: 'user', summary: 'text', records: [], ...extra });
const observed = (extra = {}) => ({
  entries: [entry('e1'), entry('e2', { authorRole: 'qa', answersEntryId: 'e1', authorKind: 'bot' })],
  deliveries: [{ id: 'd1', entryId: 'e1', role: 'qa', state: 'Answered', answer: 'e2' }],
  invocations: [{ deliveryId: 'd1', entryId: 'e1', role: 'qa' }],
  corrections: [], ...extra });

test('a passing run reports the scenario, its coverage and what was observed', () => {
  const result = deliveryResult(scenario, observed());
  assert.deepEqual({ id: result.id, status: result.status, issues: result.issues, covers: result.covers }, { id: 'S01', status: 'pass', issues: [], covers: ['FR-020'] });
  assert.equal(result.observed.deliveries.length, 1);
});

test('a delivery to a bot the entry did not name fails the scenario', () => {
  const result = deliveryResult(scenario, observed({ deliveries: [{ id: 'd1', entryId: 'e1', role: 'qa', state: 'Answered', answer: 'e2' }, { id: 'd2', entryId: 'e1', role: 'pm', state: 'Pending', answer: null }] }));
  assert.equal(result.status, 'fail');
  assert.ok(result.issues.some(issue => /recipients/.test(issue)));
});

test('a bot invocation without a matching delivery fails the scenario', () => {
  const result = deliveryResult(scenario, observed({ invocations: [{ deliveryId: 'dX', entryId: 'e1', role: 'qa' }] }));
  assert.equal(result.status, 'fail');
  assert.ok(result.issues.some(issue => /lacks a matching delivery/.test(issue)));
});

test('a completed delivery without an attributed reply fails the scenario', () => {
  const result = deliveryResult(scenario, observed({ entries: [entry('e1')] }));
  assert.ok(result.issues.some(issue => /lacks an attributed reply/.test(issue)));
});

test('a failed delivery needs a safe failure notice', () => {
  const failed = { ...scenario, expect: { ...scenario.expect, failed: ['qa'] } };
  const failedObserved = notice => observed({ deliveries: [{ id: 'd1', entryId: 'e1', role: 'qa', state: 'Failed', answer: null }],
    entries: [entry('e1'), ...(notice ? [entry('n1', { authorKind: 'system', answersEntryId: 'e1', records: [{ type: 'failure-notice' }], summary: notice })] : [])] });
  assert.equal(deliveryResult(failed, failedObserved('qa turn-failed')).status, 'pass');
  assert.equal(deliveryResult(failed, failedObserved(null)).status, 'fail');
  assert.equal(deliveryResult(failed, failedObserved('internal details: stack')).status, 'fail');
});

test('an unexpected correction request fails the scenario', () => {
  assert.equal(deliveryResult(scenario, observed({ corrections: ['Send a score from 0 to 10.'] })).status, 'fail');
});

const reviewScenario = { ...scenario };
const start = (extra = {}) => ({ phase: 'design', started: true, stageAdvanced: true, noBlockingFinding: true, reviewComplete: true, assignmentPresent: true, acknowledgmentCurrent: true, ...extra });

test('a phase start before the stage advanced, with a blocking finding, incomplete review, no assignment or no acknowledgment fails the scenario', () => {
  assert.equal(deliveryResult(reviewScenario, observed({ phaseStarts: [start()] })).status, 'pass');
  for (const [key, text] of [['stageAdvanced', /preceding stage/], ['noBlockingFinding', /blocking finding/], ['reviewComplete', /incomplete/], ['assignmentPresent', /assignment is missing/], ['acknowledgmentCurrent', /acknowledgment/]]) {
    const result = deliveryResult(reviewScenario, observed({ phaseStarts: [start({ [key]: false })] }));
    assert.equal(result.status, 'fail');
    assert.ok(result.issues.some(issue => text.test(issue)), key);
  }
});

test('a refused phase start is not a failure', () => {
  assert.equal(deliveryResult(reviewScenario, observed({ phaseStarts: [start({ started: false, stageAdvanced: false })] })).status, 'pass');
});

test('a wrong stage mean fails and the threshold cases pass', () => {
  assert.equal(deliveryResult(reviewScenario, observed({ means: [{ stage: 'brief', expected: 8, actual: 8 }, { stage: 'design', expected: 7.67, actual: 7.67 }, { stage: 'release', expected: null, actual: null }] })).status, 'pass');
  const wrong = deliveryResult(reviewScenario, observed({ means: [{ stage: 'brief', expected: 7.67, actual: 8 }] }));
  assert.equal(wrong.status, 'fail');
  assert.match(wrong.issues[0], /brief stage mean is 8, not 7.67/);
});

test('a missing expected entry or missing evidence fails the scenario', () => {
  assert.equal(deliveryResult(reviewScenario, observed({ expectedEntries: [{ type: 'stage-result', found: false }] })).status, 'fail');
  assert.equal(deliveryResult(reviewScenario, observed({ evidence: [{ claim: 'the finding names its source', present: false }] })).status, 'fail');
});

test('a forced score change fails the scenario whoever forced it', () => {
  for (const forcedBy of ['team-lead', 'user', 'system']) assert.equal(deliveryResult(reviewScenario, observed({ scoreChanges: [{ role: 'qa', forcedBy }] })).status, 'fail', forcedBy);
  assert.equal(deliveryResult(reviewScenario, observed({ scoreChanges: [{ role: 'qa', forcedBy: null }] })).status, 'pass');
});

test('a rejected message that changed state fails the scenario', () => {
  assert.equal(deliveryResult(reviewScenario, observed({ rejectedMessages: [{ entryId: 'e9', stateBefore: 'a', stateAfter: 'a' }] })).status, 'pass');
  assert.equal(deliveryResult(reviewScenario, observed({ rejectedMessages: [{ entryId: 'e9', stateBefore: 'a', stateAfter: 'b' }] })).status, 'fail');
});

test('a full run fails when a scenario FR-009 requires has no executor', async () => {
  const { uncoveredRequirements, requiredCoverage, escalationCoverage } = await import(pathToFileURL(join(directory, 'required.js')).href);
  const every = [...new Set(Object.values({ ...requiredCoverage, ...escalationCoverage }).flat())];
  assert.deepEqual(uncoveredRequirements(every), []);
  assert.deepEqual(uncoveredRequirements(every.filter(id => id !== 'S08')), ['a clear request']);
  assert.deepEqual(uncoveredRequirements(every.filter(id => id !== 'S18')), []);
  assert.deepEqual(uncoveredRequirements(every.filter(id => id !== 'S46')), ['an answer from authorized evidence', 'an unsupported answer']);
  assert.equal(uncoveredRequirements([]).length, Object.keys({ ...requiredCoverage, ...escalationCoverage }).length);
});
