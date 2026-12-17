import { createHash } from 'node:crypto';
import type { CommandTemplate } from '../../src/types.js';

export type InstalledMethod = { tool: string; version: string; template: CommandTemplate };
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function materializeMethod(method: InstalledMethod, values: unknown) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('Invalid method parameters.');
  const args = values as Record<string, unknown>;
  const { argv, parameters } = method.template;
  if (!argv[0]?.startsWith('/') || /\{|\}/.test(argv[0]) || Object.keys(args).length !== parameters.length) {
    throw new Error('Invalid installed method template.');
  }
  for (const parameter of parameters) {
    const value = args[parameter.id];
    if (typeof value !== 'string' || value.length > 500 || value.includes('\0') ||
        !new RegExp(`^(?:${parameter.pattern})$`).test(value)) throw new Error('Invalid method parameters.');
  }
  const rendered = argv.map(argument => argument.replace(/\{([^}]+)\}/g, (_, key: string) => {
    const value = args[key];
    if (typeof value !== 'string') throw new Error('An installed method parameter is unavailable.');
    return value;
  }));
  return { argv: rendered, parameterDigest: digest(parameters.map(parameter => [parameter.id, args[parameter.id]])) };
}

export async function runInstalledMethod(method: InstalledMethod, parameters: unknown, run: (argv: string[]) => Promise<{
  status: string; exitCode?: number; stdout?: string; stderr?: string;
}>) {
  const { argv, parameterDigest } = materializeMethod(method, parameters);
  const result = await run(argv);
  if (result.status !== 'completed') return { status: result.status };
  return { status: result.status, exitCode: result.exitCode, tool: method.tool, version: method.version, parameterDigest,
    resultDigest: digest([result.exitCode, result.stdout, result.stderr]) };
}
