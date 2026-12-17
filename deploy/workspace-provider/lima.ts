import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, writeFile, rm, mkdir, open, readFile, rename } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { BusinessWorkspace } from "../../src/types.js";
import { captureSource } from "./source-import.js";
import { registryTransaction } from "../../src/file-lock.js";
import { guestIsolationSetup, guestIsolationVerify, guestProjectAccess } from "./guest-isolation.js";
import { guestQaAction } from "./qa-sandbox.js";
import { draftBindingPattern, draftGuestEnvironment, gitRevisionPattern, prepareGuestDraft } from "./draft-workspace.js";
import { GitIntegration, type GitOperation } from "./git-integration.js";
import { guestNodeInstall, guestRipgrepInstall, guestSpecKitInstall, nodeInstallArguments, ripgrepInstallArguments, specKitInstallArguments } from "./guest-toolchain.js";
import { startWorkspaceEgressGateway, type WorkspaceEgressConfig, type WorkspaceEgressGateway } from "./egress-runtime.js";
const execute = promisify(execFile);

function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

export class LimaPathError extends Error {
  constructor() { super("The VM provider path is too long. Set LIMA_HOME to a shorter host directory and restart the workspace provider."); }
}

export class LimaWorkspaceProvider {
  private readonly gateways = new Map<string, Promise<WorkspaceEgressGateway>>();
  private readonly installedAuthorities = new Map<string, string>();
  constructor(
    private readonly binary = process.env.LIMACTL_PATH ?? "limactl",
    private readonly providerHome = resolve(process.env.LIMA_HOME ?? join(homedir(), ".lima")),
    private readonly egress?: WorkspaceEgressConfig,
  ) {}

  async close() {
    const active = await Promise.all([...this.gateways.values()].map(entry => entry.catch(() => undefined)));
    this.gateways.clear();
    await Promise.all(active.map(gateway => gateway?.close()));
  }

