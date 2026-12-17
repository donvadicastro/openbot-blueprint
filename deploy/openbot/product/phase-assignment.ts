import { ProductError, type ProductQuery } from './access.js';
import { requireStageAdvanced } from './stage-gate.js';
import { requirePatternDecisions } from './pattern-decisions.js';
import type { Blueprint, BusinessWorkflow, ReviewStage } from './contract/types.js';

type AssignmentBinding = {
  lead: string;
  owner: string;
  expectedRole: string;
  phase: string;
  stage: Pick<ReviewStage, 'id' | 'unlocks' | 'nextOwnerRole'>;
};

export function assignmentDirection(binding: AssignmentBinding, sender: string, recipients: string[], record: Record<string, unknown>) {
  if ((sender !== binding.lead && sender !== binding.owner) || binding.stage.id !== record.stage
      || binding.phase !== record.phase || !binding.stage.unlocks.includes(binding.phase)) return 'refused';
  if (!binding.stage.nextOwnerRole && sender !== binding.lead || typeof record.work !== 'string' || !record.work.trim()) return 'redirect';
  return recipients.length === 1 && recipients[0] === binding.expectedRole && record.role === binding.expectedRole
    ? 'assign' : 'refused';
}

type Thread = { projectId: string; threadId: string };
type PhaseAssignment = {
  runId: string;
  phase: string;
  assigningRole: string;
  responsibleRole: string;
  occurrence: number;
  review: Awaited<ReturnType<typeof requireStageAdvanced>>;
  previousOwner: string;
};

export async function preparePhaseAssignment(tx: ProductQuery, thread: Thread, sender: string, recipients: string[], record: Record<string, unknown>): Promise<PhaseAssignment> {
  const [run] = await tx.unsafe<{ id: string; plan: { workflow: BusinessWorkflow }; definition: Blueprint; currentPhase: string; occurrence: number }>(`
    select r.id,r.plan,b.definition,r.current_phase as "currentPhase",
      (select max(o.occurrence) from bp_phase_occurrences o where (o.project_id,o.run_id)=(r.project_id,r.id)) as occurrence
    from bp_team_lead_thread_work link
    join bp_workflow_runs r on (r.project_id,r.work_item_id)=(link.project_id,link.work_item_id)
    join bp_projects p on p.id=link.project_id
    join bp_blueprint_versions b on (b.blueprint_key,b.version)=(p.blueprint_key,p.blueprint_version)
    where (link.project_id,link.thread_id)=($1,$2) and r.state in ('Pending','Running')
    order by r.created_at desc,r.id desc limit 1`, [thread.projectId, thread.threadId]);
  const business = run?.definition.business;
  const workflow = run?.plan.workflow;
  const stage = business?.reviewStages?.find(item => item.id === record.stage);
  const phase = workflow?.phases.find(item => item.id === record.phase && !item.terminal);
  const expectedRole = business?.actions.find(action => action.id === phase?.action)?.role;
  const source = workflow?.phases.find(item => item.id === stage?.sourcePhase);
  const owner = business?.actions.find(action => action.id === source?.action)?.role;
  const discovery = stage?.id === 'brief' && (phase?.id === workflow?.startPhase || phase?.id === source?.id)
    && !business?.actions.find(action => action.id === phase?.action)?.approvalRequired;
  if (run && business && stage && phase && expectedRole && discovery && run.currentPhase === phase.id) {
    if (sender !== business.teamLeadRole || recipients.length !== 1 || recipients[0] !== expectedRole || record.role !== expectedRole
        || typeof record.work !== 'string' || !record.work.trim()) {
      throw new ProductError(422, 'assignment_refused', 'TEAM_LEAD assigns discovery to its single responsible role.');
    }
    return { runId: run.id, phase: phase.id, occurrence: run.occurrence, assigningRole: sender,
      responsibleRole: expectedRole, previousOwner: sender,
      review: { stage: stage.id, round: 1, artifactId: null, artifactRevisionId: null, caseIds: [], mean: 0 } };
  }
  if (!run || !business || !stage || !phase || !expectedRole || !owner || run.currentPhase !== phase.id) {
    throw new ProductError(409, 'assignment_unavailable', 'That phase is not awaiting a thread assignment.');
  }
  const direction = assignmentDirection({ lead: business.teamLeadRole, owner, expectedRole, phase: phase.id, stage }, sender, recipients, record);
  if (direction !== 'assign') throw new ProductError(422, 'assignment_refused', direction === 'redirect'
    ? 'Ask TEAM_LEAD to clarify the next role or work.' : 'Assign the next phase to its single responsible role.');

  const review = await requireStageAdvanced(tx, thread, stage.id);
  if (stage.id === 'design') await requirePatternDecisions(tx, thread, review.round);
  const [outcome] = await tx.unsafe<{ entryId: string }>(`
    select source_entry_id as "entryId" from bp_stage_outcomes
    where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and action='acknowledge'
    order by created_at desc,source_entry_id desc limit 1 for share`,
  [thread.projectId, thread.threadId, review.stage, review.round]);
  if (!outcome || record.acknowledgmentEntryId !== outcome.entryId) {
    throw new ProductError(409, 'assignment_stale', 'Reference the current acknowledgment before assigning the next phase.');
  }
  return { runId: run.id, phase: phase.id, occurrence: run.occurrence, assigningRole: sender, responsibleRole: expectedRole,
    previousOwner: owner, review };
}

