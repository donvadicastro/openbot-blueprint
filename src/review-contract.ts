import { validateDataSchema } from './business.js';
import { REVIEW_STAGE_IDS, type Blueprint, type ReviewStage } from './types.js';

/** Principals a message type may name besides business roles. */
export const PRODUCER_TOKENS = ['user', 'system', 'any-role', 'previous-owner'] as const;
export const CONSUMER_TOKENS = ['user', 'any-role', 'participants', 'owner', 'reporter', 'affected-roles', 'previous-owner', 'assignee', 'unanswered-recipient', 'entry-holder', 'sender'] as const;

/** Roles TEAM_LEAD may originate guidance for. Without a declaration the product manager is the default direct report. */
export function directReportsOf(blueprint: Pick<Blueprint, 'business'>, role: string): string[] {
  const declared = blueprint.business?.reportingLines?.find(line => line.role === role);
  if (declared) return declared.directReports;
  return role === blueprint.business?.teamLeadRole && blueprint.business.roles.some(item => item.id === 'pm') ? ['pm'] : [];
}

/** Phases reachable from a phase, excluding the phase itself, through the transitions of the workflows that contain it. */
function reachableFrom(blueprint: Blueprint, phase: string): Set<string> {
  const reached = new Set<string>();
  for (const workflow of blueprint.business?.workflows ?? []) {
    const queue = [phase];
    const seen = new Set<string>();
    while (queue.length) {
      const current = queue.shift()!;
      if (seen.has(current)) continue;
      seen.add(current);
      for (const transition of workflow.transitions) {
        if (transition.from === current) { reached.add(transition.to); queue.push(transition.to); }
      }
    }
  }
  reached.delete(phase);
  return reached;
}

