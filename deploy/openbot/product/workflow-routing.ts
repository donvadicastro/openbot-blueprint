import { validateContract } from "./contract/blueprint-contract.js";
import type { Blueprint, BusinessWorkflow } from "./contract/types.js";
import { randomUUID } from "node:crypto";
import { ProductError, requireOperational, type ProductActor, type ProductQuery } from "./access.js";
import { contentDigest, type JsonValue } from "./store.js";
import { requireReadyReports } from "./readiness-gate.js";
import type { ProductModule } from "./module.js";
import { recordLeadRequest, requireSignedLead } from "./lead-requests.js";
import { resolveWorkflowInputs } from "./workflow-inputs.js";
import { assertViable, checkedSnapshot, configuredStagingTarget, evaluateStrategy, linkStrategyRequest, normalizeProposal, publishStrategyRevision,
  readCurrentStrategy, readStrategyFacts, requireNoUnreconciledEffects } from "./work-strategy.js";
import { publishLeadNotice } from "./chat-events.js";
import { acceptChange } from "./monitored-changes.js";

/** The signed Team Lead turn that issued a request: identities come from the native run, never tool arguments. */
export type LeadAuthorship = { assignmentId: string; botId: string; runId: string; messageId?: string; reason?: string };

export type WorkflowProposal = { workflow: BusinessWorkflow; rationale: string; guidance: string[] };

/** The Team Lead supplies its interpretation; the user does not select a workflow. */
export function selectWorkflow(blueprint: Blueprint, schema: unknown, interpretation: {
  workflowId?: string; needsClarification?: string; temporary?: WorkflowProposal;
}) {
  if (!blueprint.business) throw new ProductError(409, "blueprint_unavailable", "This blueprint does not define business workflows.");
  if (!interpretation || typeof interpretation !== "object" || Array.isArray(interpretation) ||
      Object.keys(interpretation).some(key => !["workflowId", "needsClarification", "temporary"].includes(key))) {
    throw new ProductError(422, "invalid_workflow_interpretation", "Provide exactly one workflow choice, clarification question, or temporary proposal.");
  }
  const selected = [interpretation.workflowId !== undefined, interpretation.needsClarification !== undefined,
    interpretation.temporary !== undefined].filter(Boolean).length;
  if (selected !== 1) throw new ProductError(422, "invalid_workflow_interpretation", "Provide exactly one workflow choice, clarification question, or temporary proposal.");
  if (interpretation.needsClarification !== undefined) {
    if (typeof interpretation.needsClarification !== "string" || !interpretation.needsClarification.trim() || interpretation.needsClarification.length > 4000 || interpretation.needsClarification.includes('\0')) {
      throw new ProductError(422, "invalid_workflow_interpretation", "A clarification question must be readable text.");
    }
    return { status: "needs-input" as const, question: interpretation.needsClarification.trim() };
  }
  if (interpretation.workflowId !== undefined) {
    if (typeof interpretation.workflowId !== "string" || !interpretation.workflowId.trim() || interpretation.workflowId.length > 200 || interpretation.workflowId.includes('\0')) {
      throw new ProductError(422, "invalid_workflow_interpretation", "A workflow choice must identify a published workflow.");
    }
    const workflow = blueprint.business.workflows.find(item => item.id === interpretation.workflowId);
    if (!workflow) throw new ProductError(422, "unknown_workflow", "The selected workflow is not in this project's blueprint.");
    return { status: "selected" as const, temporary: false as const, workflow, digest: contentDigest(workflow as unknown as JsonValue), guidance: [] as string[] };
  }
  const proposal = interpretation.temporary;
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal) || typeof proposal.rationale !== "string" || !proposal.rationale.trim() || proposal.rationale.length > 4000 || proposal.rationale.includes('\0') || !Array.isArray(proposal.guidance)
    || !proposal.guidance.length || proposal.guidance.length > 50 || proposal.guidance.some(item => typeof item !== "string" || !item.trim() || item.length > 2000 || item.includes('\0'))) {
    throw new ProductError(422, "workflow_guidance_required", "A temporary workflow needs a rationale and guidance references.");
  }
  // Temporary plans must not bypass the published release gate.
  const protectedActions = new Set(blueprint.business.actions.filter(action => action.approvalRequired).map(action => action.id));
  const phases = Array.isArray(proposal.workflow?.phases) ? proposal.workflow.phases : [];
  // Only the deployment action may be approval-protected, and it must follow the
  // published release-preparation gate rather than an ad hoc path.
  const usedProtected = phases.filter(phase => phase.action && protectedActions.has(phase.action)).map(phase => phase.action);
  if (usedProtected.some(id => id !== "deploy")) {
    throw new ProductError(409, "release_gate_unavailable", "This temporary workflow requires a release approval gate that is not available yet.");
  }
  const releasePhase = phases.find(phase => phase.action === "prepare-release");
  const deployPhase = phases.find(phase => phase.action === "deploy");
  if (deployPhase) {
    const grouped = releasePhase && Array.isArray(proposal.workflow?.transitions) &&
      proposal.workflow.transitions.some(transition => transition.from === releasePhase.id && transition.to === deployPhase.id && transition.when?.status === "succeeded") &&
      proposal.workflow.transitions.every(transition => transition.to !== deployPhase.id || transition.from === releasePhase.id);
    if (!grouped) throw new ProductError(409, "release_gate_unavailable", "A temporary software workflow must pass release preparation before deployment.");
  }
  // Blueprint versions published before interests were declared are validated with an explicit empty set.
  const roles = blueprint.business.roles.map(role => role.interests ? role : { ...role, interests: { version: 1, items: [] } });
  // Review stages and methods were validated when the blueprint was published and name phases outside this one workflow
  const { reviewStages: _stages, methods: _methods, ...business } = blueprint.business;
  const candidate = { ...blueprint, business: { ...business, roles, workflows: [proposal.workflow] } };
  const failures = validateContract(candidate, schema as Parameters<typeof validateContract>[1]);
  if (failures.length) throw new ProductError(422, "invalid_workflow", failures.join("; "));
  const plan = { workflow: proposal.workflow, rationale: proposal.rationale.trim(), guidance: proposal.guidance.map(item => item.trim()) };
  return { status: "selected" as const, temporary: true as const, ...plan, digest: contentDigest(plan as unknown as JsonValue) };
}

