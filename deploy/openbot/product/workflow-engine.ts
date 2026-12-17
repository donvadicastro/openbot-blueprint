import { createHash } from 'node:crypto';
import { ProductError } from './access.js';
import type { ProductModule } from './module.js';
import { contentDigest, type JsonValue } from './store.js';
import { requireReadyReports, requireReadyWorkspace } from './readiness-gate.js';
import type { Blueprint } from './contract/types.js';
import { requireLeadAdmission } from './lead-requests.js';
import { requireStrategyAdmission } from './work-strategy.js';

type PendingRun = {
  projectId: string; runId: string; occurrenceId: string; attempt: number; installationId: string;
  phaseKey: string; actionId: string; assignmentId: string; assignmentRole: string; assignmentBot: string;
  planDigest: string; plan: { workflow?: { startPhase?: unknown; phases?: unknown }; reviewed?: true }; definition: Blueprint;
};

/** Dispatch a durable initial intent. A failed or ambiguous call leaves it pending for safe retry. */
export async function dispatchPendingWorkflow(module: ProductModule) {
  const endpoint = process.env.WORKFLOW_ENGINE_URL, token = process.env.WORKFLOW_ENGINE_TOKEN;
  if (!endpoint || !token || token.length < 32) throw new ProductError(409, 'workflow_unconfigured', 'The workflow engine is not configured.');
  let failed: { projectId: string; runId: string; occurrenceId: string; attempt: number } | undefined;
  try {
    return await module.database.begin(async transaction => {
    const [run] = await transaction.unsafe<PendingRun>(`
      select d.project_id as "projectId", d.run_id as "runId", d.occurrence_id as "occurrenceId",
        d.attempt, p.installation_id as "installationId", r.plan_digest as "planDigest", r.plan, b.definition,
        o.phase_key as "phaseKey", o.action_key as "actionId", a.id as "assignmentId",
        a.role_key as "assignmentRole", a.native_bot_id as "assignmentBot"
      from bp_dispatch_intents d
      join bp_workflow_runs r on r.project_id=d.project_id and r.id=d.run_id
      join bp_phase_occurrences o on o.project_id=d.project_id and o.run_id=d.run_id and o.id=d.occurrence_id
      join bp_assignments a on a.project_id=o.project_id and a.id=o.assignment_id
      join bp_projects p on p.id=d.project_id
      join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
      join bp_work_items w on w.project_id=r.project_id and w.id=r.work_item_id
      join bp_memberships m on m.project_id=p.id and m.user_id=w.requested_by
      join bp_conversations c on c.project_id=p.id and c.native_channel_id=w.native_channel_id
      join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=w.requested_by
      join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
      where d.state='Pending' and d.attempt=1 and o.occurrence=1 and r.state='Pending' and d.next_attempt_at<=now()
        and p.state='Operational' and 'read'=any(m.permissions) and 'work'=any(m.permissions)
        and exists (select 1 from bp_lead_requests lr where lr.project_id=d.project_id and lr.run_id=d.run_id and lr.state='Eligible')
      order by d.created_at, d.project_id, d.run_id
      limit 1 for update of d skip locked
    `);
    if (!run) return false;
    failed = { projectId: run.projectId, runId: run.runId, occurrenceId: run.occurrenceId, attempt: run.attempt };
    // Hold the same project and membership locks used by archive and grant changes until dispatch completes.
    await transaction.unsafe(`select p.id from bp_projects p
      join bp_workflow_runs r on r.project_id=p.id and r.id=$2
      join bp_work_items w on w.project_id=r.project_id and w.id=r.work_item_id
      join bp_memberships m on m.project_id=p.id and m.user_id=w.requested_by
      join bp_conversations c on c.project_id=p.id and c.native_channel_id=w.native_channel_id
      join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=w.requested_by
      join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
      where p.id=$1 and p.state='Operational' and 'read'=any(m.permissions) and 'work'=any(m.permissions)
      for share of p,m,c,cm,ch`, [run.projectId, run.runId]).then(rows => {
      if (!rows.length) throw new ProductError(409, 'dispatch_denied', 'The project or request is no longer authorized.');
    });
    const business = run.definition?.business;
    if (!business) throw new ProductError(409, 'blueprint_unavailable', 'The project blueprint is unavailable.');
    const phase = Array.isArray(run.plan?.workflow?.phases)
      ? (run.plan.workflow.phases as { id?: unknown; action?: unknown }[]).find(item => item.id === run.phaseKey) : undefined;
    const action = business.actions.find(item => item.id === run.actionId);
    const role = business.roles.find(item => item.id === run.assignmentRole);
    if (!phase || !action || !role || phase.action !== action.id || action.role !== role.id || role.agentId !== run.assignmentBot) {
      throw new ProductError(409, 'assignment_unavailable', 'The assigned specialist no longer matches the starting phase.');
    }
    await requireReadyReports(transaction, run.projectId, business.roles);
    await requireReadyWorkspace(transaction, { id: run.projectId, installationId: run.installationId }, business);
    // No assignee starts before a verified Team Lead request has a durable, visible notice.
    // Authority is rechecked here, not inherited from when the plan was saved.
    await requireLeadAdmission(transaction, { projectId: run.projectId, runId: run.runId, phaseKey: run.phaseKey, assignmentId: run.assignmentId, actionKey: run.actionId });
    // A work item with a strategy starts only under its current, visible and still eligible revision.
    await requireStrategyAdmission(transaction, { projectId: run.projectId, runId: run.runId, phaseKey: run.phaseKey, assignmentId: run.assignmentId, actionKey: run.actionId });
    if (!run.plan || typeof run.plan !== 'object' || contentDigest(run.plan as unknown as JsonValue) !== run.planDigest) {
      throw new ProductError(409, 'workflow_plan_invalid', 'The pinned workflow plan could not be verified.');
    }
    const workflow = run.plan.workflow;
    const phases = Array.isArray(workflow?.phases) ? workflow.phases : [];
    const phaseIds = phases.map(phase => phase && typeof phase === 'object' ? (phase as { id?: unknown }).id : undefined);
    if (typeof workflow?.startPhase !== 'string' || phaseIds.some(id => typeof id !== 'string') || !phaseIds.includes(workflow.startPhase)) {
      throw new ProductError(409, 'workflow_plan_invalid', 'The pinned workflow phases could not be verified.');
    }
    const response = await fetch(new URL('/start', endpoint), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ run: { installationId: run.installationId, projectId: run.projectId, runId: run.runId,
        planDigest: run.planDigest, initialPhase: workflow.startPhase, phaseIds, ...(run.plan.reviewed ? { reviewed: true } : {}) } }),
    });
    if (!response.ok) throw new ProductError(409, 'workflow_unavailable', 'The workflow engine did not confirm dispatch.');
    const result = await response.json() as { workflowId?: unknown; existing?: unknown };
    const expectedId = 'openbot-' + createHash('sha256').update(JSON.stringify([run.installationId, run.projectId, run.runId])).digest('hex');
    if (result.workflowId !== expectedId || typeof result.existing !== 'boolean') throw new ProductError(409, 'workflow_unavailable', 'The workflow engine returned an invalid response.');
    await transaction.unsafe("update bp_dispatch_intents set state='Dispatched',updated_at=now() where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=$4 and state='Pending'", [run.projectId, run.runId, run.occurrenceId, run.attempt]);
    await transaction.unsafe("update bp_workflow_runs set state='Running',revision=revision+1,updated_at=now() where project_id=$1 and id=$2 and state='Pending'", [run.projectId, run.runId]);
    return true;
    });
  } catch (error) {
    // The dispatch transaction rolled back. Record backoff separately so one
    // blocked project cannot starve other pending initial dispatches.
    if (failed) {
      try {
        await module.database.unsafe(`update bp_dispatch_intents
          set dispatch_failures=dispatch_failures+1,next_attempt_at=now()+interval '30 seconds',updated_at=now()
          where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=$4 and state='Pending'`,
          [failed.projectId, failed.runId, failed.occurrenceId, failed.attempt]);
      } catch { /* preserve the dispatch error */ }
    }
    throw error;
  }
}

