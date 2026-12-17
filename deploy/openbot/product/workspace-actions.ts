import { createHash } from "node:crypto";
import { ProductError, requireBotProject, requireOperational, requireProject, type ProductActor, type ProductQuery } from "./access.js";
import type { ProductModule } from "./module.js";
import { workspaceCall } from "./workspace.js";
import { requireReadyReports } from "./readiness-gate.js";

export type WorkspaceActionContext = {
  actor: ProductActor; projectId: string; assignmentId: string; nativeBotId: string;
  actionId: string; tool: string; operationKey: string; channelId?: string; qaRevision?: string; draft?: string;
};

/** Only call from a native authenticated bot turn; do not accept its identity or tool from user input. */
export async function authorizedWorkspaceAction(module: ProductModule, context: WorkspaceActionContext, argv?: string[]) {
  return module.database.begin(transaction => authorizedWorkspaceActionInTransaction(module, transaction, context, argv));
}

/** The transaction must remain open through the provider call and its authorization locks. */
export async function authorizedWorkspaceActionInTransaction(module: ProductModule, transaction: ProductQuery, context: WorkspaceActionContext, argv?: string[]) {
  if (typeof context.operationKey !== "string" || !/^[a-zA-Z0-9._:-]{1,200}$/.test(context.operationKey)) {
    throw new ProductError(422, "invalid_operation", "A valid operation key is required.");
  }
  if (context.channelId) {
    const binding = await requireBotProject(transaction, context.actor, context.channelId, context.nativeBotId, "work", context.assignmentId);
    if (binding.project.id !== context.projectId || binding.assignmentId !== context.assignmentId) {
      throw new ProductError(404, "project_not_found", "Project not found.");
    }
  }
  const project = await requireProject(transaction, context.actor, context.projectId, "work");
  requireOperational(project);
  const [assignment] = await transaction.unsafe<{ roleKey: string; nativeBotId: string }>(
    'select role_key as "roleKey", native_bot_id as "nativeBotId" from bp_assignments where project_id=$1 and id=$2 for share',
    [project.id, context.assignmentId],
  );
  if (!assignment || assignment.nativeBotId !== context.nativeBotId) {
    throw new ProductError(403, "assignment_denied", "This bot is not assigned to the project.");
  }
  const definition = await module.definitionFor(project);
  const role = definition.business?.roles.find(item => item.id === assignment.roleKey);
  const agent = definition.agents.find(item => item.id === assignment.nativeBotId);
  const action = definition.business?.actions.find(item => item.id === context.actionId);
  if (!role || role.agentId !== assignment.nativeBotId || !role.actions.includes(context.actionId)
    || !action || action.role !== role.id || !agent?.tools.includes(context.tool) || !["workspace-edit", "test-runner"].includes(context.tool)) {
    throw new ProductError(403, "tool_denied", "This project role cannot use that tool for this action.");
  }
  if (context.qaRevision !== undefined && (context.tool !== 'test-runner' || definition.projectType !== 'software-development' ||
      !action.outputTypes.includes('qa-evidence') || !/^[a-f0-9]{40,64}$/.test(context.qaRevision))) {
    throw new ProductError(403, 'tool_denied', 'This action cannot run a protected QA candidate.');
  }
  if (definition.projectType === 'software-development' && action.outputTypes.includes('qa-evidence') && !context.qaRevision) {
    throw new ProductError(409, 'qa_candidate_required', 'QA must run through the protected candidate workspace.');
  }
  // Approval-protected effects must use the dedicated release gate. Until that
  // gate verifies the exact candidate and target, a shell cannot dispatch them.
  if (action.approvalRequired) throw new ProductError(409, "approval_gate_unavailable", "This action requires the release approval gate.");
  if (!definition.business) throw new ProductError(409, "blueprint_unavailable", "The project blueprint is unavailable.");
  await requireReadyReports(transaction, project.id, definition.business.roles);
  const [vm] = await transaction.unsafe<{ providerId: string | null; sourceRevision: string | null; state: string }>(
    'select provider_id as "providerId", source_revision as "sourceRevision", state from bp_project_vms where project_id=$1 for share', [project.id],
  );
  if (!vm?.providerId || vm.state !== "Ready") {
    throw new ProductError(409, "workspace_unavailable", "The project workspace is unavailable.");
  }
  const binding = { installationId: project.installationId, projectId: project.id };
  const health = await workspaceCall("check", binding);
  if (health.id === vm.providerId && health.status === "IsolationUnverified") {
    throw new ProductError(409, "workspace_isolation_unverified", "The project workspace network isolation has not been verified.");
  }
  if (!health.ready || health.id !== vm.providerId) {
    throw new ProductError(409, "workspace_unavailable", "The project workspace is unavailable.");
  }
  if (health.isolated !== true) {
    throw new ProductError(409, "workspace_isolation_unverified", "The project workspace network isolation has not been verified.");
  }
  if (context.qaRevision && health.qaSandbox !== 'git-readonly-v1') {
    throw new ProductError(409, 'qa_sandbox_unavailable', 'The workspace provider does not support the protected QA sandbox.');
  }
  if (definition.business.artifactTypes.some(item => item.id === "source-code")) {
    const [source] = await transaction.unsafe<{ id: string }>(`select id from bp_artifacts
      where project_id=$1 and type_key='source-code' and status='supplied'
        and (allowed_user_ids is null or $2=any(allowed_user_ids)) for share`, [project.id, context.actor.id]);
    if (!source || !vm.sourceRevision) throw new ProductError(409, "workspace_source_unavailable", "The project source is unavailable to this user.");
    const state = await workspaceCall("source", binding);
    if (!state.hasProject || state.revision !== vm.sourceRevision) throw new ProductError(409, "workspace_source_unavailable", "The workspace source revision is not current.");
  }
  // A caller must not be able to retrieve another assignment's operation output
  // by guessing its operation key. Keep the derived key stable for retries.
  const operationKey = createHash("sha256").update(JSON.stringify([
    project.id, context.assignmentId, context.actionId, context.tool, context.operationKey,
  ])).digest("hex");
  return workspaceCall(argv ? "run" : "reconcile", { ...binding, operationKey,
    ...(context.draft ? { draft: context.draft } : {}),
    ...(argv ? { argv, ...(context.qaRevision ? { qa: { revision: context.qaRevision } } : {}) } : {}) });
}