/** The phases a Lead plan covers: the starting assignment first, then every later phase with an assigned specialist. */
function leadCoverage(business: NonNullable<Blueprint["business"]>, workflow: BusinessWorkflow, assignments: { id: string; roleKey: string; botId: string }[],
  start: { assignmentId: string; actionId: string }) {
  const coverage = [{ phaseKey: workflow.startPhase, assignmentId: start.assignmentId, actionKey: start.actionId }];
  for (const phase of workflow.phases) {
    const phaseAction = phase.terminal || phase.id === workflow.startPhase ? undefined : business.actions.find(item => item.id === phase.action);
    const role = business.roles.find(item => item.id === phaseAction?.role);
    const assigned = phaseAction && role ? assignments.find(item => item.roleKey === role.id && item.botId === role.agentId) : undefined;
    if (phaseAction && assigned) coverage.push({ phaseKey: phase.id, assignmentId: assigned.id, actionKey: phaseAction.id });
  }
  return coverage;
}

/** Validate a proposal against live checked state and publish it, tying the request to the revision. */
async function publishValidatedStrategy(tx: ProductQuery, input: { projectId: string; workItemId: string; requesterId: string; business: NonNullable<Blueprint["business"]>;
  workflow: BusinessWorkflow; runId: string; successorOfRunId?: string; planDigest: string; proposal: ReturnType<typeof normalizeProposal>;
  lead: LeadAuthorship; requestId?: string }) {
  const stagingTargetId = configuredStagingTarget();
  const facts = await readStrategyFacts(tx, { projectId: input.projectId, workItemId: input.workItemId, requesterId: input.requesterId, business: input.business,
    ...(stagingTargetId ? { stagingTargetId } : {}) });
  const evaluation = { business: input.business, workflow: input.workflow, runId: input.runId, facts, route: input.proposal.route, verification: input.proposal.verification };
  const { entries, problems } = evaluateStrategy(evaluation);
  // Only a route the available workers can execute is published; otherwise the Lead names the blockers with route none.
  if (input.proposal.route !== "none") assertViable(evaluation, problems);
  const published = await publishStrategyRevision(tx, { projectId: input.projectId, workItemId: input.workItemId, runId: input.runId,
    ...(input.successorOfRunId ? { successorOfRunId: input.successorOfRunId } : {}), planDigest: input.planDigest, origin: "lead",
    expectedRevision: input.proposal.baseRevision, route: input.proposal.route, rationale: input.proposal.rationale, blockers: input.proposal.blockers,
    verification: input.proposal.verification, entries, checked: checkedSnapshot(input.business, input.workflow, facts),
    lead: { assignmentId: input.lead.assignmentId, botId: input.lead.botId, runId: input.lead.runId } });
  if (input.requestId) await linkStrategyRequest(tx, input.projectId, input.workItemId, published.revision, input.requestId);
  return published;
}