export async function readPhaseAssignment(tx: ProductQuery, thread: Thread, assignment: PhaseAssignment) {
  const [existing] = await tx.unsafe<{ entryId: string }>(`
    select source_entry_id as "entryId" from bp_phase_assignments
    where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and phase=$5 and run_id=$6 and occurrence=$7`,
  [thread.projectId, thread.threadId, assignment.review.stage, assignment.review.round, assignment.phase, assignment.runId, assignment.occurrence]);
  return existing;
}

export async function recordPhaseAssignment(tx: ProductQuery, thread: Thread, assignment: PhaseAssignment, entryId: string) {
  await tx.unsafe(`
    insert into bp_stage_rounds(project_id,thread_id,stage,round,source_entry_id)
    values ($1,$2,$3,$4,$5) on conflict (project_id,thread_id,stage,round) do nothing`,
  [thread.projectId, thread.threadId, assignment.review.stage, assignment.review.round, entryId]);
  await tx.unsafe(`
    insert into bp_phase_assignments(project_id,thread_id,assignment_key,stage,round,assigning_role,responsible_role,run_id,
      phase,artifact_id,artifact_revision_id,case_ids,source_entry_id,occurrence)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::text::jsonb,$3,$13)`,
  [thread.projectId, thread.threadId, entryId, assignment.review.stage, assignment.review.round, assignment.assigningRole,
    assignment.responsibleRole, assignment.runId, assignment.phase, assignment.review.artifactId,
    assignment.review.artifactRevisionId, JSON.stringify(assignment.review.caseIds), assignment.occurrence]);
  await tx.unsafe(`
    insert into bp_phase_assignment_dispatch(project_id,thread_id,assignment_key)
    values ($1,$2,$3)`, [thread.projectId, thread.threadId, entryId]);
}

type ReviewedOccurrence = {
  projectId: string; runId: string; phase: string; occurrence: number; assignmentKey?: string;
};

export async function requirePhaseDelivery(tx: ProductQuery, request: ReviewedOccurrence, assignmentId: string, business: NonNullable<Blueprint['business']>) {
  const [assignment] = await tx.unsafe<{
    deliveryId: string; entryId: string; threadId: string; key: string; stage: string; round: number;
    revisionId: string | null; caseIds: string[]; acknowledgmentEntryId: string | null; work: string; state: string; claimId: string | null;
  }>(`
    select d.id as "deliveryId",d.entry_id as "entryId",a.thread_id as "threadId",a.assignment_key as key,
      a.stage,a.round,a.artifact_revision_id as "revisionId",a.case_ids as "caseIds",
      work.item->'payload'->>'acknowledgmentEntryId' as "acknowledgmentEntryId",work.item->'payload'->>'work' as work,
      d.state,d.claim_id as "claimId"
    from bp_phase_assignments a
    join bp_stage_rounds r on (r.project_id,r.thread_id,r.stage,r.round)=(a.project_id,a.thread_id,a.stage,a.round) and r.closed_at is null
    join bp_thread_deliveries d on (d.project_id,d.thread_id,d.entry_id)=(a.project_id,a.thread_id,a.source_entry_id)
    join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
    cross join lateral jsonb_array_elements(e.records) as work(item)
    where a.project_id=$1 and a.run_id=$2 and a.phase=$3 and a.occurrence=$4 and d.recipient_assignment_id=$5
      and ($6::text is null or a.assignment_key=$6) and work.item->>'type'='phase-assignment'
      and (d.state='Pending' or (d.state='Running' and d.lease_until>now()))
      and not exists (select 1 from bp_thread_withdrawals w where (w.project_id,w.thread_id)=(a.project_id,a.thread_id))
    order by a.created_at desc limit 1 for share of a,r,d`,
  [request.projectId, request.runId, request.phase, request.occurrence, assignmentId, request.assignmentKey ?? null]);
  if (!assignment) {
    // Without an assignment, an unmet stage is the refusal that matters, so it is named before the missing assignment
    const [link] = await tx.unsafe<{ threadId: string }>(`select t.thread_id as "threadId" from bp_workflow_runs r
      join bp_team_lead_thread_work t on (t.project_id,t.work_item_id)=(r.project_id,r.work_item_id) where r.project_id=$1 and r.id=$2`, [request.projectId, request.runId]);
    if (link) for (const stage of business.reviewStages?.filter(stage => stage.unlocks.includes(request.phase)) ?? []) {
      await requireStageAdvanced(tx, { projectId: request.projectId, threadId: link.threadId }, stage.id);
    }
    throw new ProductError(409, 'assignment_required', 'This phase is waiting for a current thread assignment.');
  }
  const thread = { projectId: request.projectId, threadId: assignment.threadId };
  for (const stage of business.reviewStages?.filter(stage => stage.unlocks.includes(request.phase)) ?? []) {
    const review = await requireStageAdvanced(tx, thread, stage.id);
    if (stage.id === 'design') await requirePatternDecisions(tx, thread, review.round);
    if (stage.id !== assignment.stage || review.round !== assignment.round || review.artifactRevisionId !== assignment.revisionId) {
      throw new ProductError(409, 'assignment_stale', 'The phase needs a new assignment for the current reviewed work.');
    }
  }
  const brief = assignment.acknowledgmentEntryId && business.reviewStages?.some(stage => stage.id === 'brief')
    ? await requireStageAdvanced(tx, thread, 'brief') : undefined;
  return { ...assignment, brief };
}
