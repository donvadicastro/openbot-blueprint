import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';

test('shared Git apply atomically advances the expected ref and records a stable receipt', async t => {
  const { GitIntegration } = await import('../dist/deploy/workspace-provider/git-integration.js');
  const repository = await mkdtemp(join(tmpdir(),'openbot-shared-git-'));
  t.after(() => rm(repository,{ recursive: true, force: true }));
  const git = (...args) => execFileSync('git',args,{ cwd: repository, encoding: 'utf8' }).trim();
  git('init','-q');
  git('-c','user.name=Test','-c','user.email=test@example.test','commit','-q','--allow-empty','-m','base');
  const base = git('rev-parse','HEAD');
  git('update-ref','refs/heads/accepted',base);
  git('-c','user.name=Test','-c','user.email=test@example.test','commit','-q','--allow-empty','-m','one');
  const first = git('rev-parse','HEAD');
  git('-c','user.name=Test','-c','user.email=test@example.test','commit','-q','--allow-empty','-m','two');
  const second = git('rev-parse','HEAD');
  const run = (args,input) => execFileSync('git',args,{ cwd: repository, encoding: 'utf8', input, stdio: ['pipe','pipe','pipe'] }).trim();
  const adapter = new GitIntegration(async (args,input) => run(args,input));
  const op = { id: 'a'.repeat(64), expected: base, candidate: first };
  assert.equal((await adapter.lookup(op)).status,'absent');
  let disconnected = false;
  const interrupted = new GitIntegration(async (args,input) => {
    if (disconnected) throw Error('Git connection unavailable');
    const result = run(args,input);
    if (args[0] === 'update-ref') {
      disconnected = true;
      throw Error('Git connection lost after commit');
    }
    return result;
  });
  assert.equal((await interrupted.apply(op)).status,'uncertain');
  assert.deepEqual(await adapter.lookup(op),{ status:'confirmed',receipt:op });
  assert.equal((await adapter.apply(op)).status,'confirmed');
  assert.equal(git('for-each-ref','--format=%(refname)','refs/openbot/receipts').split('\n').length,1);
  assert.equal((await adapter.apply({ id: 'b'.repeat(64), expected: base, candidate: second })).status,'stale');
  assert.equal((await adapter.apply({ id: 'c'.repeat(64), expected: first, candidate: second })).status,'confirmed');
  assert.equal((await adapter.lookup(op)).status,'confirmed');
  assert.equal((await adapter.apply({ ...op, candidate: second })).status,'conflict');
  assert.equal(git('rev-parse','refs/heads/accepted'),second);
});

test('a descendant must preserve the prior changed paths unless a separate scope decision exists', async t => {
  const { GitIntegration } = await import('../dist/deploy/workspace-provider/git-integration.js');
  const repository = await mkdtemp(join(tmpdir(),'openbot-git-preservation-'));
  t.after(() => rm(repository,{ recursive: true, force: true }));
  const run = (args,input) => execFileSync('git',args,{ cwd:repository,encoding:'utf8',input,stdio:['pipe','pipe','pipe'] });
  const git = (...args) => run(args).trim();
  const save = label => {
    git('add','-A');
    git('-c','user.name=Test','-c','user.email=test@example.test','commit','-q','--allow-empty','-m',label);
    return git('rev-parse','HEAD');
  };
  git('init','-q');
  const base = save('base');
  await writeFile(join(repository,'prior'),'retained');
  const prior = save('first');
  await writeFile(join(repository,'second'),'independent');
  const combined = save('compatible');
  await writeFile(join(repository,'prior'),'replaced');
  const overlap = save('overlap');
  const adapter = new GitIntegration(async (args,input) => run(args,input));
  assert.equal(await adapter.preserves(base,prior,combined),true);
  assert.equal(await adapter.preserves(base,prior,overlap),false);
  assert.equal(await adapter.preserves(base,prior,base),false);
});
