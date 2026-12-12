import { lookup as dnsLookup } from 'node:dns/promises';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { connect as tcpConnect, type AddressInfo, type Socket } from 'node:net';
import { dependencyAuthorityGateway } from './authority-gateway.js';
import { prepareDependencyAuthority } from './dependency-authority.js';
import {
  discoverProtectedAddresses,
  parseDependencyEgressPolicy,
  type DependencyEgressPolicy,
} from './egress-policy.js';
import { dependencyEgressProxy } from './egress-proxy.js';

export type WorkspaceEgressConfig = {
  policy: DependencyEgressPolicy;
  externalAddresses: readonly string[];
  lookup?: (hostname: string) => Promise<{ address: string; family: number }[]>;
  requestUpstream?: (options: RequestOptions, onResponse: (response: IncomingMessage) => void) => ClientRequest;
};

export type WorkspaceEgressGateway = {
  caCertificate: Buffer;
  port: number;
  close(): Promise<void>;
};

/** Parse optional dependency egress settings from environment variables. Fail closed on invalid configuration. */
export function workspaceEgressFromEnv(env: Record<string, string | undefined> = process.env): WorkspaceEgressConfig | undefined {
  const rawPolicy = env.WORKSPACE_EGRESS_POLICY?.trim();
  if (!rawPolicy) return undefined;
  const policy = parseDependencyEgressPolicy(JSON.parse(rawPolicy));
  if (!policy.destinations.length) return undefined;
  const rawExternal = env.WORKSPACE_EGRESS_EXTERNAL_ADDRESSES?.trim();
  const externalAddresses = rawExternal ? rawExternal.split(',').map(item => item.trim()).filter(Boolean) : [];
  // Fail closed at startup if the operator did not provide authoritative external host addresses.
  discoverProtectedAddresses(externalAddresses);
  return { policy, externalAddresses };
}

/** Start the host-side TLS authority gateway and CONNECT proxy for one project workspace. */
export async function startWorkspaceEgressGateway(
  authorityDirectory: string,
  config: WorkspaceEgressConfig,
): Promise<WorkspaceEgressGateway> {
  const policy = parseDependencyEgressPolicy(config.policy);
  if (!policy.destinations.length) throw new Error('Dependency egress requires at least one destination.');
  const protectedAddresses = async () => discoverProtectedAddresses(config.externalAddresses);
  await protectedAddresses();
  const lookup = config.lookup ?? (hostname => dnsLookup(hostname, { all: true, family: 4 }));
  const authority = await prepareDependencyAuthority(authorityDirectory, policy);
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  };
  const gateway = dependencyAuthorityGateway(policy, {
    certificates: authority.certificates,
    lookup,
    protectedAddresses,
    ...(config.requestUpstream ? { requestUpstream: config.requestUpstream } : {}),
  });
  gateway.on('connection', track);
  const gatewayPort = await new Promise<number>((resolve, reject) => {
    gateway.once('error', reject);
    gateway.listen(0, '127.0.0.1', () => {
      gateway.removeListener('error', reject);
      resolve((gateway.address() as AddressInfo).port);
    });
  });
  const proxy = dependencyEgressProxy(policy, {
    lookup,
    protectedAddresses,
    connect: () => tcpConnect(gatewayPort, '127.0.0.1'),
  });
  proxy.on('connection', track);
  let proxyPort: number;
  try {
    proxyPort = await new Promise<number>((resolve, reject) => {
      proxy.once('error', reject);
      proxy.listen(0, '127.0.0.1', () => {
        proxy.removeListener('error', reject);
        resolve((proxy.address() as AddressInfo).port);
      });
    });
  } catch (error) {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => gateway.close(() => resolve()));
    throw error;
  }
  return {
    caCertificate: authority.caCertificate,
    port: proxyPort,
    async close() {
      for (const socket of sockets) socket.destroy();
      await Promise.all([
        new Promise<void>(resolve => proxy.close(() => resolve())),
        new Promise<void>(resolve => gateway.close(() => resolve())),
      ]);
    },
  };
}
