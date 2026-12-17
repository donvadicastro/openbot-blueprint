import { ProductError, type ProductQuery } from './access.js';
import { workspaceCall } from './workspace.js';
import type { ProductModule } from './module.js';
import { contentDigest, type JsonValue } from './store.js';
import { resolvePhaseActivity, type PhaseRequest } from './phase-activity.js';
import { authorizedWorkspaceActionInTransaction } from './workspace-actions.js';
import { requireCommandDependencyApproval } from './dependency-decisions.js';
import { createHash } from 'node:crypto';
import { resolveWorkDraft } from './work-drafts.js';

/** Derive the Git revision from the pinned, authorized candidate rather than tool arguments. */
export async function resolveQaCandidate(tx: ProductQuery, request: PhaseRequest, phase: Awaited<ReturnType<typeof resolvePhaseActivity>>, tool: 'workspace-edit' | 'test-runner') {
  if (phase.definition.projectType !== 'software-development' || !phase.action.outputTypes.includes('qa-evidence')) return undefined;
  const invalid = () => new ProductError(409, 'qa_candidate_unavailable', 'QA requires the exact authorized candidate and source baseline.');
  const candidate = phase.inputRevisions.find(item => item.type === 'candidate');
  const brief = phase.inputRevisions.find(item => item.type === 'change-brief');
  if (tool !== 'test-runner' || !candidate || !brief) throw invalid();
  const [row] = await tx.unsafe<{ payload: Record<string, JsonValue>; digest: string; sourceRevision: string | null }>(`
    select r.payload,r.digest,v.source_revision as "sourceRevision" from bp_artifacts a
    join bp_artifact_revisions r on r.project_id=a.project_id and r.artifact_id=a.id
    join bp_project_vms v on v.project_id=a.project_id and v.state='Ready'
    where a.project_id=$1 and a.type_key='candidate' and a.status='supplied' and r.id=$2
      and (a.allowed_user_ids is null or $3=any(a.allowed_user_ids))
      and not exists (select 1 from bp_artifact_revisions newer where newer.project_id=r.project_id and newer.artifact_id=r.artifact_id
        and (newer.created_at,newer.id)>(r.created_at,r.id)) for share of a,r,v`, [request.projectId,candidate.revisionId,phase.actorId]);
  if (!row || contentDigest(row.payload) !== row.digest || typeof row.payload.revision !== 'string' || !/^[a-f0-9]{40,64}$/.test(row.payload.revision) ||
      row.payload.briefRevision !== brief.revisionId || !row.sourceRevision || row.payload.sourceRevision !== row.sourceRevision) throw invalid();
  return row.payload.revision;
}

function checkStep(tool: string, step: number) {
  if (!Number.isSafeInteger(step) || step < 1 || step > 2147483647 || (tool !== 'workspace-edit' && step !== 1)) {
    throw new ProductError(422, 'invalid_workspace_step', 'Use a positive numbered workspace-edit step or step one for the test runner.');
  }
}

