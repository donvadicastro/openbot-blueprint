import { randomUUID } from 'node:crypto';
import { ProductError, type ProductQuery } from './access.js';
import { resolvePhaseActivity, type PhaseRequest } from './phase-activity.js';
import { requireLeadAdmission } from './lead-requests.js';
import { requireStrategyAdmission } from './work-strategy.js';
import { contentDigest, type JsonValue } from './store.js';
import type { ProductModule } from './module.js';

export type SharedResource = { kind: 'git' | 'deployment'; authorityIdentity: string; destinationIdentity: string };
type RecordValue = Record<string, JsonValue>;
type OperationState = 'Reserved' | 'Applying' | 'Uncertain' | 'Confirmed' | 'Verified' | 'Absent';
type Operation = { id: string; resourceId: string; state: OperationState; bindingDigest: string;
  receipt: RecordValue | null; verification: RecordValue | null };
type Attempt = { projectId: string; runId: string; occurrenceId: string; attempt: number; coordinatorId: string };
type Hold = { id: string; reason: string };
type HoldInput = { kind: 'resource' | 'dependency' | 'decision' | 'verification' | 'capability';
  reason: string; nextAction: string; resourceId?: string; decisionId?: string };

const operationColumns = 'id,resource_id as "resourceId",state,binding_digest as "bindingDigest",receipt,verification';
const conflict = () => new ProductError(409, 'coordination_conflict', 'The shared operation binding or state has changed.');

async function authorizedAttempt(tx: ProductQuery, request: PhaseRequest): Promise<Attempt> {
  await tx.unsafe('select id from bp_workflow_runs where project_id=$1 and id=$2 for update', [request.projectId, request.runId]);
  const phase = await resolvePhaseActivity(tx, request);
  await requireLeadAdmission(tx, { projectId: request.projectId, runId: request.runId, phaseKey: request.phase,
    assignmentId: phase.assignmentId, actionKey: phase.actionId });
  await requireStrategyAdmission(tx, { projectId: request.projectId, runId: request.runId, phaseKey: request.phase,
    assignmentId: phase.assignmentId, actionKey: phase.actionId });
  const [lead] = await tx.unsafe<{ id: string }>(`
    select id from bp_assignments where project_id=$1 and role_key=$2 for share`,
  [request.projectId, phase.definition.business?.teamLeadRole ?? '']);
  if (!lead) throw conflict();
  return { projectId: request.projectId, runId: request.runId, occurrenceId: phase.occurrenceId,
    attempt: phase.attempt, coordinatorId: lead.id };
}

async function lockResource(tx: ProductQuery, resource: SharedResource) {
  const id = contentDigest([resource.kind, resource.authorityIdentity, resource.destinationIdentity]);
  await tx.unsafe(`insert into bp_shared_resources(id,kind,authority_identity,destination_identity)
    values($1,$2,$3,$4) on conflict do nothing`, [id, resource.kind, resource.authorityIdentity, resource.destinationIdentity]);
  const [row] = await tx.unsafe(`select id from bp_shared_resources where id=$1 and kind=$2
    and authority_identity=$3 and destination_identity=$4 for update`,
  [id, resource.kind, resource.authorityIdentity, resource.destinationIdentity]);
  if (!row) throw conflict();
  return id;
}