/** Save the selected plan without dispatching until the workflow engine is available. */
export async function saveWorkflowSelection(module: ProductModule, actor: ProductActor, projectId: string, input: {
  channelId: string; request: string; interpretation: Parameters<typeof selectWorkflow>[2]; lead: LeadAuthorship;
  /** Resolved from the active server-owned Team Lead turn, never a model argument. */
  thread?: { threadId: string; rootMessageId: string };
  /** Set when the Team Lead requests work for a monitored change instead of a person's message. */
  change?: { id: string };
  /** The Lead's strategy for this work item: route, rationale, blockers and verification. Validated against checked state. */
  strategy?: unknown;
}, idempotencyKey: string, schema: unknown, authorizeBinding?: (transaction: ProductQuery) => Promise<void>) {
  if (!input || typeof input.channelId !== "string" || !input.channelId || input.channelId.length > 200 || input.channelId.includes('\0') || typeof input.request !== "string" || !input.request.trim() || input.request.length > 20000 || input.request.includes('\0')
    || !input.interpretation || typeof input.interpretation !== "object" || Array.isArray(input.interpretation)) {
    throw new ProductError(422, "invalid_request", "A conversation and request are required.");
  }
  // Work needs a signed Team Lead request; a plan without one could never be dispatched.
  const lead = input.lead;
  if (!lead || typeof lead !== "object" || Array.isArray(lead) || [lead.assignmentId, lead.botId, lead.runId].some(value => typeof value !== "string" || !value || value.length > 200) ||
      (lead.messageId !== undefined && (typeof lead.messageId !== "string" || !lead.messageId || lead.messageId.length > 200 || lead.messageId.includes('\0'))) ||
      (lead.reason !== undefined && (typeof lead.reason !== "string" || !lead.reason.trim() || lead.reason.length > 2000 || lead.reason.includes('\0')))) {
    throw new ProductError(422, "lead_request_required", "A Team Lead request is required to prepare work.");
  }
  const change = input.change;
  if (change !== undefined && (!change || typeof change !== "object" || typeof change.id !== "string" || !/^[a-f0-9]{64}$/.test(change.id))) {
    throw new ProductError(422, "invalid_request", "A monitored change must be identified by its receipt.");
  }
  return module.store.mutate<Record<string, JsonValue>>(actor, projectId, "work", idempotencyKey, input as unknown as JsonValue, async (transaction, project): Promise<Record<string, JsonValue>> => {
    requireOperational(project);
    const [channel] = await transaction.unsafe<{ id: string }>(`
      select c.native_channel_id as id from bp_conversations c
      join channel_memberships m on m.channel_id=c.native_channel_id and m.user_id=$3
      join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
      where c.project_id=$1 and c.native_channel_id=$2 for share of c, m, ch
    `, [projectId, input.channelId, actor.id]);
    if (!channel) throw new ProductError(404, "conversation_not_found", "Conversation not found.");
    if (input.thread) {
      if (!authorizeBinding) throw new ProductError(403, "thread_turn_required", "A verified Team Lead turn is required.");
      await authorizeBinding(transaction);
      const [root] = await transaction.unsafe(`select id from bp_team_lead_threads
        where project_id=$1 and channel_id=$2 and id=$3 and root_message_id=$4 for update`,
      [projectId, input.channelId, input.thread.threadId, input.thread.rootMessageId]);
      if (!root) throw new ProductError(404, "thread_not_found", "Team Lead thread not found.");
      const [existing] = await transaction.unsafe<{ workItemId: string }>(`select work_item_id as "workItemId"
        from bp_team_lead_thread_work where project_id=$1 and thread_id=$2`, [projectId, input.thread.threadId]);
      if (existing) return { status: "existing-work", itemId: existing.workItemId, message: "This thread already has a work item." };
    }
    const definition = await module.definitionFor(project);
    const selection = selectWorkflow(definition, schema, input.interpretation);
    if (selection.status === "needs-input") return { status: "needs-input", question: selection.question };
    const initial = selection.workflow.phases.find(phase => phase.id === selection.workflow.startPhase);
    const action = definition.business?.actions.find(item => item.id === initial?.action);
    if (!action) throw new ProductError(422, "workflow_start_unavailable", "The workflow does not start with an assigned action.");
    const [assignment] = await transaction.unsafe<{ id: string }>(
      'select id from bp_assignments where project_id=$1 and role_key=$2 and native_bot_id=$3 for share',
      [projectId, action.role, definition.business?.roles.find(role => role.id === action.role)?.agentId],
    );
    if (!assignment) throw new ProductError(409, "assignment_unavailable", "The specialist for the first phase is not assigned.");
    const itemId = randomUUID(), runId = randomUUID(), occurrenceId = randomUUID();
    const plan = { workflow: selection.workflow, guidance: selection.guidance,
      ...(input.thread && definition.business?.reviewStages?.length ? { reviewed: true as const } : {}),
      ...(selection.temporary ? { rationale: selection.rationale } : {}) };
    await transaction.unsafe('insert into bp_work_items(project_id,id,native_channel_id,requested_by,request) values($1,$2,$3,$4,$5)',
      [projectId, itemId, channel.id, actor.id, input.request.trim()]);
    if (input.thread) {
      await transaction.unsafe('insert into bp_team_lead_thread_work(project_id,thread_id,work_item_id) values($1,$2,$3)',
        [projectId, input.thread.threadId, itemId]);
    }
    await transaction.unsafe(`insert into bp_workflow_runs(project_id,id,work_item_id,blueprint_key,blueprint_version,workflow_key,plan_digest,plan,current_phase,state)
      values($1,$2,$3,$4,$5,$6,$7,$8::text::jsonb,$9,'Pending')`,
      [projectId, runId, itemId, project.blueprintKey, project.blueprintVersion, selection.temporary ? null : selection.workflow.id,
        contentDigest(plan as unknown as JsonValue), JSON.stringify(plan), selection.workflow.startPhase]);
    const operationKey = `${runId}:1`;
    await transaction.unsafe(`insert into bp_phase_occurrences(project_id,run_id,id,phase_key,occurrence,action_key,assignment_id,operation_key)
      values($1,$2,$3,$4,1,$5,$6,$7)`, [projectId, runId, occurrenceId, selection.workflow.startPhase, action.id, assignment.id, operationKey]);
    await transaction.unsafe("insert into bp_action_attempts(project_id,run_id,occurrence_id,attempt,state) values($1,$2,$3,1,'Pending')", [projectId, runId, occurrenceId]);
    await transaction.unsafe("insert into bp_dispatch_intents(project_id,run_id,occurrence_id,attempt,operation_key,state) values($1,$2,$3,1,$4,'Pending')", [projectId, runId, occurrenceId, operationKey]);
    // Record the request and its visible notice with the plan. Dispatch stays held until the notice is durable.
    const business = definition.business!;
    const assignments = await transaction.unsafe<{ id: string; roleKey: string; botId: string }>(
      'select id,role_key as "roleKey",native_bot_id as "botId" from bp_assignments where project_id=$1 for share', [projectId]);
    const coverage = leadCoverage(business, selection.workflow, assignments, { assignmentId: assignment.id, actionId: action.id });
    const request = await recordLeadRequest(transaction, { projectId, workItemId: itemId, runId, planDigest: contentDigest(plan as unknown as JsonValue),
      lead: { assignmentId: lead.assignmentId, botId: lead.botId, runId: lead.runId },
      trigger: change ? { kind: "accepted-change", ref: change.id } : { kind: "user-request", ref: lead.messageId ?? `work-item:${itemId}` },
      requestedBy: actor.id, outcome: input.request.trim().slice(0, 1000),
      reason: lead.reason?.trim() ?? (selection.temporary ? selection.rationale : `Selected the ${selection.workflow.id} workflow for this request.`), coverage });
    // The change must still be this Lead's to decide and still match current authority, or the plan rolls back.
    if (change) await acceptChange(transaction, { projectId, changeId: change.id, actorId: actor.id, lead: { assignmentId: lead.assignmentId, botId: lead.botId }, requestId: request.id });
    // A supplied strategy is validated against current readiness, grants, artifacts and decisions, then published as revision 1.
    if (input.strategy !== undefined) {
      const proposal = normalizeProposal(input.strategy);
      if (proposal.baseRevision !== 0) throw new ProductError(422, "invalid_strategy", "The first strategy of a work item builds on revision 0.");
      await publishValidatedStrategy(transaction, { projectId, workItemId: itemId, requesterId: actor.id, business, workflow: selection.workflow, runId,
        planDigest: contentDigest(plan as unknown as JsonValue), proposal, lead, requestId: request.id });
    }
    const notice = await publishLeadNotice(transaction, projectId, request.id);
    return { status: "saved" as const, itemId, runId, temporary: selection.temporary, requestId: request.id, notice: notice === "published" ? "visible" as const : "pending" as const };
  }, async (transaction, locked) => {
    // Replayed mutations are reads of a previous result, so nested access and
    // readiness must still be current before the stored response is returned.
    if (authorizeBinding) await authorizeBinding(transaction);
    const [channel] = await transaction.unsafe<{ id: string }>(`
      select c.native_channel_id as id from bp_conversations c
      join channel_memberships m on m.channel_id=c.native_channel_id and m.user_id=$3
      join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
      where c.project_id=$1 and c.native_channel_id=$2 for share of c, m, ch
    `, [projectId, input.channelId, actor.id]);
    if (!channel) throw new ProductError(404, "conversation_not_found", "Conversation not found.");
    const definition = await module.definitionFor(locked);
    if (definition.business) await requireReadyReports(transaction, projectId, definition.business.roles);
  });
}

