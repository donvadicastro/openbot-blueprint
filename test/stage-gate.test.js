import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-stage-gate-'));
const source = join(directory, 'source');
await mkdir(source, { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
await mkdir(join(source, 'contract'), { recursive: true });
for (const name of ['stage-gate.ts', 'access.ts']) await copyFile(resolve('deploy/openbot/product', name), join(source, name));
await copyFile(resolve('src/types.ts'), join(source, 'contract/types.ts'));
await copyFile(resolve('src/readiness.ts'), join(source, 'contract/readiness.ts'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', directory, join(source, 'stage-gate.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const lib = await import(pathToFileURL(join(directory, 'stage-gate.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const { stageMean, evaluateStage } = lib;
const people = (...scores) => scores.map((score, i) => ({ role: `r${i}`, slot: i < 2 ? 'minimum' : 'added', state: 'scored', score }));
const facts = (scores, extra = {}) => ({
  stage: 'brief', round: 1, minimumRoles: ['r0', 'r1'], participants: scores.map((score, i) => ({ role: `r${i}`, slot: i < 2 ? 'minimum' : 'added', state: score === null ? 'awaiting' : 'scored' })),
  assessments: scores.flatMap((score, i) => score === null ? [] : [{ role: `r${i}`, score, sequence: i }]),
  findings: [], reviewsComplete: true, acknowledgment: null, withdrawn: false, ...extra,
});

test('the mean is unrounded: 8.00 passes, 7.99 fails, 9-8-7 passes, 8-8-7 fails', () => {
  assert.equal(stageMean([8, 8]).mean, 8);
  assert.equal(evaluateStage(facts([8, 8])).meanPasses, true);
  assert.equal(evaluateStage(facts([9, 8, 7])).meanPasses, true);
  assert.equal(evaluateStage(facts([8, 8, 7])).meanPasses, false);
  // 7.99 can only arise from many participants: 799 of 100 scoring 8 each except enough 7s
  const many = Array(100).fill(8); for (let i = 0; i < 1; i++) many[i] = 7;
  const result = evaluateStage(facts(many));
  assert.equal(result.mean, 7.99);
  assert.equal(result.meanPasses, false);
  assert.equal(evaluateStage(facts([10, 6])).meanPasses, true, 'one score below 8 can still pass on the mean');
});

test('a missing score holds the stage and the mean is not computed from the others', () => {
  const result = evaluateStage(facts([9, 9, null]));
  assert.deepEqual(result.missing, ['r2']);
  assert.equal(result.mean, null);
  assert.ok(result.blockers.includes('missing-score'));
  assert.equal(result.readyForUser, false);
});

test('the latest assessment of each participant counts and earlier ones do not', () => {
  const f = facts([6, 9]);
  f.assessments.push({ role: 'r0', score: 9, sequence: 10 });
  assert.equal(evaluateStage(f).mean, 9);
});

test('an open blocking finding blocks at any mean, a non-blocking one does not', () => {
  assert.ok(evaluateStage(facts([10, 10], { findings: [{ id: 'f1', blocking: true, open: true }] })).blockers.includes('blocking-finding'));
  assert.equal(evaluateStage(facts([10, 10], { findings: [{ id: 'f1', blocking: true, open: false }] })).readyForUser, true);
  assert.equal(evaluateStage(facts([10, 10], { findings: [{ id: 'f1', blocking: false, open: true }] })).readyForUser, true);
});

test('incomplete required reviews and an unavailable minimum participant hold the stage', () => {
  assert.ok(evaluateStage(facts([9, 9], { reviewsComplete: false })).blockers.includes('review-incomplete'));
  const f = facts([9, 9]); f.participants[1].state = 'unavailable'; f.assessments = f.assessments.filter(a => a.role !== 'r1');
  const result = evaluateStage(f);
  assert.ok(result.blockers.includes('participant-unavailable'));
  assert.equal(result.readyForUser, false);
});

test('removed and substituted participants are outside the mean', () => {
  const f = facts([9, 9, 3]); f.participants[2].state = 'removed';
  assert.equal(evaluateStage(f).mean, 9);
});

test('the stage advances only with a matching acknowledgment for this round, and a stale or foreign one does not count', () => {
  assert.equal(evaluateStage(facts([9, 9])).advanced, false);
  assert.ok(evaluateStage(facts([9, 9])).blockers.includes('no-acknowledgment'));
  assert.equal(evaluateStage(facts([9, 9], { acknowledgment: { entryId: 'a1', round: 1 } })).advanced, true);
  const stale = evaluateStage(facts([9, 9], { acknowledgment: { entryId: 'a1', round: 0 } }));
  assert.equal(stale.advanced, false);
  assert.ok(stale.blockers.includes('stale-acknowledgment'));
});

test('the acknowledgment never overrides a failing mean or a withdrawal', () => {
  const ack = { entryId: 'a1', round: 1 };
  assert.equal(evaluateStage(facts([8, 8, 7], { acknowledgment: ack })).advanced, false);
  const withdrawn = evaluateStage(facts([9, 9], { acknowledgment: ack, withdrawn: true }));
  assert.equal(withdrawn.advanced, false);
  assert.ok(withdrawn.blockers.includes('withdrawn'));
});

test('a stage with no participants never passes', () => {
  assert.equal(evaluateStage(facts([])).advanced, false);
  assert.ok(evaluateStage(facts([])).blockers.includes('no-participants'));
});

// A stand-in for the projections. Statements are routed by the tag comment that starts each one.
function gateDatabase({ round = { round: 1, artifactId: 'a1', artifactRevisionId: 'r2' }, participants, assessments, findings = [], acknowledgment = [], withdrawn = [], cases = [] }) {
  const rows = { round: round ? [round] : [], participants, assessments, findings, acknowledgment, withdrawn, cases };
  return { async unsafe(sql) { const tag = /\/\*gate:(\w+)\*\//.exec(sql)?.[1]; return rows[tag] ?? []; } };
}
const roster = [{ role: 'pm', slot: 'minimum', state: 'awaiting' }, { role: 'qa', slot: 'minimum', state: 'awaiting' }];
const scoredBy = (pm, qa, revision = 'r2') => [{ role: 'pm', score: pm, sequence: '1', revision }, { role: 'qa', score: qa, sequence: '2', revision }];
const thread = { projectId: 'p1', threadId: 't1' };

test('the reader returns the round, revision and case ids when the stage advanced', async () => {
  const db = gateDatabase({ participants: roster, assessments: scoredBy(9, 8), acknowledgment: [{ entryId: 'e9', round: 1 }], cases: [{ caseIds: ['c1', 'c2'] }, { caseIds: ['c2'] }] });
  const result = await lib.requireStageAdvanced(db, thread, 'brief');
  assert.deepEqual({ ...result }, { stage: 'brief', round: 1, artifactId: 'a1', artifactRevisionId: 'r2', caseIds: ['c1', 'c2'], mean: 8.5 });
});

test('the reader refuses with the unmet condition and never uses a stored value', async () => {
  const refusal = async facts => lib.requireStageAdvanced(gateDatabase({ participants: roster, ...facts }), thread, 'brief');
  await assert.rejects(refusal({ assessments: scoredBy(9, 6), acknowledgment: [{ entryId: 'e9', round: 1 }] }), /below 8/);
  await assert.rejects(refusal({ assessments: scoredBy(9, 8) }), /not acknowledged/);
  await assert.rejects(refusal({ assessments: scoredBy(9, 8), acknowledgment: [{ entryId: 'e9', round: 1 }], findings: [{ id: 'f', blocking: true, open: true }] }), /blocking finding/);
  await assert.rejects(refusal({ assessments: scoredBy(9, 8, 'r1'), acknowledgment: [{ entryId: 'e9', round: 1 }] }), /current revision/);
  await assert.rejects(refusal({ assessments: scoredBy(9, 8), acknowledgment: [{ entryId: 'e9', round: 1 }], withdrawn: [{ one: 1 }] }), /withdrawn/);
  await assert.rejects(lib.requireStageAdvanced(gateDatabase({ round: null, participants: roster, assessments: [] }), thread, 'brief'), /no open review round/);
});
