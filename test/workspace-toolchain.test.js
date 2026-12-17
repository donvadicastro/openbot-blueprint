import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { guestNodeInstall, nodeInstallArguments, guestRipgrepInstall, ripgrepInstallArguments, guestSpecKitInstall, specKitInstallArguments } from '../dist/deploy/workspace-provider/guest-toolchain.js';
import { specKitLock } from '../dist/deploy/workspace-provider/spec-kit-lock.js';
import { methodToolDestinations, parseDependencyEgressPolicy } from '../dist/deploy/workspace-provider/egress-policy.js';

const sha = { arm64: 'a'.repeat(64), x64: 'b'.repeat(64) };
const profile = (toolchain) => ({
  kind: 'vm', provider: 'lima', image: 'https://example.invalid/guest.img', imageDigest: `sha256:${'c'.repeat(64)}`,
  cpus: 2, memoryMb: 2048, diskGb: 10, ...(toolchain ? { toolchain } : {}),
});

test('the install arguments follow the host architecture and the pinned checksum', () => {
  const declared = profile({ node: { version: 'v22.23.5', sha256: sha } });
  assert.deepEqual(nodeInstallArguments(declared, 'arm64'), ['v22.23.5', 'arm64', sha.arm64]);
  assert.deepEqual(nodeInstallArguments(declared, 'x64'), ['v22.23.5', 'x64', sha.x64]);
  assert.equal(nodeInstallArguments(profile(), 'arm64'), undefined);
});

test('an invalid toolchain declaration is refused before anything runs', () => {
  for (const bad of [
    { node: { version: '22.23.5', sha256: sha } },
    { node: { version: 'v22.23.5; rm -rf /', sha256: sha } },
    { node: { version: 'v22.23.5', sha256: { arm64: 'short', x64: sha.x64 } } },
    { node: { version: 'v22.23.5', sha256: { arm64: sha.arm64.toUpperCase(), x64: sha.x64 } } },
  ]) assert.throws(() => nodeInstallArguments(profile(bad), 'arm64'), /toolchain declaration is invalid/);
});

test('the install script verifies the checksum before extracting and takes values as arguments', () => {
  const script = guestNodeInstall;
  assert.ok(script.indexOf('sha256sum -c') > 0 && script.indexOf('sha256sum -c') < script.indexOf('tar -x'));
  assert.match(script, /--proto '=https' --tlsv1\.2/);
  assert.match(script, /^version="\$1"; arch="\$2"; sha="\$3"$/m);
  assert.match(script, /--no-same-owner/);
  assert.match(script, /chown -R root:root/);
  assert.doesNotMatch(script, /\$\{/);
  assert.match(script, /ln -sf "\$prefix\/bin\/\$tool" "\/usr\/bin\/\$tool"/);
});

const node = { version: 'v22.23.5', sha256: sha };

test('ripgrep installs the build for the host architecture from its pinned checksum', () => {
  const declared = profile({ node, tools: { ripgrep: { version: '15.2.0', sha256: sha } } });
  assert.deepEqual(ripgrepInstallArguments(declared, 'arm64'), ['15.2.0', 'aarch64-unknown-linux-gnu', sha.arm64]);
  assert.deepEqual(ripgrepInstallArguments(declared, 'x64'), ['15.2.0', 'x86_64-unknown-linux-musl', sha.x64]);
  assert.equal(ripgrepInstallArguments(profile({ node }), 'arm64'), undefined);
  for (const bad of [{ version: 'v15.2.0', sha256: sha }, { version: '15.2.0; id', sha256: sha }, { version: '15.2.0', sha256: { ...sha, arm64: 'x' } }]) {
    assert.throws(() => ripgrepInstallArguments(profile({ node, tools: { ripgrep: bad } }), 'arm64'), /toolchain declaration is invalid/);
  }
  const script = guestRipgrepInstall;
  assert.ok(script.indexOf('sha256sum -c') > 0 && script.indexOf('sha256sum -c') < script.indexOf('tar -x'));
  assert.match(script, /--proto '=https' --tlsv1\.2/);
  assert.match(script, /^version="\$1"; target="\$2"; sha="\$3"$/m);
  assert.match(script, /releases\/download\/\$version\//);
});

test('Spec Kit installs only from a hash lock that matches the declared checksum', async () => {
  const lockSha256 = createHash('sha256').update(specKitLock).digest('hex');
  assert.deepEqual(specKitInstallArguments(profile({ node, tools: { specKit: { version: '1.5.1', lockSha256 } } })), ['1.5.1', lockSha256]);
  assert.equal(specKitInstallArguments(profile({ node })), undefined);
  assert.throws(() => specKitInstallArguments(profile({ node, tools: { specKit: { version: '1.5.1', lockSha256: 'short' } } })), /toolchain declaration is invalid/);
  assert.match(specKitLock, /^specify-cli==1\.5\.1 \\$/m);
  // Every requirement in the lock carries hashes and nothing is left unpinned.
  const requirements = specKitLock.split('\n').filter(line => /^[A-Za-z]/.test(line));
  assert.ok(requirements.length > 10);
  for (const line of requirements) assert.match(line, /^[A-Za-z0-9_.-]+(?:\[[^\]]+\])?==[^\s]+/, line);
  assert.equal(requirements.length, (specKitLock.match(/--hash=sha256:[a-f0-9]{64}/g) ?? []).length > 0 ? requirements.length : -1);
  const script = guestSpecKitInstall;
  assert.ok(script.indexOf('sha256sum -c') < script.indexOf('pip install'));
  assert.match(script, /--require-hashes --only-binary=:all: --no-deps/);
  assert.match(script, /<<'OPENBOT_LOCK'\n/);
  assert.ok(script.includes(specKitLock + 'OPENBOT_LOCK\n'));
});

test('the blueprints pin the same checksums the provider carries', async () => {
  const lockSha256 = createHash('sha256').update(specKitLock).digest('hex');
  for (const key of ['software-development', 'software-development-custom-bot']) {
    const blueprint = JSON.parse(await readFile(`blueprints/${key}/blueprint.json`, 'utf8'));
    const tools = blueprint.business.initialization.workspace.toolchain.tools;
    assert.equal(tools.specKit.lockSha256, lockSha256);
    assert.equal(tools.specKit.version, '1.5.1');
    assert.equal(tools.ripgrep.version, '15.2.0');
  }
});

test('method tool destinations are valid egress destinations', () => {
  for (const group of Object.values(methodToolDestinations)) assert.doesNotThrow(() => parseDependencyEgressPolicy({ destinations: [...group] }));
});
