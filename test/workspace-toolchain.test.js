import test from 'node:test';
import assert from 'node:assert/strict';
import { guestNodeInstall, nodeInstallArguments } from '../dist/deploy/workspace-provider/guest-toolchain.js';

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