  id(installation: string, project: string) {
    return "obot-" + createHash("sha256").update(JSON.stringify([installation, project])).digest("hex").slice(0, 24);
  }
  private lockDirectory(id: string) {
    const providerHome = this.providerHome;
    const homeId = createHash("sha256").update(providerHome).digest("hex").slice(0, 16);
    return join(dirname(providerHome), ".openbot-vm-locks", homeId, id);
  }
  async command(args: string[]) {
    try { return await execute(this.binary, args, { timeout: 240000, maxBuffer: 4 * 1024 * 1024 }); }
    catch (error) {
      if (typeof (error as { stderr?: unknown }).stderr === "string" && (error as { stderr: string }).stderr.includes("UNIX_PATH_MAX")) throw new LimaPathError();
      throw error;
    }
  }
  private async verifyIsolation(id: string) {
    try {
      await this.command(["shell", id, "--", "sudo", "-n", "sh", "-eu", "-c", guestIsolationVerify]);
      return true;
    } catch { return false; }
  }
  private async configureIsolation(id: string) {
    await this.command(["shell", id, "--", "sudo", "-n", "sh", "-eu", "-c", guestIsolationSetup + guestIsolationVerify]);
  }
  /** Install the blueprint's pinned tools as root, outside the project namespace; idempotent. */
  private async ensureToolchain(id: string, profile: Extract<BusinessWorkspace, { kind: "vm" }>) {
    const args = nodeInstallArguments(profile);
    if (!args) return;
    const install = (script: string, name: string, values: string[]) =>
      this.command(["shell", id, "--", "sudo", "-n", "sh", "-eu", "-c", script, name, ...values]);
    try {
      await install(guestNodeInstall, "openbot-node", args);
      const ripgrep = ripgrepInstallArguments(profile);
      if (ripgrep) await install(guestRipgrepInstall, "openbot-ripgrep", ripgrep);
      const specKit = specKitInstallArguments(profile);
      if (specKit) await install(guestSpecKitInstall, "openbot-spec-kit", specKit);
    }
    catch (error) {
      if (error instanceof LimaPathError) throw error;
      throw new Error("The VM toolchain could not be installed or verified.");
    }
  }
  private async prepareProject(id: string) {
    await this.command(["shell", id, "--", "sh", "-eu", "-c", guestProjectAccess]);
  }
  async check(id: string) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9-]{1,80}$/.test(id)) throw new Error("Invalid workspace identifier.");
    const result = await this.command(["list", "--json"]);
    const rows = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
    const row = rows.find(row => row.name === id);
    if (!row) return { id, ready: false, status: "Missing" };
    if (row.status !== "Running") return { id, ready: false, status: row.status };
    try {
      await this.command(["shell", id, "--", "true"]);
      const isolated = await this.verifyIsolation(id);
      return { id, ready: isolated, status: isolated ? row.status : "IsolationUnverified", isolated,
        ...(isolated ? { qaSandbox: 'git-readonly-v1' } : {}) };
    } catch {
      return { id, ready: false, status: "Unreachable" };
    }
  }
  async sourceStatus(id: string) {
    if (!/^obot-[a-f0-9]{24}$/.test(id)) throw new Error("Invalid project VM.");
    return registryTransaction(this.lockDirectory(id), async () => {
      const result = await this.command(["shell", id, "--", "sh", "-c", 'if [ -f "$HOME/.openbot/source-revision" ]; then cat "$HOME/.openbot/source-revision"; fi; printf "\\n"; if [ -d "$HOME/project" ]; then printf "present\\n"; else printf "missing\\n"; fi']);
      const lines = result.stdout.split("\n");
      const [revision, state] = lines;
      if (lines.length !== 3 || lines[2] !== "" || !["present", "missing"].includes(state) || (revision && !/^[a-f0-9]{40,64}$/.test(revision))) throw new Error("The guest source state is invalid.");
      return { revision: revision || null, hasProject: state === "present" };
    }, 300000);
  }
  /** Install only a public, self-signed CA in one guest. Egress remains disabled unless explicitly configured. */
  private async installAuthorityUnlocked(id: string, certificate: Buffer) {
    if (!/^obot-[a-f0-9]{24}$/.test(id) || !Buffer.isBuffer(certificate) || certificate.length > 8192) throw new Error('Invalid dependency authority.');
    const pem = certificate.toString('utf8');
    if (!/^-----BEGIN CERTIFICATE-----\r?\n(?:[A-Za-z0-9+/=]+\r?\n)+-----END CERTIFICATE-----\r?\n?$/.test(pem)) throw new Error('Invalid dependency authority.');
    let authority: X509Certificate;
    try { authority = new X509Certificate(certificate); } catch { throw new Error('Invalid dependency authority.'); }
    const from = Date.parse(authority.validFrom), until = Date.parse(authority.validTo);
    if (!authority.ca || !authority.checkIssued(authority) || !authority.verify(authority.publicKey) ||
        !Number.isFinite(from) || !Number.isFinite(until) || from > Date.now() || until <= Date.now()) throw new Error('Invalid dependency authority.');
    const digest = createHash('sha256').update(authority.raw).digest('hex');
    if (!(await this.check(id)).ready) throw new Error('The project VM is unavailable.');
    const script = `set -eu
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
printf '%s' "$1" | base64 -d > "$tmp"
test "$(openssl x509 -in "$tmp" -outform DER | sha256sum | cut -d' ' -f1)" = "$2"
install -o root -g root -m 0644 "$tmp" /usr/local/share/ca-certificates/openbot-project-egress.crt
update-ca-certificates >/dev/null
test -f /etc/ssl/certs/ca-certificates.crt
openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt "$tmp" >/dev/null
test "$(stat -c '%u:%g:%a' /usr/local/share/ca-certificates/openbot-project-egress.crt)" = 0:0:644`;
    await this.command(['shell', id, '--', 'sudo', '-n', 'sh', '-eu', '-c', script, 'openbot-trust', certificate.toString('base64'), digest]);
    this.installedAuthorities.set(id, digest);
    return { installed: true, fingerprint: digest };
  }

  /** Install only a public, self-signed CA in one guest. Egress remains disabled. */
  async installDependencyAuthority(id: string, certificate: Buffer) {
    if (!/^obot-[a-f0-9]{24}$/.test(id) || !Buffer.isBuffer(certificate) || certificate.length > 8192) throw new Error('Invalid dependency authority.');
    return registryTransaction(this.lockDirectory(id), () => this.installAuthorityUnlocked(id, certificate), 300000);
  }

  private authorityDirectory(id: string) {
    const homeId = createHash("sha256").update(this.providerHome).digest("hex").slice(0, 16);
    return join(dirname(this.providerHome), ".openbot-vm-state", homeId, id, "egress-authority");
  }

  private async prepareEgressUnlocked(id: string) {
    if (!this.egress || !this.egress.policy.destinations.length) return undefined;
    let pending = this.gateways.get(id);
    if (!pending) {
      pending = startWorkspaceEgressGateway(this.authorityDirectory(id), this.egress).catch(error => {
        this.gateways.delete(id);
        throw error;
      });
      this.gateways.set(id, pending);
    }
    const gateway = await pending;
    const digest = createHash("sha256").update(new X509Certificate(gateway.caCertificate).raw).digest("hex");
    if (this.installedAuthorities.get(id) !== digest) await this.installAuthorityUnlocked(id, gateway.caCertificate);
    return gateway;
  }

  private async sshTarget(id: string) {
    const result = await this.command(["list", "--json"]);
    const row = result.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line)).find(item => item.name === id);
    if (!row || typeof row.sshConfigFile !== "string" || typeof row.hostname !== "string") {
      throw new Error("VM SSH configuration is unavailable.");
    }
    return { sshConfigFile: row.sshConfigFile as string, hostname: row.hostname as string };
  }
  async ensure(installation: string, project: string, profile: BusinessWorkspace) {
    if (profile.kind !== "vm") throw new Error("This project does not declare a VM.");
    if (!/^https:\/\//.test(profile.image) || !/^sha256:[a-f0-9]{64}$/.test(profile.imageDigest)) throw new Error("A pinned VM image is required.");
    const id = this.id(installation, project);
    return registryTransaction(this.lockDirectory(id), async () => {
    const existing = await this.check(id);
    if (existing.ready) {
      await this.ensureToolchain(id, profile);
      return existing;
    }
    if (existing.status === "IsolationUnverified") {
      await this.configureIsolation(id);
      await this.ensureToolchain(id, profile);
      return this.check(id);
    }
    if (existing.status === "Unreachable") return existing;
    if (existing.status !== "Missing") {
      await this.command(["start", "--tty=false", id]);
      await this.configureIsolation(id);
      await this.ensureToolchain(id, profile);
      return this.check(id);
    }
    const directory = await mkdtemp(join(tmpdir(), "openbot-lima-profile-"));
    try {
      const config = join(directory, "profile.yaml");
      await writeFile(config, JSON.stringify({
        vmType: process.platform === "darwin" ? "vz" : "qemu",
        ...(process.platform === "darwin" ? { networkOpts: { hostLoopback: false } } : {}),
        images: [{ location: profile.image, arch: process.arch === "arm64" ? "aarch64" : "x86_64", digest: profile.imageDigest }],
        cpus: profile.cpus, memory: profile.memoryMb + "MiB", disk: profile.diskGb + "GiB",
        mounts: [], containerd: { system: false, user: false },
        // Cover loopback-bound guest services as well as wildcard listeners.
        portForwards: [{ guestIP: '0.0.0.0', guestIPMustBeZero: false, proto: 'any', guestPortRange: [1, 65535], ignore: true }],
        hostResolver: { enabled: false },
      }));
      await this.command(["start", "--tty=false", "--plain", "--name=" + id, config]);
      await this.configureIsolation(id);
      await this.ensureToolchain(id, profile);
      return this.check(id);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    }, 300000);
  }
  private actionFile(id: string, operationKey: string) {
    if (!/^obot-[a-f0-9]{24}$/.test(id) || typeof operationKey !== "string" || !/^[a-zA-Z0-9._:-]{1,200}$/.test(operationKey)) throw new Error("Invalid action binding.");
    const homeId = createHash("sha256").update(this.providerHome).digest("hex").slice(0, 16);
    return join(dirname(this.providerHome), ".openbot-vm-state", homeId, id, createHash("sha256").update(operationKey).digest("hex") + ".json");
  }
  private async readAction(file: string): Promise<any | undefined> {
    try { return JSON.parse(await readFile(file, "utf8")); }
    catch (error: any) { if (error.code === "ENOENT") return undefined; throw error; }
  }
  private async saveAction(file: string, record: object) {
    const directory = dirname(file);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = file + "." + process.pid + "." + Math.random().toString(16).slice(2);
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(JSON.stringify(record)); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, file);
    const dir = await open(directory, "r");
    try { await dir.sync(); } finally { await dir.close(); }
  }
  private async recoverAction(id: string, operationKey: string, file: string, record: { digest: string }) {
    // A guest receipt is written only after the command finishes. If the guest
    // or connection is unavailable, its absence is not proof of non-execution.
    const receipt = createHash("sha256").update(operationKey).digest("hex");
    try {
      const output = await this.command(["shell", id, "--", "sh", "-c", 'dir="$HOME/.openbot/actions/$1"; test -f "$dir/exit" && test -f "$dir/stdout" && test -f "$dir/stderr" && test -f "$dir/digest" && test "$(cat "$dir/digest")" = "$2" || exit 1; cat "$dir/exit"; printf "\\n"; base64 < "$dir/stdout" | tr -d "\\n"; printf "\\n"; base64 < "$dir/stderr" | tr -d "\\n"; printf "\\n"', "openbot-reconcile", receipt, record.digest]);
      const lines = output.stdout.split("\n");
      if (lines.length !== 4 || !/^\d+$/.test(lines[0]) || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(lines[1]) || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(lines[2])) return { status: "uncertain" as const };
      const result = { status: "completed" as const, exitCode: Number(lines[0]), stdout: Buffer.from(lines[1], "base64").toString(), stderr: Buffer.from(lines[2], "base64").toString() };
      if (result.exitCode > 255) return { status: "uncertain" as const };
      await this.saveAction(file, { ...result, digest: record.digest });
      return result;
    } catch { return { status: "uncertain" as const }; }
  }
  async prepareDraft(id: string, draft: string, sourceRevision: string, previousCandidate?: string, deployedCandidate?: string) {
    if (!/^obot-[a-f0-9]{24}$/.test(id) || !draftBindingPattern.test(draft) || !gitRevisionPattern.test(sourceRevision) ||
        (previousCandidate !== undefined && !gitRevisionPattern.test(previousCandidate)) ||
        (deployedCandidate !== undefined && (!previousCandidate || !gitRevisionPattern.test(deployedCandidate)))) {
      throw new Error('Invalid draft binding.');
    }
    return registryTransaction(this.lockDirectory(id), async () => {
      const result = await this.command(['shell',id,'--','sh','-c',prepareGuestDraft,'prepare-draft',draft,sourceRevision,
        ...(previousCandidate ? [previousCandidate] : []),...(deployedCandidate ? [deployedCandidate] : [])]);
      const [,baseCommit] = /^ready ([0-9a-f]+)$/.exec(result.stdout.trim().split('\n').at(-1) ?? '') ?? [];
      if (baseCommit && gitRevisionPattern.test(baseCommit)) return { status: 'ready' as const, baseCommit };
      return { status: 'unavailable' as const };
    }, 300000);
  }
  private gitStore(id: string, sourceRevision: string) {
    if (!/^obot-[a-f0-9]{24}$/.test(id) || !gitRevisionPattern.test(sourceRevision)) throw new Error('Invalid Git store.');
    return new GitIntegration(async (args,input) => {
      const result = await this.command(['shell',id,'--','sh','-eu','-c',`
source="$1"; input="$2"; shift 2
store="$HOME/.openbot/source-git/$source"
test -d "$store"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_NO_REPLACE_OBJECTS=1 GIT_ATTR_NOSYSTEM=1
printf '%s' "$input" | flock -x "$store/openbot-coordination.lock" git \
  -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$store" "$@"
`,'git-store',sourceRevision,input ?? '',...args]);
      return result.stdout;
    });
  }
  async sharedGitState(id: string, sourceRevision: string) {
    const commit = await this.gitStore(id,sourceRevision).current();
    return { commit, resourceIdentity: `${id}:${sourceRevision}:refs/heads/accepted` };
  }
  async lookupSharedGit(id: string, sourceRevision: string, operation: GitOperation) {
    return registryTransaction(this.lockDirectory(id), () => this.gitStore(id,sourceRevision).lookup(operation), 300000);
  }
  async applySharedGit(id: string, sourceRevision: string, operation: GitOperation) {
    return registryTransaction(this.lockDirectory(id), async () => {
      const source = await this.sourceRevision(id);
      if (source !== sourceRevision) return { status: 'stale' as const };
      return this.gitStore(id,sourceRevision).apply(operation);
    }, 300000);
  }
  private async sourceRevision(id: string) {
    const result = await this.command(['shell',id,'--','sh','-eu','-c','cat "$HOME/.openbot/source-revision"']);
    return result.stdout.trim();
  }
  async stageGitCandidate(id: string, draft: string, sourceRevision: string, candidate: string, previous?: string) {
    if (!/^obot-[a-f0-9]{24}$/.test(id) || !draftBindingPattern.test(draft) ||
        !gitRevisionPattern.test(sourceRevision) || !gitRevisionPattern.test(candidate) ||
        (previous !== undefined && !gitRevisionPattern.test(previous))) throw new Error('Invalid Git candidate binding.');
    return registryTransaction(join(this.lockDirectory(id),'drafts',draft), async () => {
      const result = await this.command(['shell',id,'--','sh','-eu','-c',`
${draftGuestEnvironment}
source="$1"; revision="$2"
test "$(cat "$draft/source-revision")" = "$source"
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_NO_REPLACE_OBJECTS=1 GIT_ATTR_NOSYSTEM=1
store="$HOME/.openbot/source-git/$source"
bundle=$(mktemp "$HOME/.openbot/candidate-XXXXXXXX")
trap 'rm -f -- "$bundle"' EXIT
sudo -n ip netns exec openbot-project runuser -u "$runner_user" -- git -C "$worktree" bundle create - HEAD >"$bundle"
test "$(git bundle list-heads "$bundle" HEAD | cut -d ' ' -f 1)" = "$revision"
git -c core.hooksPath=/dev/null -c core.fsmonitor=false --git-dir="$store" fetch -q --no-tags --no-write-fetch-head "$bundle" HEAD
git --git-dir="$store" cat-file -e "$revision^{commit}"
git --git-dir="$store" update-ref "refs/openbot/candidates/$revision" "$revision"
printf 'staged\\n'
`,'git-candidate',draft,sourceRevision,candidate]);
      if (result.stdout.trim() !== 'staged') throw new Error('The draft candidate could not be staged.');
      const current = await this.sharedGitState(id,sourceRevision);
      const git = this.gitStore(id,sourceRevision);
      const anchor = await this.command(['shell',id,'--','sh','-eu','-c','cat "$HOME/.openbot/base-commit"']);
      const preserves = await git.preserves(anchor.stdout.trim(), previous ?? current.commit, candidate);
      const basedOnAccepted = (previous === undefined && preserves) || await git.includes(current.commit,candidate);
      return { ...current, preserves, basedOnAccepted };
    }, 300000);
  }
  private draftOperation(id: string, operationKey: string, draft?: string) {
    if (draft !== undefined && !draftBindingPattern.test(draft)) throw new Error('Invalid draft binding.');
    return draft
      ? { lock: join(this.lockDirectory(id), 'drafts', draft), key: createHash('sha256').update(JSON.stringify([draft,operationKey])).digest('hex') }
      : { lock: this.lockDirectory(id), key: operationKey };
  }
  async reconcileAction(id: string, operationKey: string, draft?: string) {
    const scope = this.draftOperation(id, operationKey, draft);
    operationKey = scope.key;
    const file = this.actionFile(id, operationKey);
    return registryTransaction(scope.lock, async () => {
      const record = await this.readAction(file);
      if (!record) return { status: "unknown" };
      if (record.status !== "completed") return this.recoverAction(id, operationKey, file, record);
      return { status: "completed", exitCode: record.exitCode, stdout: record.stdout, stderr: record.stderr };
    }, 300000);
  }
  async runAction(id: string, operationKey: string, argv: string[], qa?: { revision: string }, draft?: string) {
    const scope = this.draftOperation(id, operationKey, draft);
    operationKey = scope.key;
    const file = this.actionFile(id, operationKey);
    if (!Array.isArray(argv) || argv.length < 1 || argv.length > 128 || argv.some(value => typeof value !== "string" || value.includes("\0") || value.length > 8192) || !argv[0]) throw new Error("Invalid action arguments.");
    if (qa && (typeof qa.revision !== 'string' || !/^[a-f0-9]{40,64}$/.test(qa.revision))) throw new Error('Invalid QA candidate revision.');
    const digest = createHash("sha256").update(JSON.stringify(qa ? { argv, qa } : argv)).digest("hex");
    const draftPrelude = draft ? draftGuestEnvironment : 'runner_user=openbot-project\nworktree="$HOME/project"\n';
    const draftArgs = draft ? [draft] : [];
    return registryTransaction(scope.lock, async () => {
      if (!await this.verifyIsolation(id)) throw new Error("Project network isolation is unavailable.");
      const previous = await this.readAction(file);
      if (previous) {
        if (previous.digest !== digest) throw new Error("Operation key already used with different arguments.");
        if (previous.status !== "completed") return this.recoverAction(id, operationKey, file, previous);
        return { status: "completed", exitCode: previous.exitCode, stdout: previous.stdout, stderr: previous.stderr };
      }
      let egress: WorkspaceEgressGateway | undefined;
      if (!qa && this.egress && this.egress.policy.destinations.length) {
        egress = draft ? await registryTransaction(this.lockDirectory(id), () => this.prepareEgressUnlocked(id)) : await this.prepareEgressUnlocked(id);
      }
      await this.saveAction(file, { status: "running", digest });
      let result: { stdout: string; stderr: string; exitCode: number };
      try {
        const marker = "openbot-exit-" + randomUUID() + ":";
        const receipt = createHash("sha256").update(operationKey).digest("hex");
        let output: { stdout: string; stderr: string };
        if (egress) {
          const { sshConfigFile, hostname } = await this.sshTarget(id);
          const guestSock = `/tmp/ob-egress-${randomUUID()}.sock`;
          const egressScript = `${draftPrelude}
marker="$1"; receipt="$2"; digest="$3"; sock="$4"; shift 4
base="$HOME/.openbot/actions"; dir="$base/$receipt"; tmp="$base/$receipt.pending"
umask 077
mkdir -p "$base" || exit 125
test ! -e "$dir" && test ! -e "$tmp" || exit 125
mkdir "$tmp" || exit 125
printf "%s" "$digest" >"$tmp/digest" || exit 125
relaydir=$(mktemp -d /tmp/ob-egress-XXXXXXXX) || exit 125
portfile="$relaydir/port"
relay_pid=""
py_pid=""
cleanup() {
  if [ -n "$py_pid" ]; then sudo -n kill "$py_pid" >/dev/null 2>&1 || true; fi
  if [ -n "$relay_pid" ]; then sudo -n kill "$relay_pid" >/dev/null 2>&1 || true; fi
  rm -rf "$relaydir" "$sock"
}
trap cleanup EXIT
sudo -n ip netns exec openbot-project python3 -c '
import os, select, socket, sys, threading
sock_path, port_file = sys.argv[1], sys.argv[2]
server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
server.bind(("127.0.0.1", 0))
server.listen(32)
port = server.getsockname()[1]
tmp = port_file + ".tmp"
with open(tmp, "w") as f:
    f.write(f"{port}\\n{os.getpid()}\\n")
os.chmod(tmp, 0o644)
os.replace(tmp, port_file)
def bridge(a, b):
    try:
        while True:
            r, _, _ = select.select([a, b], [], [])
            for s in r:
                data = s.recv(65536)
                if not data:
                    return
                (b if s is a else a).sendall(data)
    except OSError:
        pass
    finally:
        for s in (a, b):
            try: s.close()
            except OSError: pass
while True:
    client, _ = server.accept()
    try:
        upstream = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        upstream.connect(sock_path)
    except OSError:
        client.close()
        continue
    threading.Thread(target=bridge, args=(client, upstream), daemon=True).start()
' "$sock" "$portfile" >/dev/null 2>&1 &
relay_pid=$!
tries=0
while [ ! -s "$portfile" ]; do
  tries=$((tries + 1))
  if [ "$tries" -gt 100 ]; then exit 125; fi
  sleep 0.05
done
proxy_port=$(sed -n '1p' "$portfile")
py_pid=$(sed -n '2p' "$portfile")
proxy="http://127.0.0.1:$proxy_port"
sudo -n ip netns exec openbot-project unshare --mount --pid --fork --propagation private sh -c 'mount -t tmpfs -o nosuid,nodev,mode=755 tmpfs /run || exit 125; user="$1"; p="$2"; shift 2; exec runuser -u "$user" -- setpriv --no-new-privs -- env HTTPS_PROXY="$p" https_proxy="$p" SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt npm_config_cafile=/etc/ssl/certs/ca-certificates.crt "$@"' openbot-exec "$runner_user" "$proxy" sh -c 'cd "$1" || exit 125; shift; exec "$@"' openbot-work "$worktree" "$@" >"$tmp/stdout" 2>"$tmp/stderr"
code=$?
printf "%s" "$code" >"$tmp/exit" || exit 125
mv "$tmp" "$dir" || exit 125
sync || exit 125
cat "$dir/stdout"
cat "$dir/stderr" >&2
printf "\\n%s%s\\n" "$marker" "$code" >&2`;
          const remote = ["sh", "-c", egressScript, "openbot-action", ...draftArgs, marker, receipt, digest, guestSock, ...argv].map(shellQuote).join(" ");
          output = await execute("ssh", [
            "-F", sshConfigFile, "-T", "-o", "BatchMode=yes", "-o", "ControlMaster=no", "-o", "ControlPath=none",
            "-o", "ExitOnForwardFailure=yes", "-R", `${guestSock}:127.0.0.1:${egress.port}`, hostname, remote,
          ], { timeout: 240000, maxBuffer: 4 * 1024 * 1024 });
        } else {
          const guestExec = draft
            ? `sudo -n ip netns exec openbot-project unshare --mount --pid --fork --propagation private sh -c 'mount -t tmpfs -o nosuid,nodev,mode=755 tmpfs /run || exit 125; user="$1"; shift; exec runuser -u "$user" -- setpriv --no-new-privs -- "$@"' openbot-exec "$runner_user" sh -c 'cd "$1" || exit 125; shift; exec "$@"' openbot-work "$worktree" "$@"`
            : `sudo -n ip netns exec openbot-project unshare --mount --propagation private sh -c 'mount -t tmpfs -o nosuid,nodev,mode=755 tmpfs /run || exit 125; exec runuser -u openbot-project -- setpriv --no-new-privs -- "$@"' openbot-exec "$@"`;
          const legacyCwd = draft ? '' : 'cd "$worktree" || exit 125';
          const script = qa ? draftPrelude + guestQaAction : `${draftPrelude}
${legacyCwd}
marker="$1"; receipt="$2"; digest="$3"; shift 3
base="$HOME/.openbot/actions"; dir="$base/$receipt"; tmp="$base/$receipt.pending"
umask 077
mkdir -p "$base" || exit 125
test ! -e "$dir" && test ! -e "$tmp" || exit 125
mkdir "$tmp" || exit 125
printf "%s" "$digest" >"$tmp/digest" || exit 125
${guestExec} >"$tmp/stdout" 2>"$tmp/stderr"
code=$?
printf "%s" "$code" >"$tmp/exit" || exit 125
mv "$tmp" "$dir" || exit 125
sync || exit 125
cat "$dir/stdout"
cat "$dir/stderr" >&2
printf "\\n%s%s\\n" "$marker" "$code" >&2`;
          output = await this.command(["shell", id, "--", "sh", "-c", script, "openbot-action", ...draftArgs, marker, receipt, digest, ...(qa ? [qa.revision] : []), ...argv]);
        }
        const index = output.stderr.lastIndexOf("\n" + marker);
        if (index < 0) return { status: "uncertain" };
        const suffix = output.stderr.slice(index + marker.length + 1);
        if (!/^\d+\n$/.test(suffix)) return { status: "uncertain" };
        result = { stdout: output.stdout, stderr: output.stderr.slice(0, index), exitCode: Number(suffix.trim()) };
      } catch { return { status: "uncertain" }; }
      await this.saveAction(file, { status: "completed", digest, ...result });
      return { status: "completed", ...result };
    }, 300000);
  }
  /**
   * Return the project to its imported baseline on a fresh branch before an implementation run.
   * The marker makes the reset happen once per operation key, so a retry never discards the run's own work.
   */
  async resetWorkspace(id: string, operationKey: string) {
    if (!/^obot-[a-f0-9]{24}$/.test(id)) throw new Error("Invalid project VM.");
    if (!/^[a-zA-Z0-9._:-]{1,200}$/.test(operationKey)) throw new Error("Invalid operation key.");
    const key = createHash("sha256").update(operationKey).digest("hex").slice(0, 24);
    // The anchor is owned by the VM user, outside the project the sandbox user can write; the Git commands run
    // in the same network namespace and privilege confinement as project actions, with repository-controlled execution disabled.
    const script = `set -eu
key="$1"; dir="$HOME/project"; marker="$HOME/.openbot/resets/$key"
if [ -e "$marker" ]; then echo already; exit 0; fi
if [ ! -d "$dir" ]; then echo no-baseline; exit 0; fi
# Legacy Git imports recorded their commit as source-revision. Never infer
# an anchor from the editable checkout or a plain-folder snapshot digest.
if [ ! -e "$HOME/.openbot/base-commit" ]; then
  legacy=$(cat "$HOME/.openbot/source-revision" 2>/dev/null || true)
  case "$legacy" in *[!a-f0-9]*|'') echo no-baseline; exit 0 ;; esac
  if [ "\${#legacy}" -ne 40 ]; then echo no-baseline; exit 0; fi
  base="$legacy"
else
  base=$(cat "$HOME/.openbot/base-commit")
fi
case "$base" in *[!a-f0-9]*) echo uncertain; exit 0 ;; esac
cd "$dir" || { echo uncertain; exit 0; }
outcome=$(sudo -n ip netns exec openbot-project unshare --mount --propagation private sh -c 'mount -t tmpfs -o nosuid,nodev,mode=755 tmpfs /run || exit 125; exec runuser -u openbot-project -- setpriv --no-new-privs -- "$@"' openbot-exec env GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_NO_REPLACE_OBJECTS=1 GIT_ATTR_NOSYSTEM=1 sh -eu -c 'g() { git -c core.hooksPath=/dev/null -c core.fsmonitor=false "$@"; }
g cat-file -e "$1^{commit}" || { echo uncertain; exit 0; }
g checkout -q -f --no-recurse-submodules -B "$2" "$1"
g clean -fdxq
echo reset' openbot-reset "$base" "run-$key") || outcome=uncertain
if [ "$outcome" = reset ]; then mkdir -p "$HOME/.openbot/resets" && : > "$marker"; fi
echo "$outcome"`;
    return registryTransaction(this.lockDirectory(id), async () => {
      try {
        const result = await this.command(["shell", id, "--", "sh", "-c", script, "openbot-reset", key]);
        const status = result.stdout.trim().split("\n").pop();
        return { status: status === "reset" || status === "already" || status === "no-baseline" ? status : "uncertain" };
      } catch { return { status: "uncertain" }; }
    }, 300000);
  }
  async importSource(id: string, root: string, source: string, replacement?: { expectedRevision: string }) {
    if (!/^obot-[a-f0-9]{24}$/.test(id)) throw new Error("Invalid project VM.");
    if (replacement && (typeof replacement.expectedRevision !== "string" || !/^[a-f0-9]{40,64}$/.test(replacement.expectedRevision))) throw new Error("Invalid source revision.");
    return registryTransaction(this.lockDirectory(id), async () => {
    const snapshot = await captureSource(root, source);
    try {
      const preserve = `if [ -e "$HOME/project" ] && [ -f "$HOME/.openbot/source-revision" ] && [ "$(cat "$HOME/.openbot/source-revision")" != "$1" ]; then
  if [ "$2" != replace ] || [ "$(cat "$HOME/.openbot/source-revision")" != "$3" ]; then exit 1; fi
  mkdir -p "$HOME/.openbot/backups"
  backup=$(mktemp -d "$HOME/.openbot/backups/source-XXXXXXXX")
  mv "$HOME/project" "$backup/project" 2>/dev/null || sudo -n mv "$HOME/project" "$backup/project"
fi
if [ ! -e "$HOME/project" ] && [ -f "$HOME/.openbot/source-revision" ] && [ "$(cat "$HOME/.openbot/source-revision")" != "$1" ]; then
  if [ "$2" != replace ] || [ "$(cat "$HOME/.openbot/source-revision")" != "$3" ]; then exit 1; fi
fi`;
      const guestCommand = snapshot.bundle
        ? `set -eu
mkdir -p "$HOME/.openbot"
file="$HOME/.openbot/source-$1.bundle"
stage="$HOME/.openbot/import-$1"
cat > "$file"
${preserve}
if [ -e "$HOME/project" ]; then
  if [ ! -f "$HOME/.openbot/source-revision" ] && [ -f "$HOME/.openbot/source-revision.pending" ]; then
    test "$(cat "$HOME/.openbot/source-revision.pending")" = "$1"
    mv "$HOME/.openbot/source-revision.pending" "$HOME/.openbot/source-revision"
  fi
  test -f "$HOME/.openbot/source-revision"
  test "$(cat "$HOME/.openbot/source-revision")" = "$1"
else
  rm -rf "$stage"
  git clone --no-local "$file" "$stage"
  test "$(git -C "$stage" rev-parse HEAD)" = "$1"
  git -C "$stage" rev-parse HEAD > "$HOME/.openbot/base-commit.pending"
  printf '%s' "$1" > "$HOME/.openbot/source-revision.pending"
  mv "$stage" "$HOME/project"
  mv "$HOME/.openbot/base-commit.pending" "$HOME/.openbot/base-commit"
  mv "$HOME/.openbot/source-revision.pending" "$HOME/.openbot/source-revision"
fi
rm -f "$file"
sync`
        : `set -eu
mkdir -p "$HOME/.openbot"
stage="$HOME/.openbot/import-$1"
${preserve}
if [ -e "$HOME/project" ]; then
  if [ ! -f "$HOME/.openbot/source-revision" ] && [ -f "$HOME/.openbot/source-revision.pending" ]; then
    test "$(cat "$HOME/.openbot/source-revision.pending")" = "$1"
    mv "$HOME/.openbot/source-revision.pending" "$HOME/.openbot/source-revision"
  fi
  test -f "$HOME/.openbot/source-revision"
  test "$(cat "$HOME/.openbot/source-revision")" = "$1"
  cat >/dev/null
else
  rm -rf "$stage"
  mkdir "$stage"
  tar -xf - -C "$stage"
  rm -rf "$stage/.git"
  git -C "$stage" init -q -b master
  git -C "$stage" -c core.hooksPath=/dev/null -c core.fsmonitor=false add -A
  git -C "$stage" -c core.hooksPath=/dev/null -c core.fsmonitor=false -c user.name=OpenBot -c user.email=openbot@localhost commit -q --no-verify --allow-empty -m "Imported source $1"
  git -C "$stage" rev-parse HEAD > "$HOME/.openbot/base-commit.pending"
  printf '%s' "$1" > "$HOME/.openbot/source-revision.pending"
  mv "$stage" "$HOME/project"
  mv "$HOME/.openbot/base-commit.pending" "$HOME/.openbot/base-commit"
  mv "$HOME/.openbot/source-revision.pending" "$HOME/.openbot/source-revision"
fi
sync`;
      await new Promise<void>((resolve, reject) => {
        const child = spawn(this.binary, ["shell", id, "--", "sh", "-c", guestCommand, "workspace-import", snapshot.digest, replacement ? "replace" : "initial", replacement?.expectedRevision ?? ""], { stdio: ["pipe", "ignore", "pipe"] });
        const stream = createReadStream(snapshot.bundle ?? snapshot.archive);
        const timeout = setTimeout(() => child.kill("SIGKILL"), 240000);
        child.once("error", error => { clearTimeout(timeout); reject(error); });
        stream.once("error", error => { child.kill("SIGKILL"); reject(error); });
        child.stdin.once("error", error => { stream.destroy(); child.kill("SIGKILL"); reject(error); });
        child.stderr.resume();
        stream.pipe(child.stdin);
        child.once("close", code => { clearTimeout(timeout); code === 0 ? resolve() : reject(new Error("Guest source import failed.")); });
      });
      await this.prepareProject(id);
      return { revision: snapshot.digest, files: snapshot.files, excludedPaths: snapshot.excludedPaths ?? [], excludesUncommittedChanges: snapshot.excludesUncommittedChanges ?? false };
    } finally { await snapshot.cleanup(); }
    }, 300000);
  }
}
