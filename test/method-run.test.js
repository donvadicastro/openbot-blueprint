import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const dir = await mkdtemp(join(tmpdir(), 'openbot-method-run-'));
const source = join(dir, 'deploy', 'workspace-provider');
await mkdir(source, { recursive: true });
await mkdir(join(dir, 'src'), { recursive: true });
await writeFile(join(dir, 'package.json'), '{"type":"module"}');
await copyFile(resolve('deploy/workspace-provider/method-run.ts'), join(source, 'method-run.ts'));
await copyFile(resolve('src/types.ts'), join(dir, 'src', 'types.ts'));
await copyFile(resolve('src/readiness.ts'), join(dir, 'src', 'readiness.ts'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node',
  '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
  '--rootDir', dir, '--outDir', join(dir, 'out'), join(source, 'method-run.ts')], { stdio: 'pipe' });
const { materializeMethod, runInstalledMethod, installedMethodsFromBlueprint } =
  await import(pathToFileURL(join(dir, 'out', 'deploy', 'workspace-provider', 'method-run.js')).href);
test.after(() => rm(dir, { recursive: true, force: true }));

const method = { tool: 'audit', version: '10.9.9',
  template: { argv: ['/usr/bin/npm', 'audit', '--json', '--prefix', '{path}'], parameters: [{ id: 'path', pattern: '[a-z/]+' }] } };

test('a method renders only its fixed template with declared, pattern-matched parameters', () => {
  const { argv, parameterDigest } = materializeMethod(method, { path: 'app/server' });
  assert.deepEqual(argv, ['/usr/bin/npm', 'audit', '--json', '--prefix', 'app/server']);
  assert.match(parameterDigest, /^[a-f0-9]{64}$/);
  assert.throws(() => materializeMethod(method, { path: '../x; rm' }), /Invalid method parameters/);
  assert.throws(() => materializeMethod(method, { path: 'app', extra: 'x' }), /Invalid installed method template/);
  assert.throws(() => materializeMethod(method, null), /Invalid method parameters/);
  assert.throws(() => materializeMethod({ ...method, template: { ...method.template, argv: ['npm', '{path}'] } }, { path: 'a' }), /Invalid installed method template/);
});

test('a completed run returns the tool, version and digests; an incomplete run returns no evidence', async () => {
  const ran = [];
  const done = await runInstalledMethod(method, { path: 'app' }, async argv => { ran.push(argv); return { status: 'completed', exitCode: 0, stdout: 'ok', stderr: '' }; });
  assert.equal(done.tool, 'audit');
  assert.equal(done.version, '10.9.9');
  assert.equal(done.exitCode, 0);
  assert.match(done.resultDigest, /^[a-f0-9]{64}$/);
  const again = await runInstalledMethod(method, { path: 'app' }, async () => ({ status: 'completed', exitCode: 0, stdout: 'ok', stderr: '' }));
  assert.equal(again.resultDigest, done.resultDigest);
  const other = await runInstalledMethod(method, { path: 'app' }, async () => ({ status: 'completed', exitCode: 1, stdout: 'ok', stderr: '' }));
  assert.notEqual(other.resultDigest, done.resultDigest);
  assert.deepEqual(await runInstalledMethod(method, { path: 'app' }, async () => ({ status: 'timeout' })), { status: 'timeout' });
});

test('installed methods come from the blueprint with the version the toolchain pins', async () => {
  const { readFile } = await import('node:fs/promises');
  const blueprint = JSON.parse(await readFile('blueprints/software-development/blueprint.json', 'utf8'));
  const installed = installedMethodsFromBlueprint(blueprint);
  assert.deepEqual(installed.map(method => [method.tool, method.version]).sort(),
    [['dependency-audit', blueprint.business.initialization.workspace.toolchain.node.version], ['pattern-scan', '15.2.0'], ['spec-workflow', '1.5.1']]);
  for (const method of installed) assert.ok(method.template.argv[0].startsWith('/'));
  const noToolchain = structuredClone(blueprint);
  delete noToolchain.business.initialization.workspace.toolchain.tools;
  assert.throws(() => installedMethodsFromBlueprint(noToolchain), /no pinned toolchain entry/);
});
