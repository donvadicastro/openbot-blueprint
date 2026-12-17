import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, copyFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-user-decisions-'));
const source = join(directory, 'source');
await mkdir(source, { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
await copyFile(resolve('deploy/openbot/product/user-decisions.ts'), join(source, 'user-decisions.ts'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', directory, join(source, 'user-decisions.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const lib = await import(pathToFileURL(join(directory, 'user-decisions.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const { settleDecision, deliveryRoles, canNoteRisk, disputesDecision, openNextRound, acceptScoreFrom } = lib;
const decision = { id: 'd1', scope: 'exports', decision: 'CSV only.', affectedRoles: ['qa', 'engineer'] };

test('only the authorized user settles a decision and it is delivered to the affected roles and TEAM_LEAD', () => {
  assert.equal(settleDecision({ author: { kind: 'bot', ref: 'pm' }, ...decision }).error, 'user-only');
  const settled = settleDecision({ author: { kind: 'user', ref: 'u1' }, authorized: true, ...decision });
  assert.equal(settled.ok, true);
  assert.deepEqual(deliveryRoles(settled.decision, 'team-lead').sort(), ['engineer', 'qa', 'team-lead']);
  assert.equal(settleDecision({ author: { kind: 'user', ref: 'u1' }, authorized: false, ...decision }).error, 'user-only');
  assert.equal(settleDecision({ author: { kind: 'user', ref: 'u1' }, authorized: true, ...decision, decision: '   ' }).error, 'text-required');
});

test('a role may leave one risk note per decision and the note does not reopen it', () => {
  const notes = [{ decisionId: 'd1', role: 'qa' }];
  assert.equal(canNoteRisk(notes, { decisionId: 'd1', role: 'qa' }, decision).error, 'already-noted');
  assert.equal(canNoteRisk(notes, { decisionId: 'd1', role: 'engineer' }, decision).ok, true);
  assert.equal(canNoteRisk(notes, { decisionId: 'd1', role: 'release' }, decision).error, 'not-affected');
});

test('a finding that disputes a settled decision is refused and the role is told what to do', () => {
  const refused = disputesDecision({ item: 'd1', itemKind: 'decision' }, [decision]);
  assert.equal(refused.disputes, true);
  assert.match(refused.instruction, /incorporate it or post a single risk note/i);
  assert.equal(disputesDecision({ item: 'req-1', itemKind: 'requirement' }, [decision]).disputes, false);
});

test('a rejection opens the next round and earlier scores stop counting', () => {
  const next = openNextRound({ stage: 'brief', round: 2 }, 'Tighten the scope.');
  assert.deepEqual([next.round, next.direction, next.carriesScores], [3, 'Tighten the scope.', false]);
  assert.equal(openNextRound({ stage: 'brief', round: 1 }, '').error, 'direction-required');
});

test('there is no path that accepts a score from the user', () => {
  assert.equal(acceptScoreFrom({ kind: 'user', ref: 'u1' }).ok, false);
  assert.equal(acceptScoreFrom({ kind: 'system' }).ok, false);
  assert.equal(acceptScoreFrom({ kind: 'bot', ref: 'qa' }).ok, true);
});
