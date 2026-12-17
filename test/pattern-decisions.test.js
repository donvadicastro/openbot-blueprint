import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const directory = await mkdtemp(join(tmpdir(), 'openbot-pattern-decisions-'));
const product = resolve('deploy/openbot/product');
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022',
  '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--rootDir', product, '--outDir', directory, join(product, 'pattern-decisions.ts')]);
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { recordPatternDecision, requirePatternDecisions } = await import(pathToFileURL(join(directory, 'pattern-decisions.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const thread = { projectId: 'project', threadId: 'thread' };

test('the Architect supplies references for existing patterns and deviations, and comparable sources for a new pattern', async () => {
  const calls = [];
  const tx = { async unsafe(sql, args) { calls.push({ sql, args }); return [{ entryId: 'entry' }]; } };
  const pattern = { concern: 'Empty results', reason: 'Search results need a corresponding empty state.' };
  for (const kind of ['existing', 'deviation', 'new']) {
    await assert.rejects(recordPatternDecision(tx, thread, 'entry', 'architect', { ...pattern, kind }),
      { code: 'invalid_pattern_decision' });
  }
  await assert.rejects(recordPatternDecision(tx, thread, 'entry', 'pm', { ...pattern, kind: 'none-found' }), { code: 'pattern_role_required' });
  const refs = ['src/search/results.tsx'];
  const sources = ['docs/search-design.md'];
  for (const detail of [{ kind: 'existing', references: refs }, { kind: 'new', comparableSources: sources },
    { kind: 'deviation', references: refs }, { kind: 'none-found' }]) {
    await recordPatternDecision(tx, thread, 'entry', 'architect', { ...pattern, ...detail });
  }
  assert.deepEqual(calls.map(({ args }) => [args[4], JSON.parse(args[5]), JSON.parse(args[6])]),
    [['existing', refs, []], ['new', [], sources], ['deviation', refs, []], ['none-found', [], []]]);
  assert.ok(calls.every(({ sql }) => sql.includes("r.stage='design' and r.closed_at is null")));
});

test('the design gate needs a decision and the current user acceptance of every new pattern or deviation', async () => {
  let tracked = [];
  const tx = { async unsafe(sql, args) {
    assert.deepEqual(args, ['project', 'thread', 2]);
    assert.match(sql, /order by d.created_at desc,d.entry_id desc limit 1/);
    return tracked;
  } };
  const check = () => requirePatternDecisions(tx, thread, 2);
  await assert.rejects(check(), { code: 'design_pattern_pending' });
  tracked = [{ kind: 'existing', accepted: false }, { kind: 'none-found', accepted: false }];
  await assert.doesNotReject(check());
  tracked.push({ kind: 'new', accepted: true }, { kind: 'deviation', accepted: false });
  await assert.rejects(check(), { code: 'design_pattern_pending' });
  tracked.at(-1).accepted = true;
  await assert.doesNotReject(check());
});
