import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// The scripted scenario files for the review harness are data. These checks keep them consistent with the blueprint
// and with the gate arithmetic, so the harness runner only has to execute them.
const directory = await mkdtemp(join(tmpdir(), 'blueprint-review-scenarios-'));
const source = join(directory, 'source');
await mkdir(join(source, 'contract'), { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
for (const name of ['stage-gate.ts', 'access.ts']) await copyFile(resolve('deploy/openbot/product', name), join(source, name));
await copyFile(resolve('src/types.ts'), join(source, 'contract/types.ts'));
await copyFile(resolve('src/readiness.ts'), join(source, 'contract/readiness.ts'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', directory, join(source, 'stage-gate.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { stageMean } = await import(pathToFileURL(join(directory, 'stage-gate.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const folder = resolve('test/integration/review-harness/scenarios');
const files = (await readdir(folder)).filter(name => name.endsWith('.json')).sort();
const scenarios = await Promise.all(files.map(async name => ({ name, ...JSON.parse(await readFile(join(folder, name), 'utf8')) })));
const blueprint = JSON.parse(await readFile(resolve('blueprints/software-development/blueprint.json'), 'utf8')).business;
const types = new Map(blueprint.messageTypes.map(type => [type.id, type]));
const roles = new Set([...blueprint.roles.map(role => role.id), 'user']);
const BLOCKERS = ['no-participants', 'missing-score', 'participant-unavailable', 'mean-below-threshold', 'blocking-finding', 'review-incomplete', 'withdrawn', 'no-acknowledgment', 'stale-acknowledgment'];
const REQUIRED = Array.from({ length: 46 }, (_, index) => index + 1);

test('the scenario set covers quickstart scenarios 1 through 45 and S46, once each', () => {
  assert.deepEqual(scenarios.map(item => item.number), REQUIRED);
  assert.equal(new Set(scenarios.map(item => item.id)).size, scenarios.length);
  for (const item of scenarios) {
    assert.match(item.name, new RegExp(`^${String(item.number).padStart(2, '0')}-`), item.name);
    assert.equal(item.id, `S${String(item.number).padStart(2, '0')}`);
    assert.ok(item.title && item.covers?.length && item.steps?.length && item.expect, item.name);
    assert.ok(item.covers.every(ref => /^(FR|SC)-\d{3}$/.test(ref)), `${item.name} covers`);
  }
});

test('every posted message uses a declared type, a valid sender, and known recipients', () => {
  for (const item of scenarios) {
    const known = new Set([...roles, ...(item.setup.extraRoles ?? [])]);
    for (const [index, step] of item.steps.entries()) {
      assert.ok(step.actor && step.action, `${item.name} step ${index + 1}`);
      if (step.action !== 'post') continue;
      const type = types.get(step.type);
      assert.ok(type, `${item.name} step ${index + 1}: unknown type ${step.type}`);
      const actor = step.actor === 'user' ? 'user' : step.actor.replace(/^bot:/, '');
      assert.ok(known.has(actor) || actor === 'system', `${item.name} step ${index + 1}: unknown sender ${actor}`);
      const allowed = actor === 'user' || actor === 'system' ? type.producers.includes(actor)
        : type.producers.some(token => token === actor || token === 'any-role' || token === 'previous-owner');
      assert.ok(allowed, `${item.name} step ${index + 1}: ${actor} cannot send ${step.type}`);
      assert.ok(step.to?.length && step.to.every(role => known.has(role)), `${item.name} step ${index + 1}: recipients`);
      if (step.payload) for (const key of Object.keys(step.payload)) assert.ok(key in type.schema.properties, `${item.name} step ${index + 1}: ${step.type} has no field ${key}`);
    }
  }
});

test('every roster role a scenario names exists in the blueprint or is declared as an extra role', () => {
  for (const item of scenarios) {
    const known = new Set([...roles, ...(item.setup.extraRoles ?? [])]);
    for (const role of item.setup.participants ?? []) assert.ok(known.has(role), `${item.name}: ${role}`);
  }
});

test('every expected mean agrees with the unrounded gate arithmetic, and 8.00 passes while 7.67 fails', () => {
  let counted = 0;
  const visit = (value, name) => {
    if (Array.isArray(value)) return value.forEach(entry => visit(entry, name));
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value.scores) && 'passes' in value && !value.unscored) {
      const { mean, passes } = stageMean(value.scores);
      assert.equal(passes, value.passes, `${name} ${value.scores}`);
      assert.equal(Number(mean.toFixed(2)), value.mean, `${name} ${value.scores}`);
      counted += 1;
    }
    Object.values(value).forEach(entry => visit(entry, name));
  };
  for (const item of scenarios) visit(item.expect, item.name);
  assert.ok(counted >= 6);
  assert.equal(stageMean([8, 8, 7]).passes, false);
});

test('expected blockers name only blockers the gate can report', () => {
  const seen = [];
  const visit = value => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    for (const [key, entry] of Object.entries(value)) {
      if (key === 'blockers') seen.push(...entry);
      else visit(entry);
    }
  };
  scenarios.forEach(item => visit(item.expect));
  assert.ok(seen.length >= 8);
  for (const blocker of seen) assert.ok(BLOCKERS.includes(blocker), blocker);
});

test('step references point at an earlier step', () => {
  for (const item of scenarios) {
    for (const [index, step] of item.steps.entries()) {
      for (const [, reference] of JSON.stringify(step).matchAll(/"\$step(\d+)"/g)) assert.ok(Number(reference) <= index, `${item.name} step ${index + 1} refers to step ${reference}`);
    }
  }
});
