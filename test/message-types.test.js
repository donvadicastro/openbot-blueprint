import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-message-types-'));
const source = join(directory, 'source');
await mkdir(join(source, 'contract'), { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
await copyFile(resolve('deploy/openbot/product/message-types.ts'), join(source, 'message-types.ts'));
for (const name of ['types.ts', 'schema.ts', 'readiness.ts']) await copyFile(resolve('src', name), join(source, 'contract', name));
execFileSync(resolve('node_modules/.bin/tsc'), [
  '--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node',
  '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
  '--rootDir', source, '--outDir', directory, join(source, 'message-types.ts'),
], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { renderSummaryLine, composeSummary, checkMessage, MESSAGE_LIMITS } = await import(pathToFileURL(join(directory, 'message-types.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const business = JSON.parse(await readFile('blueprints/software-development/blueprint.json', 'utf8')).business;
const types = business.messageTypes;
const bot = role => ({ kind: 'bot', role });
const user = { kind: 'user' };
const assessment = (score = 8) => ({ type: 'confidence-assessment', payload: { stage: 'brief', round: 2, score, explanation: 'The cases cover the scope.', items: ['req-1'], inputDigest: 'a'.repeat(64) } });
const send = (overrides = {}) => checkMessage({
  types, roles: business.roles.map(role => role.id), sender: bot('qa'), recipients: [bot('team-lead')],
  summary: '[confidence-assessment] stage=brief; round=2; score=8', records: [assessment()], context: {}, ...overrides,
});

test('a gate-critical summary starts with the canonical line rendered from the declared fields', () => {
  const type = types.find(item => item.id === 'confidence-assessment');
  assert.equal(renderSummaryLine(type, assessment().payload), '[confidence-assessment] stage=brief; round=2; score=8');
  assert.equal(composeSummary(types, [assessment()], 'Coverage is complete.'), '[confidence-assessment] stage=brief; round=2; score=8\nCoverage is complete.');
  assert.equal(send().ok, true);
  assert.equal(send({ summary: '[confidence-assessment] stage=brief; round=2; score=8\nI checked every case.' }).ok, true);
});

test('a missing or altered canonical line is rejected with the rule and without echoing the payload', () => {
  for (const summary of ['I score this 8.', '[confidence-assessment] stage=brief; round=2; score=9', 'Looks good\n[confidence-assessment] stage=brief; round=2; score=8']) {
    const result = send({ summary });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'summary-not-canonical');
    assert.doesNotMatch(result.rule, /inputDigest|aaaa/);
  }
});

test('extra text that states a different value for a declared field is a contradiction, and the same value is not', () => {
  const canonical = '[confidence-assessment] stage=brief; round=2; score=8';
  for (const text of ['score: 9', 'My score is 9.', 'a score of 9 overall', 'round=3']) {
    const result = send({ summary: `${canonical}\n${text}` });
    assert.equal(result.code, 'summary-contradiction', text);
  }
  for (const text of ['score: 8', 'My score is 8.', 'stage is brief', 'the round of reviews went well']) {
    assert.equal(send({ summary: `${canonical}\n${text}` }).ok, true, text);
  }
});

test('a type that is not gate-critical needs only readable text', () => {
  const result = send({ sender: bot('pm'), recipients: [bot('team-lead')], summary: 'Please look at this.', records: [{ type: 'risk-note', payload: { decisionEntryId: 'e1', note: 'Cost may rise.' } }] });
  assert.equal(result.ok, true);
  assert.equal(send({ summary: '   ' }).code, 'summary-missing');
});

test('each record is validated against its declared schema', () => {
  assert.equal(send({ records: [assessment(11)], summary: '[confidence-assessment] stage=brief; round=2; score=11' }).code, 'payload-invalid');
  const missing = assessment(); delete missing.payload.items;
  assert.equal(send({ records: [missing] }).code, 'payload-invalid');
  assert.equal(send({ records: [{ type: 'no-such-type', payload: {} }] }).code, 'unknown-type');
  assert.equal(send({ records: [{ ...assessment(), payload: { ...assessment().payload, extra: 1 } }] }).code, 'payload-invalid');
});

test('the sender must be a producer and each bot recipient a consumer of the type', () => {
  assert.equal(send({ sender: user }).code, 'sender-not-producer');
  assert.equal(send({ sender: { kind: 'system' } }).code, 'sender-not-producer');
  assert.equal(send({ recipients: [bot('engineer')] }).code, 'recipient-not-consumer');
  assert.equal(send({ recipients: [bot('engineer')], context: { participants: ['engineer', 'qa'] } }).ok, true);
  const decision = { type: 'user-decision', payload: { scope: 'exports', decision: 'Use CSV only.', affectedRoles: ['qa'] } };
  const summary = '[user-decision] scope=exports';
  assert.equal(send({ sender: user, recipients: [bot('qa')], records: [decision], summary, context: { affectedRoles: ['qa'] } }).ok, true);
  assert.equal(send({ sender: user, recipients: [bot('engineer')], records: [decision], summary, context: { affectedRoles: ['qa'] } }).code, 'recipient-not-consumer');
  assert.equal(send({ sender: user, recipients: [bot('team-lead')], records: [decision], summary }).ok, true);
});

test('a user recipient is accepted only where the type names the user', () => {
  const result = { type: 'stage-result', payload: { stage: 'brief', round: 2, mean: 8.33, work: { artifactId: 'a', revisionId: 'r' }, participants: [{ role: 'pm', score: 9 }, { role: 'qa', score: 8 }, { role: 'engineer', score: 8 }] } };
  const summary = '[stage-result] stage=brief; round=2; mean=8.33';
  assert.equal(send({ sender: bot('team-lead'), recipients: [user], records: [result], summary }).ok, true);
  assert.equal(send({ sender: bot('team-lead'), recipients: [bot('qa')], records: [result], summary }).code, 'recipient-not-consumer');
  assert.equal(send({ sender: bot('qa'), recipients: [user], records: [result], summary }).code, 'sender-not-producer');
});

test('records and payload size are capped', () => {
  assert.equal(MESSAGE_LIMITS.maxRecords, 6);
  const note = { type: 'risk-note', payload: { decisionEntryId: 'e1', note: 'x' } };
  assert.equal(send({ sender: bot('pm'), summary: 'Many notes', records: Array(7).fill(note) }).code, 'too-many-records');
  const large = { type: 'risk-note', payload: { decisionEntryId: 'e1', note: 'x'.repeat(50_000) } };
  assert.equal(send({ sender: bot('pm'), summary: 'Large note', records: [large] }).code, 'payload-too-large');
  assert.equal(send({ sender: bot('pm'), summary: 'Custom cap', records: [note, note], limits: { maxRecords: 1, maxPayloadBytes: 49152 } }).code, 'too-many-records');
});

test('a message with several gate-critical records carries one canonical line for each, in order', () => {
  const ack = { type: 'stage-acknowledgment', payload: { stage: 'brief', round: 2 } };
  const decision = { type: 'user-decision', payload: { scope: 'exports', decision: 'Use CSV only.' } };
  const lines = '[stage-acknowledgment] stage=brief; round=2\n[user-decision] scope=exports';
  assert.equal(send({ sender: user, recipients: [bot('pm'), bot('team-lead')], records: [ack, decision], summary: lines, context: { previousOwner: 'pm', affectedRoles: ['pm'] } }).ok, true);
  const swapped = '[user-decision] scope=exports\n[stage-acknowledgment] stage=brief; round=2';
  assert.equal(send({ sender: user, recipients: [bot('team-lead')], records: [ack, decision], summary: swapped }).code, 'summary-not-canonical');
});
