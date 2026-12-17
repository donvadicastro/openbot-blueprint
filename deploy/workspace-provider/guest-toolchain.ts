import type { BusinessWorkspace } from "../../src/types.js";
import { specKitLock } from "./spec-kit-lock.js";

type VmWorkspace = Extract<BusinessWorkspace, { kind: "vm" }>;

/**
 * Root-owned, idempotent Node.js install. The version, architecture and checksum arrive as
 * positional arguments, never interpolated. A checksum mismatch aborts before anything is
 * extracted, and project commands never run this script or receive its authority.
 */
export const guestNodeInstall = `
version="$1"; arch="$2"; sha="$3"
prefix="/opt/openbot-node/$version"
if [ -x "$prefix/bin/node" ] && [ "$(readlink /usr/bin/node 2>/dev/null)" = "$prefix/bin/node" ]; then exit 0; fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
file="node-$version-linux-$arch.tar.xz"
curl -fsSL --proto '=https' --tlsv1.2 --max-time 300 -o "$tmp/$file" "https://nodejs.org/dist/$version/$file"
printf '%s  %s\\n' "$sha" "$tmp/$file" | sha256sum -c - >/dev/null
rm -rf "$prefix.tmp"
mkdir -p "$prefix.tmp"
tar -xJf "$tmp/$file" -C "$prefix.tmp" --strip-components=1 --no-same-owner
chown -R root:root "$prefix.tmp"
chmod -R go-w "$prefix.tmp"
rm -rf "$prefix"
mv "$prefix.tmp" "$prefix"
for tool in node npm npx; do ln -sf "$prefix/bin/$tool" "/usr/bin/$tool"; done
"$prefix/bin/node" --version >/dev/null
`;

/** The guest architecture follows the host architecture, as the VM image selection does. */
export function nodeInstallArguments(profile: VmWorkspace, hostArch: string = process.arch) {
  const node = profile.toolchain?.node;
  if (!node) return undefined;
  const arch = hostArch === "arm64" ? "arm64" : "x64";
  if (!/^v[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/.test(node.version) || !/^[a-f0-9]{64}$/.test(node.sha256[arch])) {
    throw new Error("The VM toolchain declaration is invalid.");
  }
  return [node.version, arch, node.sha256[arch]];
}

/**
 * Root-owned, idempotent ripgrep install for the repository pattern scan. The version, architecture and checksum arrive as
 * positional arguments. A checksum mismatch aborts before anything is extracted.
 */
export const guestRipgrepInstall = `
version="$1"; target="$2"; sha="$3"
prefix="/opt/openbot-tools/ripgrep/$version"
if [ -x "$prefix/rg" ] && [ "$(readlink /usr/local/bin/rg 2>/dev/null)" = "$prefix/rg" ]; then exit 0; fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
file="ripgrep-$version-$target.tar.gz"
curl -fsSL --proto '=https' --tlsv1.2 --max-time 300 -o "$tmp/$file" "https://github.com/BurntSushi/ripgrep/releases/download/$version/$file"
printf '%s  %s\\n' "$sha" "$tmp/$file" | sha256sum -c - >/dev/null
rm -rf "$prefix.tmp"
mkdir -p "$prefix.tmp"
tar -xzf "$tmp/$file" -C "$prefix.tmp" --strip-components=1 --no-same-owner
chown -R root:root "$prefix.tmp"
chmod -R go-w "$prefix.tmp"
rm -rf "$prefix"
mv "$prefix.tmp" "$prefix"
mkdir -p /usr/local/bin
ln -sf "$prefix/rg" /usr/local/bin/rg
"$prefix/rg" --version >/dev/null
`;

/** Release asset names: the glibc build for arm64 and the static build for x64, the two builds the project publishes for Linux guests. */
const ripgrepTargets = { arm64: "aarch64-unknown-linux-gnu", x64: "x86_64-unknown-linux-musl" } as const;

export function ripgrepInstallArguments(profile: VmWorkspace, hostArch: string = process.arch) {
  const tool = profile.toolchain?.tools?.ripgrep;
  if (!tool) return undefined;
  const arch = hostArch === "arm64" ? "arm64" : "x64";
  if (!/^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/.test(tool.version) || !/^[a-f0-9]{64}$/.test(tool.sha256[arch])) {
    throw new Error("The VM toolchain declaration is invalid.");
  }
  return [tool.version, ripgrepTargets[arch], tool.sha256[arch]];
}

/**
 * Root-owned, idempotent Spec Kit install into its own virtual environment. The hash-locked requirements are carried by
 * the provider and checked against the checksum the blueprint declares, then installed with hash enforcement, wheels
 * only and no dependency resolution, so a package outside the lock or a changed file is refused.
 */
export const guestSpecKitInstall = `
version="$1"; lock_sha="$2"
prefix="/opt/openbot-tools/spec-kit/$version"
if [ -x "$prefix/bin/specify" ] && [ "$(readlink /usr/local/bin/specify 2>/dev/null)" = "$prefix/bin/specify" ]; then exit 0; fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat > "$tmp/lock.txt" <<'OPENBOT_LOCK'
${specKitLock}OPENBOT_LOCK
printf '%s  %s\\n' "$lock_sha" "$tmp/lock.txt" | sha256sum -c - >/dev/null
rm -rf "$prefix"
mkdir -p "$prefix"
# A minimal Ubuntu guest ships Python without ensurepip, so the venv would have no pip
if ! python3 -c 'import ensurepip' >/dev/null 2>&1; then
  DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq python3-venv >/dev/null
fi
python3 -m venv "$prefix"
"$prefix/bin/python" -m pip install --disable-pip-version-check --no-cache-dir --require-hashes --only-binary=:all: --no-deps -r "$tmp/lock.txt" >/dev/null
chown -R root:root "$prefix"
chmod -R go-w "$prefix"
mkdir -p /usr/local/bin
ln -sf "$prefix/bin/specify" /usr/local/bin/specify
"$prefix/bin/specify" --version >/dev/null
`;

export function specKitInstallArguments(profile: VmWorkspace) {
  const tool = profile.toolchain?.tools?.specKit;
  if (!tool) return undefined;
  if (!/^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/.test(tool.version) || !/^[a-f0-9]{64}$/.test(tool.lockSha256)) {
    throw new Error("The VM toolchain declaration is invalid.");
  }
  return [tool.version, tool.lockSha256];
}
