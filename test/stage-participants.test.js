import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-stage-participants-'));
const source = join(directory, 'source');
await mkdir(source, { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
await copyFile(resolve('deploy/openbot/product/stage-participants.ts'), join(source, 'stage-participants.ts'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', directory, join(source, 'stage-participants.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const lib = await import(pathToFileURL(join(directory, 'stage-participants.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const { proposeParticipants, changeParticipants, substituteUnavailable, markUnavailable } = lib;
const roster = ['pm', 'qa', 'engineer', 'architect', 'security'];
const base = () => proposeParticipants({ minimumRoles: ['pm', 'qa'], proposal: [{ role: 'architect', reason: 'Touches the data model.' }], roster });

test('the proposal merges with the fixed minimum and keeps the reason for each added role', () => {
  const { participants } = base();
  assert.deepEqual(participants.map(p => [p.role, p.slot]), [['pm', 'minimum'], ['qa', 'minimum'], ['architect', 'added']]);
  assert.match(participants[2].reason, /data model/);
  assert.ok(participants.every(p => p.state === 'awaiting'));
});

test('a role outside the roster or without a reason is refused, and a duplicate of the minimum is not added twice', () => {
  assert.equal(proposeParticipants({ minimumRoles: ['pm'], proposal: [{ role: 'ghost', reason: 'x' }], roster }).error, 'unknown-role');
  assert.equal(proposeParticipants({ minimumRoles: ['pm'], proposal: [{ role: 'qa', reason: '  ' }], roster }).error, 'reason-required');
  assert.equal(proposeParticipants({ minimumRoles: ['pm'], proposal: [{ role: 'pm', reason: 'again' }], roster }).participants.length, 1);
});

test('the user can add a participant and remove a non-minimum one, with actor and reason recorded', () => {
  const added = changeParticipants(base().participants, { add: ['security'], remove: [], actor: { kind: 'user', ref: 'u1' }, reason: 'Handles credentials.', roster, minimumRoles: ['pm', 'qa'] });
  assert.deepEqual(added.participants.map(p => p.role), ['pm', 'qa', 'architect', 'security']);
  const removed = changeParticipants(added.participants, { add: [], remove: ['architect'], actor: { kind: 'user', ref: 'u1' }, reason: 'Not needed.', roster, minimumRoles: ['pm', 'qa'] });
  const gone = removed.participants.find(p => p.role === 'architect');
  assert.equal(gone.state, 'removed');
  assert.deepEqual([gone.changedBy, gone.changeReason], [{ kind: 'user', ref: 'u1' }, 'Not needed.']);
});

test('removing a minimum participant is refused', () => {
  const result = changeParticipants(base().participants, { add: [], remove: ['qa'], actor: { kind: 'user', ref: 'u1' }, reason: 'Skip QA.', roster, minimumRoles: ['pm', 'qa'] });
  assert.equal(result.error, 'minimum-participant');
});

test('a change needs a reason and a known role', () => {
  assert.equal(changeParticipants(base().participants, { add: ['security'], remove: [], actor: { kind: 'user', ref: 'u1' }, reason: '', roster, minimumRoles: [] }).error, 'reason-required');
  assert.equal(changeParticipants(base().participants, { add: ['ghost'], remove: [], actor: { kind: 'user', ref: 'u1' }, reason: 'x', roster, minimumRoles: [] }).error, 'unknown-role');
});

test('an unavailable minimum participant can only be substituted by a qualified role', () => {
  const unavailable = markUnavailable(base().participants, 'qa', 'Out of service.', { kind: 'bot', ref: 'qa' });
  assert.equal(unavailable.find(p => p.role === 'qa').state, 'unavailable');
  assert.equal(substituteUnavailable(unavailable, { role: 'qa', substitute: 'security', qualified: ['engineer'], reason: 'Covers QA.', actor: { kind: 'user', ref: 'u1' } }).error, 'not-qualified');
  assert.equal(substituteUnavailable(base().participants, { role: 'qa', substitute: 'engineer', qualified: ['engineer'], reason: 'x', actor: { kind: 'user', ref: 'u1' } }).error, 'not-unavailable');
  const done = substituteUnavailable(unavailable, { role: 'qa', substitute: 'engineer', qualified: ['engineer'], reason: 'Covers QA.', actor: { kind: 'user', ref: 'u1' } });
  const roles = Object.fromEntries(done.participants.map(p => [p.role, p]));
  assert.equal(roles.qa.state, 'substituted');
  assert.equal(roles.engineer.slot, 'minimum');
  assert.equal(roles.engineer.substitutes, 'qa');
});

test('a participant added in the middle of a round counts from then on', () => {
  const added = changeParticipants(base().participants, { add: ['security'], remove: [], actor: { kind: 'bot', ref: 'lead' }, reason: 'New risk.', roster, minimumRoles: ['pm', 'qa'] });
  assert.equal(added.participants.find(p => p.role === 'security').state, 'awaiting');
});