/** Bind a native bot callback to its authenticated conversation and recheck it at dispatch. */
export async function conversationWorkspaceAction(module: ProductModule, context: {
  actor: ProductActor; channelId: string; nativeBotId: string;
  actionId: string; tool: string; operationKey: string;
}, argv?: string[]) {
  const binding = await requireBotProject(module.database, context.actor, context.channelId, context.nativeBotId, "work");
  return authorizedWorkspaceAction(module, { ...context, projectId: binding.project.id, assignmentId: binding.assignmentId }, argv);
}

/** Run a declared fixed method in the active, delivery-bound phase. The provider owns the command and result receipt. */
export async function runPhaseMethod(tx: ProductQuery,
  request: import('./phase-activity.js').PhaseRequest, stepId: string, parameters: Record<string, string>) {
  const { resolvePhaseActivity } = await import('./phase-activity.js');
  const { contentDigest } = await import('./store.js');
  await tx.unsafe('select id from bp_workflow_runs where project_id=$1 and id=$2 for update', [request.projectId, request.runId]);
  const phase = await resolvePhaseActivity(tx, request);
  const definition = phase.definition.business;
  const stage = definition?.reviewStages?.find(stage => stage.sourcePhase === request.phase);
  const method = stage && definition?.methods?.find(method => method.stage === stage.id && method.role === phase.role.id);
  const step = method?.steps.find(step => step.id === stepId);
  const tool = step && phase.definition.tools.find(tool => tool.id === step.tool && tool.transport === 'method');
  if (!stage || !step || !tool?.commandTemplate || !phase.delivery?.claimId || phase.action.approvalRequired) {
    throw new ProductError(403, 'method_not_declared', 'This active phase has no authorized method for that step.');
  }
  const [receipt] = await tx.unsafe<{ digest: string }>(`
    select request_digest as digest from bp_phase_activity_receipts where project_id=$1 and run_id=$2 and occurrence_id=$3
      and attempt=$4 and state='Running' for share`, [request.projectId, request.runId, phase.occurrenceId, phase.attempt]);
  if (receipt?.digest !== contentDigest(request)) throw new ProductError(409, 'phase_unavailable', 'The active method claim could not be verified.');
  const values = tool.commandTemplate.parameters;
  if (Object.keys(parameters).length !== values.length || values.some(parameter => typeof parameters[parameter.id] !== 'string'
    || parameters[parameter.id].length > 500 || !new RegExp(`^(?:${parameter.pattern})$`).test(parameters[parameter.id]))) {
    throw new ProductError(422, 'method_parameters_invalid', 'Supply the declared method parameters.');
  }
  const [round] = await tx.unsafe<{ round: number }>(`
    select round from bp_stage_rounds where project_id=$1 and thread_id=$2 and stage=$3 and closed_at is null for share`,
  [request.projectId, phase.delivery.threadId, stage.id]);
  if (!round) throw new ProductError(409, 'review_unavailable', 'Open the current review round before running its method.');
  const paramDigest = contentDigest(values.map(parameter => [parameter.id, parameters[parameter.id]]));
  const operationKey = contentDigest([request.projectId, request.runId, phase.occurrenceId, phase.attempt, step.id]);
  const result = await workspaceCall('method', { installationId: request.installationId, projectId: request.projectId,
    operationKey, tool: tool.id, parameters });
  if (result.status !== 'completed' || result.tool !== tool.id || typeof result.version !== 'string'
      || result.version.length > 100 || result.parameterDigest !== paramDigest ||
      typeof result.resultDigest !== 'string' || !/^[a-f0-9]{64}$/.test(result.resultDigest)
      || !Number.isInteger(result.exitCode) || result.exitCode! < 0 || result.exitCode! > 255) {
    throw new ProductError(409, 'method_evidence_unavailable', 'The workspace provider could not confirm that method result.');
  }
  await tx.unsafe(`
    insert into bp_method_provider_receipts(project_id,run_id,occurrence_id,attempt,thread_id,stage,round,role,step_key,
      tool_key,tool_version,exit_code,parameter_digest,result_digest)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
    on conflict(project_id,run_id,occurrence_id,attempt,step_key) do nothing`,
  [request.projectId, request.runId, phase.occurrenceId, phase.attempt, phase.delivery.threadId,
    stage.id, round.round, phase.role.id, step.id, tool.id, result.version, result.exitCode, paramDigest, result.resultDigest]);
  return { step: step.id, tool: tool.id, version: result.version, exitCode: result.exitCode, evidence: result.resultDigest };
}