/**
 * Publish a revised strategy on the same work item. A revision moves only from the revision the Lead read.
 * Remaining work either follows the pinned plan under the new revision, which holds or releases phases in place,
 * or, when the plan itself must change, moves to a linked successor run that cannot repeat an unreconciled effect.
 */
export async function reviseWorkStrategy(module: ProductModule, actor: ProductActor, projectId: string, input: {
  workItemId: string; strategy: unknown; lead: LeadAuthorship;
  /** A changed plan for the remaining work. The earlier run and its evidence are kept. */
  successor?: { interpretation: Parameters<typeof selectWorkflow>[2] };
}, idempotencyKey: string, schema: unknown, authorizeBinding?: (transaction: ProductQuery) => Promise<void>) {
  const lead = input?.lead;
  if (!input || typeof input !== "object" || typeof input.workItemId !== "string" || !input.workItemId || input.workItemId.length > 200 || input.workItemId.includes('\0') ||
      !lead || typeof lead !== "object" || [lead.assignmentId, lead.botId, lead.runId].some(value => typeof value !== "string" || !value || value.length > 200) ||
      (input.successor !== undefined && (!input.successor || typeof input.successor !== "object" || !input.successor.interpretation || typeof input.successor.interpretation !== "object"))) {
    throw new ProductError(422, "invalid_strategy", "A work item, a signed Team Lead turn and a strategy are required.");
  }
  const proposal = normalizeProposal(input.strategy);
  return module.store.mutate<Record<string, JsonValue>>(actor, projectId, "work", idempotencyKey, input as unknown as JsonValue, async (transaction, project): Promise<Record<string, JsonValue>> => {
    requireOperational(project);
    // Only the project's signed Team Lead, acting for the work item's owner, may revise its strategy.
    await requireSignedLead(transaction, { projectId, workItemId: input.workItemId, requestedBy: actor.id, lead: { assignmentId: lead.assignmentId, botId: lead.botId } });
    const definition = await module.definitionFor(project);
    const business = definition.business;
    if (!business) throw new ProductError(409, "blueprint_unavailable", "This blueprint does not define business workflows.");
    // The run that currently governs the work: the strategy's run, or the newest run when none exists yet.
    const head = await readCurrentStrategy(transaction, projectId, input.workItemId);
    const [current] = await transaction.unsafe<{ id: string; state: string; plan: { workflow: BusinessWorkflow; reviewed?: true }; planDigest: string }>(`select r.id,r.state,r.plan,r.plan_digest as "planDigest"
      from bp_workflow_runs r where r.project_id=$1 and r.work_item_id=$2 and ($3::text is null or r.id=$3)
      order by r.created_at desc,r.id desc limit 1 for share`, [projectId, input.workItemId, head?.runId ?? null]);
    if (!current || !["Pending", "Running", "Blocked"].includes(current.state)) throw new ProductError(409, "strategy_unavailable", "This work item has no active run to revise.");
    if (!head && proposal.baseRevision !== 0) throw new ProductError(422, "invalid_strategy", "This work item has no strategy yet; build on revision 0.");
    const principal = { assignmentId: lead.assignmentId, botId: lead.botId, runId: lead.runId };
    if (!input.successor) {
      if (contentDigest(current.plan as unknown as JsonValue) !== current.planDigest) throw new ProductError(409, "workflow_plan_invalid", "The pinned workflow plan could not be verified.");
      const published = await publishValidatedStrategy(transaction, { projectId, workItemId: input.workItemId, requesterId: actor.id, business, workflow: current.plan.workflow,
        runId: current.id, planDigest: current.planDigest, proposal, lead: { ...principal } });
      return { status: "revised", workItemId: input.workItemId, runId: current.id, revision: published.revision, notice: published.notice === "published" ? "visible" : "pending" };
    }
    // A changed plan: validate it like any selection and keep the earlier run and its evidence untouched.
    const selection = selectWorkflow(definition, schema, input.successor.interpretation);
    if (selection.status !== "selected") throw new ProductError(422, "invalid_workflow_interpretation", "A successor needs a workflow selection.");
    const start = selection.workflow.phases.find(phase => phase.id === selection.workflow.startPhase);
    const action = business.actions.find(item => item.id === start?.action);
    const role = business.roles.find(item => item.id === action?.role);
    if (!action || !role) throw new ProductError(422, "workflow_start_unavailable", "The workflow does not start with an assigned action.");
    const planned = selection.workflow.phases.filter(phase => !phase.terminal).map(phase => phase.action as string);
    // Effects that began and were never confirmed are reconciled first; a successor never repeats them.
    await requireNoUnreconciledEffects(transaction, projectId, current.id, planned);
    const assignments = await transaction.unsafe<{ id: string; roleKey: string; botId: string }>('select id,role_key as "roleKey",native_bot_id as "botId" from bp_assignments where project_id=$1 for share', [projectId]);
    const assignment = assignments.find(item => item.roleKey === role.id && item.botId === role.agentId);
    if (!assignment) throw new ProductError(409, "assignment_unavailable", "The specialist for the first phase is not assigned.");
    const [item] = await transaction.unsafe<{ request: string }>("select request from bp_work_items where project_id=$1 and id=$2 for share", [projectId, input.workItemId]);
    // The first remaining phase starts from the earlier run's authorized outputs.
    const inputs = await resolveWorkflowInputs(transaction, projectId, current.id, actor.id, business, role.id, action);
    const plan = { workflow: selection.workflow, guidance: selection.guidance,
      ...(current.plan.reviewed ? { reviewed: true as const } : {}),
      ...(selection.temporary ? { rationale: selection.rationale } : {}) };
    const planDigest = contentDigest(plan as unknown as JsonValue);
    const runId = randomUUID(), occurrenceId = randomUUID(), operationKey = `${runId}:1`;
    await transaction.unsafe(`insert into bp_workflow_runs(project_id,id,work_item_id,blueprint_key,blueprint_version,workflow_key,plan_digest,plan,current_phase,state)
      values($1,$2,$3,$4,$5,$6,$7,$8::text::jsonb,$9,'Pending')`, [projectId, runId, input.workItemId, project.blueprintKey, project.blueprintVersion,
      selection.temporary ? null : selection.workflow.id, planDigest, JSON.stringify(plan), selection.workflow.startPhase]);
    await transaction.unsafe(`insert into bp_phase_occurrences(project_id,run_id,id,phase_key,occurrence,action_key,assignment_id,operation_key)
      values($1,$2,$3,$4,1,$5,$6,$7)`, [projectId, runId, occurrenceId, selection.workflow.startPhase, action.id, assignment.id, operationKey]);
    await transaction.unsafe("insert into bp_action_attempts(project_id,run_id,occurrence_id,attempt,state,input_revisions) values($1,$2,$3,1,'Pending',$4::text::jsonb)",
      [projectId, runId, occurrenceId, JSON.stringify(inputs)]);
    await transaction.unsafe("insert into bp_dispatch_intents(project_id,run_id,occurrence_id,attempt,operation_key,state) values($1,$2,$3,1,$4,'Pending')", [projectId, runId, occurrenceId, operationKey]);
    const request = await recordLeadRequest(transaction, { projectId, workItemId: input.workItemId, runId, planDigest, lead: principal,
      trigger: { kind: "user-request", ref: `strategy:${input.workItemId}:${proposal.baseRevision + 1}` }, requestedBy: actor.id,
      outcome: item.request.trim().slice(0, 1000), reason: lead.reason?.trim() ?? proposal.rationale,
      coverage: leadCoverage(business, selection.workflow, assignments, { assignmentId: assignment.id, actionId: action.id }) });
    const published = await publishValidatedStrategy(transaction, { projectId, workItemId: input.workItemId, requesterId: actor.id, business, workflow: selection.workflow,
      runId, successorOfRunId: current.id, planDigest, proposal, lead: { ...principal }, requestId: request.id });
    const notice = await publishLeadNotice(transaction, projectId, request.id);
    return { status: "revised", workItemId: input.workItemId, runId, successorOf: current.id, revision: published.revision, requestId: request.id,
      notice: notice === "published" && published.notice === "published" ? "visible" : "pending" };
  }, async transaction => {
    // Replayed revisions are reads of a previous result, so the Lead binding and the channel must still be current.
    if (authorizeBinding) await authorizeBinding(transaction);
  });
}