async function recordHold(tx: ProductQuery, attempt: Attempt, input: HoldInput): Promise<Hold> {
  const [previous] = await tx.unsafe<Hold & { resourceId: string | null; kind: string; decisionId: string | null }>(`
    select id,reason,kind,resource_id as "resourceId",decision_id as "decisionId" from bp_coordination_holds
    where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=$4 and resolved_at is null`,
  [attempt.projectId, attempt.runId, attempt.occurrenceId, attempt.attempt]);
  if (previous) {
    if (previous.kind !== input.kind || previous.resourceId !== (input.resourceId ?? null) ||
        previous.decisionId !== (input.decisionId ?? null)) throw conflict();
    return { id: previous.id, reason: previous.reason };
  }
  const id = randomUUID();
  await tx.unsafe(`insert into bp_coordination_holds(project_id,run_id,occurrence_id,attempt,id,
    coordinator_assignment_id,resource_id,kind,reason,next_action,decision_id)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [attempt.projectId, attempt.runId, attempt.occurrenceId,
    attempt.attempt, id, attempt.coordinatorId, input.resourceId ?? null, input.kind, input.reason, input.nextAction,
    input.decisionId ?? null]);
  return { id, reason: input.reason };
}

export async function holdCoordinatedStep(tx: ProductQuery, request: PhaseRequest, input: Omit<HoldInput, 'resourceId'>) {
  if (input.kind === 'resource') throw conflict();
  const hold = await recordHold(tx, await authorizedAttempt(tx, request), input);
  return { kind: 'coordination-wait' as const, holdId: hold.id, reason: hold.reason };
}

export async function readCoordinationWait(tx: ProductQuery, request: PhaseRequest) {
  const [hold] = await tx.unsafe<Hold>(`
    select h.id,h.reason from bp_coordination_holds h
    join bp_phase_occurrences o on (o.project_id,o.run_id,o.id)=(h.project_id,h.run_id,h.occurrence_id)
    where h.project_id=$1 and h.run_id=$2 and o.phase_key=$3 and o.occurrence=$4 and o.operation_key=$5
      and h.resolved_at is null
      and h.attempt=(select max(a.attempt) from bp_action_attempts a
        where (a.project_id,a.run_id,a.occurrence_id)=(h.project_id,h.run_id,h.occurrence_id))`,
  [request.projectId, request.runId, request.phase, request.occurrence, request.operationKey]);
  if (!hold) return;
  await authorizedAttempt(tx, request);
  return { kind: 'coordination-wait' as const, holdId: hold.id, reason: hold.reason };
}

/** The condition-specific caller proves the prerequisite or capability in this transaction. */
export async function resolveCoordinationHold(tx: ProductQuery, request: PhaseRequest, holdId: string, resolution: string) {
  const attempt = await authorizedAttempt(tx, request);
  const [closed] = await tx.unsafe(`with resolved as (
    update bp_coordination_holds h set resolved_at=now(),resolution=$6
    where (h.project_id,h.run_id,h.occurrence_id,h.attempt,h.id)=($1,$2,$3,$4,$5) and h.resolved_at is null
      and h.kind<>'resource'
      and (h.decision_id is null or exists (select 1 from bp_workflow_decisions d
        where (d.project_id,d.run_id,d.id)=(h.project_id,h.run_id,h.decision_id) and d.state='Answered'))
    returning project_id,run_id,id
  ) insert into bp_coordination_resume_intents(project_id,run_id,hold_id)
    select project_id,run_id,id from resolved on conflict do nothing returning hold_id`,
  [attempt.projectId, attempt.runId, attempt.occurrenceId, attempt.attempt, holdId, resolution]);
  return Boolean(closed);
}

/** Commit the reservation before calling a destination. Resource IDs come from trusted adapter bindings. */
export async function reserveSharedOperation(tx: ProductQuery, request: PhaseRequest, input: {
  resource: SharedResource; expectedState: string; candidateDigest: string; evidence: RecordValue;
}) {
  const attempt = await authorizedAttempt(tx, request);
  const resourceId = await lockResource(tx, input.resource);
  const binding = { expectedState: input.expectedState, candidateDigest: input.candidateDigest, evidence: input.evidence };
  const bindingDigest = contentDigest(binding);
  const id = contentDigest([attempt.projectId, attempt.runId, attempt.occurrenceId, attempt.attempt, resourceId, bindingDigest]);
  const [previous] = await tx.unsafe<Operation>(`select ${operationColumns} from bp_shared_operation_intents where id=$1`, [id]);
  if (previous && previous.state !== 'Absent') return { kind: 'existing' as const, operation: previous };
  const [active] = await tx.unsafe<{ owned: boolean }>(`select
    (project_id=$2 and run_id=$3 and occurrence_id=$4 and attempt=$5) as owned
    from bp_shared_operation_intents where state in ('Reserved','Applying','Uncertain','Confirmed')
      and (resource_id=$1 or (project_id,run_id,occurrence_id,attempt)=($2,$3,$4,$5)) order by owned desc`,
  [resourceId, attempt.projectId, attempt.runId, attempt.occurrenceId, attempt.attempt]);
  if (active?.owned) throw conflict();
  if (active) {
    const hold = await recordHold(tx, attempt, { kind: 'resource', resourceId,
      reason: 'Another operation on this resource is still being verified.',
      nextAction: 'Work will recheck the resource when the current operation is resolved.' });
    return { kind: 'coordination-wait' as const, holdId: hold.id, reason: hold.reason };
  }
  const [operation] = previous
    ? await tx.unsafe<Operation>(`update bp_shared_operation_intents set state='Reserved',updated_at=now()
      where id=$1 and state='Absent' returning ${operationColumns}`, [id])
    : await tx.unsafe<Operation>(`insert into bp_shared_operation_intents
    (id,resource_id,project_id,run_id,occurrence_id,attempt,coordinator_assignment_id,expected_state,
     candidate_digest,binding_digest,binding,state)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text::jsonb,'Reserved') returning ${operationColumns}`,
  [id, resourceId, attempt.projectId, attempt.runId, attempt.occurrenceId, attempt.attempt, attempt.coordinatorId,
    input.expectedState, input.candidateDigest, bindingDigest, JSON.stringify(binding)]);
  if (!operation) throw conflict();
  return { kind: 'reserved' as const, operation };
}

export async function startSharedOperation(tx: ProductQuery, request: PhaseRequest, id: string) {
  const attempt = await authorizedAttempt(tx, request);
  const [row] = await tx.unsafe(`update bp_shared_operation_intents set state='Applying',updated_at=now()
    where id=$1 and (project_id,run_id,occurrence_id,attempt)=($2,$3,$4,$5) and state='Reserved'
    returning id`, [id, attempt.projectId, attempt.runId, attempt.occurrenceId, attempt.attempt]);
  return Boolean(row);
}

/** Only the trusted adapter caller records receipts. Reconciliation can record an observed effect after access changes. */
export async function recordSharedOperationObservation(tx: ProductQuery, id: string, bindingDigest: string,
  observation: { state: 'Uncertain' | 'Absent' } | { state: 'Confirmed'; receipt: RecordValue } |
    { state: 'Verified'; receipt: RecordValue; verification: RecordValue }) {
  const [binding] = await tx.unsafe<{ resourceId: string }>(`select resource_id as "resourceId"
    from bp_shared_operation_intents where id=$1 and binding_digest=$2`, [id, bindingDigest]);
  if (!binding) throw conflict();
  await tx.unsafe('select id from bp_shared_resources where id=$1 for update', [binding.resourceId]);
  const [operation] = await tx.unsafe<Operation>(`select ${operationColumns} from bp_shared_operation_intents where id=$1 for update`, [id]);
  if (!operation) throw conflict();
  const receipt = 'receipt' in observation ? observation.receipt : null;
  const verification = 'verification' in observation ? observation.verification : null;
  if (operation.state === observation.state && contentDigest(operation.receipt) === contentDigest(receipt) &&
      contentDigest(operation.verification) === contentDigest(verification)) return operation;
  const fromApplying = ['Applying', 'Uncertain'].includes(operation.state);
  const verified = observation.state === 'Verified' && operation.state === 'Confirmed' &&
    contentDigest(operation.receipt) === contentDigest(receipt);
  if (!verified && !(fromApplying && observation.state !== 'Verified')) throw conflict();
  const [updated] = await tx.unsafe<Operation>(`update bp_shared_operation_intents
    set state=$2,receipt=$3::text::jsonb,verification=$4::text::jsonb,updated_at=now() where id=$1 returning ${operationColumns}`,
  [id, observation.state, receipt ? JSON.stringify(receipt) : null, verification ? JSON.stringify(verification) : null]);
  if (observation.state === 'Verified' || observation.state === 'Absent') {
    await tx.unsafe(`with resolved as (
      update bp_coordination_holds set resolved_at=now(),resolution='The resource can be checked again.'
      where resource_id=$1 and kind='resource' and resolved_at is null returning project_id,run_id,id
    ) insert into bp_coordination_resume_intents(project_id,run_id,hold_id)
    select project_id,run_id,id from resolved on conflict do nothing`, [binding.resourceId]);
  }
  return updated;
}

export async function dispatchCoordinationResume(module: ProductModule) {
  const endpoint = process.env.WORKFLOW_ENGINE_URL, token = process.env.WORKFLOW_ENGINE_TOKEN;
  if (!endpoint || !token || token.length < 32) return false;
  const base = new URL(endpoint);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) return false;
  return module.database.begin(async tx => {
    const [intent] = await tx.unsafe<{ projectId: string; runId: string; holdId: string; installationId: string; planDigest: string }>(`
      select i.project_id as "projectId",i.run_id as "runId",i.hold_id as "holdId",
        p.installation_id as "installationId",r.plan_digest as "planDigest"
      from bp_coordination_resume_intents i
      join bp_coordination_holds h on (h.project_id,h.run_id,h.id)=(i.project_id,i.run_id,i.hold_id)
      join bp_workflow_runs r on (r.project_id,r.id)=(i.project_id,i.run_id)
      join bp_phase_occurrences o on (o.project_id,o.run_id,o.id)=(h.project_id,h.run_id,h.occurrence_id)
      join bp_work_items w on (w.project_id,w.id)=(r.project_id,r.work_item_id)
      join bp_projects p on p.id=r.project_id
      join bp_memberships m on m.project_id=p.id and m.user_id=w.requested_by
      join channel_memberships cm on cm.channel_id=w.native_channel_id and cm.user_id=w.requested_by
      join channels ch on ch.id=w.native_channel_id and ch.deleted_at is null
      where i.sent_at is null and i.next_attempt_at<=now() and h.resolved_at is not null
        and p.state='Operational' and r.state='Running' and r.current_phase=o.phase_key
        and 'read'=any(m.permissions) and 'work'=any(m.permissions)
      order by i.created_at limit 1 for update of i skip locked for share of p,m,cm,ch`);
    if (!intent) return false;
    const { holdId, ...run } = intent;
    const delivered = await fetch(new URL('/coordination-resume', base), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ run, holdId }),
    }).then(async response => response.ok && (await response.json() as { accepted?: unknown }).accepted === true, () => false)
      .catch(() => false);
    await tx.unsafe(`update bp_coordination_resume_intents
      set sent_at=case when $4::boolean then now() else null end,next_attempt_at=now()+interval '30 seconds'
      where (project_id,run_id,hold_id)=($1,$2,$3)`, [run.projectId, run.runId, holdId, delivered]);
    return true;
  });
}
