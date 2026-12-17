import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, cp, mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const directory = await mkdtemp(join(tmpdir(), 'openbot-native-action-'));
const source = join(directory, 'source');
const output = join(directory, 'out');
await cp(resolve('deploy/openbot/product'), source, { recursive: true });
await mkdir(join(source, 'contract'), { recursive: true });
for (const name of ['types.ts', 'readiness.ts']) await copyFile(resolve('src', name), join(source, 'contract', name));
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', output, join(source, 'native-action.ts')]);
const { requireNativeWorkspaceAction } = await import(pathToFileURL(join(output, 'native-action.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

test('workspace actions require a server-bound active native run and assignment', async () => {
  const actor = { id: 'owner', role: 'user' }, run = { actorId: 'owner', botId: 'bot', threadId: 'thread', runId: 'native-run' };
  const project = { id: 'project', permissions: ['read', 'work'], state: 'Operational' };
  let active = true;
  const tx = { async unsafe(sql, params) {
    if (sql.includes('select assignment_id')) return [{ assignmentId: 'assignment' }];
    if (sql.includes('from intelligence_channel_mappings')) return [{ channelId: 'channel' }];
    if (sql.includes('from group_bot_threads')) return [];
    if (sql.includes('from bp_conversations')) { assert.equal(params[3], 'assignment'); return [{ projectId: 'project', assignmentId: 'assignment' }]; }
    if (sql.includes('from bp_projects')) return [project];
    if (sql.includes('from bp_native_action_runs')) return active ? [{ actionId: 'implement', assignmentId: 'assignment', operationKey: 'op', tool: 'workspace-edit' }] : [];
    throw Error('Unexpected query');
  } };
  assert.equal((await requireNativeWorkspaceAction(tx, actor, run)).operationKey, 'op');
  active = false;
  await assert.rejects(requireNativeWorkspaceAction(tx, actor, run), error => error.code === 'action_not_found');
  await assert.rejects(requireNativeWorkspaceAction(tx, actor, { ...run, runId: undefined }), error => error.code === 'action_not_found');
});