/** Commit this reservation before contacting the workspace provider. */
export async function reservePhaseWorkspace(tx: ProductQuery, request: PhaseRequest, tool: 'workspace-edit' | 'test-runner', argv: string[], step = 1) {
  checkStep(tool, step);
  if (!['workspace-edit', 'test-runner'].includes(tool) || !Array.isArray(argv) || !argv.length || !argv[0] || argv.length > 128 ||
      argv.some(item => typeof item !== 'string' || item.includes('\0') || item.length > 8192)) {
    throw new ProductError(422, 'invalid_workspace_action', 'Provide an authorized tool and command.');
  }
  // A direct editor launch has no human or terminal to supply keystrokes.
  // Reject it before reserving the step so the bot can correct the command.
  if (tool === 'workspace-edit' && /^(?:vi|vim|nvim|nano|emacs)$/.test(argv[0].split('/').pop() ?? '') &&
      argv.slice(1).every(arg => !arg.startsWith('-'))) {
    throw new ProductError(422, 'interactive_editor', 'Use a noninteractive editing command such as python3 -c with pathlib. Reuse this step number.');
  }
  await tx.unsafe('select id from bp_workflow_runs where project_id=$1 and id=$2 for update', [request.projectId,request.runId]);
  const phase = await resolvePhaseActivity(tx, request);
  const [receipt] = await tx.unsafe<{ requestDigest: string; state: string }>(`select request_digest as "requestDigest",state
    from bp_phase_activity_receipts where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=$4 for update`,
  [request.projectId,request.runId,phase.occurrenceId,phase.attempt]);
  if (!receipt || receipt.state !== 'Running' || receipt.requestDigest !== contentDigest(request as unknown as JsonValue)) throw new ProductError(409, 'phase_unavailable', 'The active phase claim could not be verified.');
  const agent = phase.definition.agents.find(item => item.id === phase.botId);
  if (!agent?.tools.includes(tool) || phase.action.approvalRequired) throw new ProductError(403, 'tool_denied', 'This phase cannot use that workspace tool.');
  const qaRevision = await resolveQaCandidate(tx, request, phase, tool);
  if (qaRevision) {
    const [started] = await tx.unsafe(`select 1 from bp_qa_scenario_events
      where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=$4 and status='running' limit 1`,
    [request.projectId,request.runId,phase.occurrenceId,phase.attempt]);
    if (!started) throw new ProductError(409, 'qa_plan_not_started', 'Save the test plan and mark the scenarios to execute as running before using the test runner.');
  }
  await tx.unsafe(`insert into bp_phase_workspace_grants(project_id,run_id,occurrence_id,tool_key) values($1,$2,$3,$4) on conflict do nothing`, [request.projectId,request.runId,phase.occurrenceId,tool]);
  const [grant] = await tx.unsafe<{ tool: string }>('select tool_key as tool from bp_phase_workspace_grants where project_id=$1 and run_id=$2 and occurrence_id=$3 for share', [request.projectId,request.runId,phase.occurrenceId]);
  if (!grant || grant.tool !== tool) throw new ProductError(409, 'workspace_tool_conflict', 'The phase is bound to a different workspace tool.');
  const digest = contentDigest((qaRevision ? { argv, qaRevision } : argv) as unknown as JsonValue);
  if (step > 1) {
    const [previous] = await tx.unsafe(`select 1 from bp_phase_workspace_evidence
      where project_id=$1 and run_id=$2 and occurrence_id=$3 and tool_key=$4 and step=$5 for share`,
    [request.projectId, request.runId, phase.occurrenceId, tool, step - 1]);
    if (!previous) throw new ProductError(409, 'workspace_step_pending', await stepGuidance(tx, request, phase.occurrenceId, tool));
  }
  await tx.unsafe(`insert into bp_phase_workspace_commands(project_id,run_id,occurrence_id,tool_key,argv_digest,step) values($1,$2,$3,$4,$5,$6) on conflict do nothing`, [request.projectId,request.runId,phase.occurrenceId,tool,digest,step]);
  const [command] = await tx.unsafe<{ tool: string; digest: string }>('select tool_key as tool,argv_digest as digest from bp_phase_workspace_commands where project_id=$1 and run_id=$2 and occurrence_id=$3 and step=$4 for share', [request.projectId,request.runId,phase.occurrenceId,step]);
  if (!command || command.tool !== tool || command.digest !== digest) throw new ProductError(409, 'workspace_command_conflict', `Step ${step} already holds a different command. ${await stepGuidance(tx, request, phase.occurrenceId, tool)}`);
}

/** Tell the specialist which step number is valid next; only server-computed integers appear in the message. */
async function stepGuidance(tx: ProductQuery, request: PhaseRequest, occurrenceId: string, tool: string) {
  const [state] = await tx.unsafe<{ lastDone: number | null; lastReserved: number | null }>(`select
    (select max(step) from bp_phase_workspace_evidence where project_id=$1 and run_id=$2 and occurrence_id=$3 and tool_key=$4) as "lastDone",
    (select max(step) from bp_phase_workspace_commands where project_id=$1 and run_id=$2 and occurrence_id=$3 and tool_key=$4) as "lastReserved"`,
  [request.projectId, request.runId, occurrenceId, tool]);
  const done = state?.lastDone ?? 0, reserved = state?.lastReserved ?? 0;
  if (reserved > done) return `Step ${reserved} was started but not confirmed: repeat the identical command for step ${reserved}, or call project_phase_reconcile with that step, before using another step number.`;
  return `Steps 1 to ${done} are complete and a step number is never reused, even after a command that exited non-zero. Use step ${done + 1} for the next command.`;
}

