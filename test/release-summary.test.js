import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-release-summary-'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--outDir', directory, resolve('deploy/openbot/product/release-summary.ts')]);
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { releaseSummary } = await import(pathToFileURL(join(directory, 'release-summary.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

test('release summary exposes only the verified target, candidate and receipt', () => {
  const evidence = { target: 'staging', candidateRevision: 'abc', receipt: 'r1', verified: true };
  assert.deepEqual(releaseSummary({ ...evidence, secret: 'hidden' }), evidence);
});

test('release summary omits unverified or malformed evidence', () => {
  for (const payload of [null, [], 'x', {}, { target: 'staging', candidateRevision: 'abc', receipt: 'r1', verified: false },
    { target: 'staging', candidateRevision: 'abc', receipt: 1, verified: true }, { target: 'staging', receipt: 'r1', verified: true }]) {
    assert.equal(releaseSummary(payload), undefined);
  }
});
