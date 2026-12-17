import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-bot-memory-'));
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', resolve('deploy/openbot/product'), '--outDir', directory,
  resolve('deploy/openbot/product/bot-memory.ts')]);
await mkdir(join(directory, 'contract'), { recursive: true });
for (const name of ['types.js', 'schema.js', 'readiness.js']) {
  await copyFile(resolve('dist/src', name), join(directory, 'contract', name));
}
const { loadBotMemory, validateMemoryText } = await import(pathToFileURL(join(directory, 'bot-memory.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const example = { problem: 'Retry reports omit a cause', resolution: 'Include the last observed cause', appliesWhen: 'Reporting a retry' };

test('memory describes a recurring problem and resolution within all content limits', () => {
  assert.equal(validateMemoryText(example, 500).guidance, 'Retry reports omit a cause → Include the last observed cause');
  for (const invalid of [
    { appliesWhen: ' ' },
    { resolution: 'x'.repeat(500) },
    { problem: 'Notify someone@example.test' },
    { reason: 'api_key=temporary-test-key' },
  ]) assert.throws(() => validateMemoryText({ ...example, ...invalid }, 500), error => error.code === 'invalid_memory');
});

test('the loader returns every active entry for the one authenticated assignment', async () => {
  const entries = Array.from({ length: 50 }, (_, id) => ({ id, guidance: example.resolution, revision: 1 }));
  const tx = { async unsafe(sql, args) {
    assert.deepEqual(args, ['team', 'qa']);
    assert.match(sql, /e\.project_id=\$1 and e\.assignment_id=\$2 and r\.change_kind<>'removed'/);
    assert.doesNotMatch(sql, /limit|channel_memberships/);
    return entries;
  } };
  assert.deepEqual(await loadBotMemory(tx, 'team', 'qa'), entries);
  await assert.rejects(loadBotMemory({ unsafe: async () => { throw new Error('private connection details'); } }, 'team', 'qa'),
    error => error.code === 'memory_unavailable' && !error.message.includes('private'));
});
