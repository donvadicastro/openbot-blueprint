import type { BusinessWorkspace } from "../../src/types.js";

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
