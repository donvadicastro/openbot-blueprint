import { createHash } from 'node:crypto';
import type { Blueprint, CommandTemplate } from '../../src/types.js';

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

/** The toolchain entry that provides each fixed executable, so a method always records the version that was installed. */
const executables: Record<string, (toolchain: NonNullable<Extract<NonNullable<Blueprint['business']>['initialization']['workspace'], { kind: 'vm' }>['toolchain']>) => string | undefined> = {
  '/usr/local/bin/specify': toolchain => toolchain.tools?.specKit?.version,
  '/usr/local/bin/rg': toolchain => toolchain.tools?.ripgrep?.version,
  '/usr/bin/npm': toolchain => toolchain.node.version,
};

/**
 * The method tools a workspace provider will run, taken from the blueprint. A tool whose executable the toolchain does not
 * provide is refused, because its evidence could not name the version that ran.
 */
export function installedMethodsFromBlueprint(blueprint: Blueprint): InstalledMethod[] {
  const workspace = blueprint.business?.initialization.workspace;
  const toolchain = workspace?.kind === 'vm' ? workspace.toolchain : undefined;
  return blueprint.tools.filter(tool => tool.transport === 'method').map(tool => {
    const template = tool.commandTemplate;
    const version = template && toolchain ? executables[template.argv[0]]?.(toolchain) : undefined;
    if (!template || !version) throw new Error(`The method tool ${tool.id} has no pinned toolchain entry.`);
    return { tool: tool.id, version, template };
  });
}
