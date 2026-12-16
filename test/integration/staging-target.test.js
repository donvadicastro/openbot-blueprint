import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { stagingFixture } from '../fixtures/staging-target.mjs';

test('the disposable staging target persists one effect when a receipt is lost', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openbot-staging-integration-'));
  execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--outDir', directory, resolve('deploy/openbot/product/staging-target.ts')]);
  await writeFile(join(directory, 'package.json'), '{"type":"module"}');
  const { createStagingTarget } = await import(pathToFileURL(join(directory, 'staging-target.js')).href);
  const token = 's'.repeat(32);
  const operation = { operationId: 'operation-1', projectId: 'project-1', candidateDigest: 'sha256:abc', target: 'staging' };
  let fixture = stagingFixture(join(directory, 'staging.sqlite'), token, { dropFirstReceipt: true });
  await new Promise((resolve, reject) => fixture.server.once('error', reject).listen(0, '127.0.0.1', resolve));
  let target = createStagingTarget(`http://127.0.0.1:${fixture.server.address().port}`, token);
  try {
    assert.deepEqual(await target.lookup(operation), { status: 'not-found' });
    assert.deepEqual(await target.deploy(operation), { status: 'uncertain' });
    assert.equal(fixture.count(), 1);
    await new Promise(resolve => fixture.server.close(resolve));
    fixture.close();
    fixture = stagingFixture(join(directory, 'staging.sqlite'), token);
    await new Promise((resolve, reject) => fixture.server.once('error', reject).listen(0, '127.0.0.1', resolve));
    target = createStagingTarget(`http://127.0.0.1:${fixture.server.address().port}`, token);
    const recovered = await target.lookup(operation);
    assert.equal(recovered.status, 'confirmed');
    const verification = await target.verify(recovered.receipt);
    assert.equal(verification.status, 'verified');
    assert.equal((await target.verify({ ...recovered.receipt, target: 'different' })).status, 'uncertain');
    assert.equal((await target.lookup({ ...operation, projectId: 'other' })).status, 'uncertain');
    assert.equal(fixture.count(), 1);
  } finally {
    await new Promise(resolve => fixture.server.close(resolve));
    fixture.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('one destination holds an unverified release across aliases and rejects stale generations', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'coordinated-staging-'));
  execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--outDir', directory, resolve('deploy/openbot/product/staging-target.ts')]);
  await writeFile(join(directory, 'package.json'), '{"type":"module"}');
  const { createStagingTarget } = await import(pathToFileURL(join(directory, 'staging-target.js')).href);
  const token = 'coordinated-staging-fixture-token-012345';
  const fixture = stagingFixture(join(directory, 'staging.sqlite'), token, { resourceId:'shared-environment' });
  try {
    await new Promise((resolve, reject) => fixture.server.once('error', reject).listen(0,'127.0.0.1',resolve));
    const target = createStagingTarget(`http://127.0.0.1:${fixture.server.address().port}`,token);
    const a = { operationId:'a',projectId:'project-a',candidateDigest:'a'.repeat(40),target:'staging-a',resourceId:'shared-environment',expectedGeneration:0 };
    const b = { operationId:'b',projectId:'project-b',candidateDigest:'b'.repeat(40),target:'staging-b',resourceId:'shared-environment',expectedGeneration:0 };
    assert.equal((await target.current(b.target))?.generation,0);
    const first = await target.deploy(a);
    assert.equal(first.status,'confirmed');
    assert.equal((await target.deploy(b)).status,'busy');
    assert.equal((await target.verify(first.receipt)).status,'verified');
    assert.equal((await target.deploy(b)).status,'stale');
    assert.equal((await target.current(b.target))?.candidateDigest,a.candidateDigest);
    const second = await target.deploy({...b,expectedGeneration:1});
    assert.equal(second.status,'confirmed');
    assert.equal((await target.lookup(a)).status,'confirmed');
    assert.equal((await target.lookup({...a,expectedGeneration:1})).status,'uncertain');
    assert.equal(fixture.count(),2);
  } finally {
    await new Promise(resolve => fixture.server.close(resolve));
    fixture.close();
    await rm(directory,{recursive:true,force:true});
  }
});
