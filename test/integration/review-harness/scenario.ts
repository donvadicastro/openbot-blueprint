import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { uncoveredRequirements } from './required.ts';

export type DeliveryScenario = {
  id: string;
  number: number;
  title: string;
  covers: string[];
  blueprint: string;
  runner: 'delivery';
  setup: { participants: string[] };
  steps: { actor: 'user'; action: 'post-text'; to: string[]; text: string }[];
  scripts: Record<string, { reply?: string; method?: string; fail?: boolean; rejectedScores?: ('missing' | 'no-explanation')[] }>;
  methods?: Record<string, string>;
  expect: { deliveries: string[]; invoked: string[]; failed?: string[]; corrections?: string[] };
};

export type EscalationScenario = Pick<DeliveryScenario, 'id' | 'number' | 'title' | 'covers' | 'blueprint' | 'setup'> & {
  runner: 'escalation';
  steps: { actor: 'user' | `bot:${string}`; action: 'post'; to: string[]; type: string; payload: Record<string, unknown> }[];
  expect: { botResolutionRefused: boolean; blockingUntilUserDecision: boolean; reviewStillRequired: boolean };
};

export type MemoryScenario = Pick<DeliveryScenario, 'id' | 'number' | 'title' | 'covers' | 'blueprint' | 'setup'> & {
  runner: 'memory';
  steps: { actor: 'user'; action: 'post-text'; to: [string]; text: string }[];
  memory: { problem: string; resolution: string; appliesWhen: string };
  expect: { active: number; removal?: boolean };
};

export type StageScenario = Pick<DeliveryScenario, 'id' | 'number' | 'title' | 'covers' | 'blueprint'> & {
  runner: 'stage';
  setup: { stage: string; round: number; participants: string[]; extraRoles?: string[]; acknowledged?: boolean; presented?: boolean; priorStages?: string[] };
  /** Each variant runs the steps again on a fresh thread with its own scores and expects the named acknowledgment result. */
  variants?: { name: string; scores?: Record<string, number>; steps?: StageScenario['steps']; expect?: Record<string, unknown> }[];
  steps: { actor: string; action: string; type?: string; to?: string[]; payload?: Record<string, unknown>; text?: string; note?: string; phase?: string; role?: string; step?: string }[];
  expect: Record<string, unknown>;
};

export type GateScenario = Omit<StageScenario, 'runner'> & { runner: 'gate' };

export async function loadScenarios(directory: string, requested: string[]) {
  const files = (await readdir(directory)).filter(file => file.endsWith('.json')).sort();
  const implemented: (DeliveryScenario | EscalationScenario | MemoryScenario | StageScenario | GateScenario)[] = [];
  const pending: string[] = [];
  const declared = new Set<string>();
  for (const file of files) {
    const candidate = JSON.parse(await readFile(join(directory, file), 'utf8'));
    if (!/^S\d{2}$/.test(candidate.id) || !Array.isArray(candidate.steps) || !candidate.expect) {
      throw new Error(`Invalid scenario: ${file}`);
    }
    if (declared.has(candidate.id)) throw new Error(`Duplicate scenario: ${candidate.id}`);
    declared.add(candidate.id);
    if (requested.length && !requested.includes(candidate.id)) continue;
    if (candidate.runner === 'escalation' || candidate.runner === 'memory' || candidate.runner === 'stage' || candidate.runner === 'gate') {
      implemented.push(candidate);
      continue;
    }
    if (candidate.runner !== 'delivery') {
      pending.push(candidate.id);
      continue;
    }
    if (!candidate.scripts || !Array.isArray(candidate.expect.deliveries) || !Array.isArray(candidate.expect.invoked)) {
      throw new Error(`Incomplete delivery scenario: ${file}`);
    }
    implemented.push(candidate);
  }
  if (!implemented.length || requested.some(id => !implemented.some(scenario => scenario.id === id))) {
    throw new Error(`No executor for requested scenario(s): ${requested.join(', ') || 'all'}`);
  }
  const missing = requested.length ? [] : Array.from({ length: 46 }, (_, index) => `S${String(index + 1).padStart(2, '0')}`)
    .filter(id => !declared.has(id));
  // A run of every scenario must cover each requirement FR-009 names; a run of chosen scenarios cannot
  const uncovered = requested.length ? [] : uncoveredRequirements(implemented.map(scenario => scenario.id));
  return { implemented, pending, missing, uncovered };
}