/** Use only from the server-owned tool for the current claimed phase. */
export async function runPhaseWorkspace(module: ProductModule, tx: ProductQuery, request: PhaseRequest,
  tool: 'workspace-edit' | 'test-runner', argv?: string[], step = 1) {
  checkStep(tool, step);
  if (!['workspace-edit', 'test-runner'].includes(tool) || (argv !== undefined && (!Array.isArray(argv) ||
      !argv.length || !argv[0] || argv.length > 128 || argv.some(item => typeof item !== 'string' || item.includes('\0') || item.length > 8192)))) {
    throw new ProductError(422, 'invalid_workspace_action', 'Provide an authorized tool and command.');
  }
  await tx.unsafe('select id from bp_workflow_runs where project_id=$1 and id=$2 for update', [request.projectId, request.runId]);
  const phase = await resolvePhaseActivity(tx, request);
  const [receipt] = await tx.unsafe<{ requestDigest: string; state: string }>(`select request_digest as "requestDigest",state
    from bp_phase_activity_receipts where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=$4 for update`,
  [request.projectId, request.runId, phase.occurrenceId, phase.attempt]);
  if (!receipt || receipt.state !== 'Running' || receipt.requestDigest !== contentDigest(request as unknown as JsonValue)) {
    throw new ProductError(409, 'phase_unavailable', 'The active phase claim could not be verified.');
  }
  const agent = phase.definition.agents.find(item => item.id === phase.botId);
  if (!agent?.tools.includes(tool) || phase.action.approvalRequired) throw new ProductError(403, 'tool_denied', 'This phase cannot use that workspace tool.');
  const qaRevision = await resolveQaCandidate(tx, request, phase, tool);
  const [grant] = await tx.unsafe<{ tool: string }>(`select tool_key as tool from bp_phase_workspace_grants
    where project_id=$1 and run_id=$2 and occurrence_id=$3 for share`, [request.projectId, request.runId, phase.occurrenceId]);
  if (!grant || grant.tool !== tool) throw new ProductError(409, 'workspace_tool_conflict', 'The phase is bound to a different workspace tool.');
  const [command] = await tx.unsafe<{ tool: string; digest: string }>(`select tool_key as tool,argv_digest as digest from bp_phase_workspace_commands
    where project_id=$1 and run_id=$2 and occurrence_id=$3 and step=$4 for share`, [request.projectId,request.runId,phase.occurrenceId,step]);
  if (!command || command.tool !== tool || (qaRevision && command.digest === 'legacy-unverified') ||
      (argv && command.digest !== contentDigest((qaRevision ? { argv, qaRevision } : argv) as unknown as JsonValue))) throw new ProductError(409, 'workspace_command_conflict', `Step ${step} holds a different command than the one supplied. ${await stepGuidance(tx, request, phase.occurrenceId, tool)}`);
  // An implementation run starts from the imported baseline, never from another run's leftovers.
  // The provider resets once per key, so a retry or reconcile cannot discard this run's own work.
  const isEngineering = phase.definition.projectType === 'software-development' && tool === 'workspace-edit' &&
    phase.action.outputTypes.includes('candidate');
  const draft = isEngineering || qaRevision ? await resolveWorkDraft(tx, request, isEngineering && step === 1 && !!argv) : undefined;
  if (step === 1 && argv && tool === 'workspace-edit' && phase.action.outputTypes.includes('candidate') && !draft) {
    let reset: { status?: string };
    try { reset = await workspaceCall('reset', { installationId: request.installationId, projectId: request.projectId, operationKey: `reset:${contentDigest([request.operationKey, 'workspace-reset'])}` }); }
    catch { throw new ProductError(409, 'workspace_reset_unconfirmed', 'The workspace could not be returned to its clean source. Repeat this step.'); }
    if (reset.status === 'no-baseline') throw new ProductError(409, 'workspace_baseline_missing', 'The project has no clean source baseline. Re-import the project source folder to create one, then repeat this step.');
    if (reset.status !== 'reset' && reset.status !== 'already') throw new ProductError(409, 'workspace_reset_unconfirmed', 'The workspace could not be returned to its clean source. Repeat this step.');
  }
  const operationKey = step === 1 ? request.operationKey : contentDigest([request.operationKey, 'workspace-step', step]);
  // A reviewed phase changes a dependency manifest only after its approvals exist
  if (argv && phase.delivery?.threadId) await requireCommandDependencyApproval(tx, { projectId: request.projectId, threadId: phase.delivery.threadId }, argv);
  const result = await authorizedWorkspaceActionInTransaction(module, tx, { actor: { id: phase.actorId, role: 'user' }, projectId: request.projectId,
    assignmentId: phase.assignmentId, nativeBotId: phase.botId, actionId: phase.actionId, channelId: phase.channelId,
    operationKey, tool, ...(draft ? { draft: draft.binding } : {}), ...(qaRevision ? { qaRevision } : {}) }, argv);
  if (result.status !== 'completed') return result;
  if (!Number.isInteger(result.exitCode) || result.exitCode! < 0 || result.exitCode! > 255 ||
      typeof result.stdout !== 'string' || typeof result.stderr !== 'string' ||
      Buffer.byteLength(result.stdout) > 1048576 || Buffer.byteLength(result.stderr) > 1048576) {
    throw new ProductError(409, 'workspace_evidence_invalid', 'The workspace returned an invalid or oversized execution receipt.');
  }
  const evidenceId = createHash('sha256').update(JSON.stringify([request.projectId, request.runId, phase.occurrenceId, tool, operationKey])).digest('hex');
  const data = { exitCode: result.exitCode!, stdout: result.stdout, stderr: result.stderr, ...(qaRevision ? { qaRevision } : {}) };
  const digest = contentDigest(data);
  await tx.unsafe(`insert into bp_phase_workspace_evidence(project_id,run_id,occurrence_id,tool_key,evidence_id,exit_code,stdout,stderr,digest,qa_revision,step)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict do nothing`,
  [request.projectId, request.runId, phase.occurrenceId, tool, evidenceId, data.exitCode, data.stdout, data.stderr, digest, qaRevision ?? null, step]);
  const [stored] = await tx.unsafe<{ evidenceId: string; digest: string }>(`select evidence_id as "evidenceId",digest from bp_phase_workspace_evidence
    where project_id=$1 and run_id=$2 and occurrence_id=$3 and tool_key=$4 and step=$5 for share`, [request.projectId, request.runId, phase.occurrenceId, tool, step]);
  if (!stored || stored.evidenceId !== evidenceId || stored.digest !== digest) throw new ProductError(409, 'workspace_evidence_conflict', 'The workspace receipt changed during reconciliation.');
  return { ...result, evidenceId };
}