/** Checks the optional review configuration: stages, methods, method tools, limits, and reporting lines. */
export function validateReview(blueprint: Blueprint): string[] {
  const errors: string[] = [];
  const fail = (message: string) => errors.push(message);
  const roles = new Set(blueprint.business?.roles.map(role => role.id) ?? []);
  const artifacts = new Set(blueprint.business?.artifactTypes.map(type => type.id) ?? []);
  const phases = new Set(blueprint.business?.workflows.flatMap(workflow => workflow.phases.map(phase => phase.id)) ?? []);
  const role = (id: string, context: string) => { if (!roles.has(id)) fail(`${context}: unknown role ${id}`); };
  const tools = new Map(blueprint.tools.map(tool => [tool.id, tool]));

  // Method tools run one fixed command template, so the command line is never assembled by a bot
  for (const tool of blueprint.tools) {
    if (tool.transport === 'method') {
      if (!tool.commandTemplate) { fail(`${tool.id}: method tool needs commandTemplate`); continue; }
      const declared = new Set<string>();
      for (const parameter of tool.commandTemplate.parameters) {
        if (declared.has(parameter.id)) fail(`${tool.id}: duplicate parameter ${parameter.id}`);
        declared.add(parameter.id);
        try { new RegExp(parameter.pattern); } catch { fail(`${tool.id}: parameter ${parameter.id} has an invalid pattern`); continue; }
        if (!parameter.pattern.startsWith('^') || !parameter.pattern.endsWith('$')) fail(`${tool.id}: parameter ${parameter.id} pattern must be anchored with ^ and $`);
      }
      const [executable, ...rest] = tool.commandTemplate.argv;
      if (/\{[^}]*\}/.test(executable)) fail(`${tool.id}: the executable cannot be a placeholder`);
      for (const argument of rest) {
        for (const [, name] of argument.matchAll(/\{([^}]*)\}/g)) {
          if (!declared.has(name)) fail(`${tool.id}: argv uses undeclared parameter ${name}`);
        }
      }
    } else if (tool.commandTemplate) {
      fail(`${tool.id}: commandTemplate requires method transport`);
    }
  }

  const review = blueprint.business;
  const stages = review?.reviewStages;
  if (stages) {
    const seen = new Set<string>();
    let previousIndex = -1;
    for (const stage of stages) {
      const context = `stage ${stage.id}`;
      if (seen.has(stage.id)) { fail(`duplicate stage ${stage.id}`); continue; }
      seen.add(stage.id);
      const index = REVIEW_STAGE_IDS.indexOf(stage.id);
      if (index < previousIndex) fail(`stage order: ${stage.id} must come before ${REVIEW_STAGE_IDS[previousIndex]}`);
      previousIndex = Math.max(previousIndex, index);
      if (!artifacts.has(stage.reviewedRecord)) fail(`${context}: unknown artifact type ${stage.reviewedRecord}`);
      stage.minimumRoles.forEach(id => role(id, context));
      if (stage.nextOwnerRole) role(stage.nextOwnerRole, context);
      stageOrder(blueprint, stage, phases, fail);
    }
  }

  const stageIds = new Set(stages?.map(stage => stage.id) ?? []);
  const methodKeys = new Set<string>();
  for (const method of review?.methods ?? []) {
    const context = `method ${method.role}/${method.stage}`;
    role(method.role, context);
    if (!stageIds.has(method.stage)) fail(`${context}: stage ${method.stage} is not declared`);
    if (methodKeys.has(`${method.role}/${method.stage}`)) fail(`${context}: duplicate method`);
    methodKeys.add(`${method.role}/${method.stage}`);
    const steps = new Set<string>();
    for (const step of method.steps) {
      if (steps.has(step.id)) fail(`${context}: duplicate step ${step.id}`);
      steps.add(step.id);
      const tool = tools.get(step.tool);
      if (!tool) fail(`${context}: step ${step.id} uses unknown tool ${step.tool}`);
      else if (tool.transport !== 'method') fail(`${context}: step ${step.id} tool ${step.tool} is not a method tool`);
    }
  }

  const typeIds = new Set<string>();
  for (const type of review?.messageTypes ?? []) {
    const context = `message type ${type.id}`;
    if (typeIds.has(type.id)) fail(`${context}: duplicate message type`);
    typeIds.add(type.id);
    for (const id of type.producers) if (!roles.has(id) && !(PRODUCER_TOKENS as readonly string[]).includes(id)) fail(`${context}: unknown producer ${id}`);
    for (const id of type.consumers) if (!roles.has(id) && !(CONSUMER_TOKENS as readonly string[]).includes(id)) fail(`${context}: unknown consumer ${id}`);
    errors.push(...validateDataSchema(type.schema, context));
    const properties = (type.schema.properties ?? {}) as Record<string, unknown>;
    const required = (type.schema.required ?? []) as string[];
    for (const field of type.summaryFields) {
      if (!(field in properties)) fail(`${context}: summary field ${field} is not in the schema`);
      else if (!required.includes(field)) fail(`${context}: summary field ${field} must be required`);
    }
    if (!type.gateCritical && type.summaryFields.length) fail(`${context}: only gate-critical types declare summary fields`);
  }

  const lines = new Set<string>();
  for (const line of review?.reportingLines ?? []) {
    role(line.role, 'reportingLines');
    if (lines.has(line.role)) fail(`reportingLines: duplicate line for ${line.role}`);
    lines.add(line.role);
    for (const id of line.directReports) {
      role(id, 'reportingLines');
      if (id === line.role) fail(`reportingLines: ${id} cannot report to itself`);
    }
  }
  return errors;
}

/** A stage may unlock only phases that follow its source phase in a workflow. */
function stageOrder(blueprint: Blueprint, stage: ReviewStage, phases: Set<string>, fail: (message: string) => void) {
  if (!phases.has(stage.sourcePhase)) { fail(`stage ${stage.id}: unknown phase ${stage.sourcePhase}`); return; }
  const later = reachableFrom(blueprint, stage.sourcePhase);
  for (const phase of stage.unlocks) {
    if (!phases.has(phase)) fail(`stage ${stage.id}: unknown phase ${phase}`);
    else if (!later.has(phase)) fail(`stage ${stage.id}: unlocks ${phase} before its source phase ${stage.sourcePhase}`);
  }
}