/** Signal only persisted assignments that match the exact run and occurrence now waiting in Temporal. */
export async function dispatchPendingPhaseAssignment(module: ProductModule) {
  const endpoint = process.env.WORKFLOW_ENGINE_URL, token = process.env.WORKFLOW_ENGINE_TOKEN;
  if (!endpoint || !token || token.length < 32) return false;
  return module.database.begin(async tx => {
    const [assignment] = await tx.unsafe<{
      projectId: string; installationId: string; threadId: string; runId: string; planDigest: string;
      key: string; phase: string; occurrence: number;
    }>(`
      select a.project_id as "projectId", p.installation_id as "installationId",a.thread_id as "threadId",
        a.run_id as "runId",r.plan_digest as "planDigest",a.assignment_key as key,a.phase,a.occurrence
      from bp_phase_assignment_dispatch pending
      join bp_phase_assignments a using(project_id,thread_id,assignment_key)
      join bp_workflow_runs r on (r.project_id,r.id)=(a.project_id,a.run_id) and r.plan->>'reviewed'='true'
      join bp_projects p on p.id=a.project_id and p.state='Operational'
      join bp_thread_deliveries d on (d.project_id,d.thread_id,d.entry_id)=(a.project_id,a.thread_id,a.source_entry_id)
      join bp_stage_rounds sr on (sr.project_id,sr.thread_id,sr.stage,sr.round)=(a.project_id,a.thread_id,a.stage,a.round)
      where pending.signaled_at is null and pending.next_attempt_at<=now() and r.current_phase=a.phase and r.state='Running'
        and d.state='Pending' and sr.closed_at is null
        and not exists (select 1 from bp_thread_withdrawals w where (w.project_id,w.thread_id)=(a.project_id,a.thread_id))
      order by pending.next_attempt_at,a.created_at,a.assignment_key
      limit 1 for update of pending skip locked`);
    if (!assignment) return false;
    const { projectId, installationId, threadId, runId, planDigest, phase, occurrence, key } = assignment;
    let confirmed = false;
    try {
      const response = await fetch(new URL('/assignment', endpoint), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ run: { projectId, installationId, runId, planDigest }, phase, occurrence, key }),
      });
      confirmed = response.ok && (await response.json() as { accepted?: unknown }).accepted === true;
    } catch { /* An uncertain notification remains eligible for idempotent retry. */ }
    await tx.unsafe(`update bp_phase_assignment_dispatch
      set signaled_at=case when $4::boolean then clock_timestamp() end,next_attempt_at=now()+interval '5 seconds'
      where (project_id,thread_id,assignment_key)=($1,$2,$3)`, [projectId, threadId, key, confirmed]);
    return true;
  });
}
