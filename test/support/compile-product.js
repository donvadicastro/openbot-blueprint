import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

// Compiles product modules with tsc (strict, NodeNext) into a temp folder and imports the entry module.
export async function compileProduct(entry, extra = []) {
  const directory = await mkdtemp(join(tmpdir(), `blueprint-${entry}-`));
  const source = join(directory, 'source');
  await mkdir(join(source, 'contract'), { recursive: true });
  await writeFile(join(source, 'package.json'), '{"type":"module"}');
  for (const name of [`${entry}.ts`, 'access.ts', ...extra]) await copyFile(resolve('deploy/openbot/product', name), join(source, name));
  for (const name of ['types.ts', 'readiness.ts', 'schema.ts']) await copyFile(resolve('src', name), join(source, 'contract', name));
  execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext',
    '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', directory, join(source, `${entry}.ts`)], { stdio: 'pipe' });
  await writeFile(join(directory, 'package.json'), '{"type":"module"}');
  test.after(() => rm(directory, { recursive: true, force: true }));
  return import(pathToFileURL(join(directory, `${entry}.js`)).href);
}
