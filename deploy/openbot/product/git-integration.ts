import { ProductError, type ProductQuery } from './access.js';
import type { ProductModule } from './module.js';
import { noticeOnGateRefusal } from './phase-gate-notice.js';
import { claimPhaseActivity, resolvePhaseActivity, type PhaseRequest } from './phase-activity.js';
import { applyPhaseResult } from './phase-transition.js';
import { recordPhaseResult } from './phase-result.js';
import { requireQaOutput } from './swe-qa.js';
import { contentDigest, type JsonValue } from './store.js';
import { resolveWorkDraft } from './work-drafts.js';
import { workspaceCall } from './workspace.js';
import { recordSharedOperationObservation, reserveSharedOperation, startSharedOperation } from './shared-coordination.js';
import type { PhaseOutcome } from './workflow-activity-routes.js';
import { hasOutcomeRetirement } from './outcome-retirements.js';

type Payload = Record<string, JsonValue>;
const uncertain = (reason: string): PhaseOutcome => ({ kind: 'uncertain', reason });

async function integrationInputs(tx: ProductQuery, request: PhaseRequest) {
  const phase = await resolvePhaseActivity(tx,request);
  const invalid = () => new ProductError(409,'integration_inputs_unavailable','Git integration requires an isolated candidate and its passing QA evidence.');
  if (phase.definition.projectType !== 'software-development' || phase.actionId !== 'integrate') throw invalid();
  const candidateId = phase.inputRevisions.find(input => input.type === 'candidate')?.revisionId;
  const evidenceId = phase.inputRevisions.find(input => input.type === 'qa-evidence')?.revisionId;
  const rows = await tx.unsafe<{ id: string; type: string; payload: Payload }>(`
    select r.id,a.type_key as type,r.payload from bp_artifact_revisions r
    join bp_artifacts a on (a.project_id,a.id)=(r.project_id,r.artifact_id)
    where r.project_id=$1 and ((r.id=$2 and a.type_key='candidate') or (r.id=$3 and a.type_key='qa-evidence'))
      and a.status='supplied' and (a.allowed_user_ids is null or $4=any(a.allowed_user_ids)) for share of a,r`,
  [request.projectId,candidateId ?? null,evidenceId ?? null,phase.actorId]);
  const candidate = rows.find(row => row.type === 'candidate')?.payload;
  const report = rows.find(row => row.type === 'qa-evidence')?.payload;
  const draft = await resolveWorkDraft(tx,request);
  if (!candidate || !candidateId || !evidenceId || !report || !draft ||
      typeof candidate.revision !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(candidate.revision) ||
      candidate.sourceRevision !== draft.sourceRevision || report.verdict !== 'passed' ||
      report.passPercentage !== 100 || report.candidateRevision !== candidateId) throw invalid();
  const [accepted] = await tx.unsafe<{ occurrenceId: string; attempt: number; inputRevisions: { type: string; revisionId: string }[] }>(`
    select o.id as "occurrenceId",a.attempt,a.input_revisions as "inputRevisions" from bp_phase_results r
    join bp_phase_occurrences o on (o.project_id,o.run_id,o.id)=(r.project_id,r.run_id,r.occurrence_id)
    join bp_action_attempts a on (a.project_id,a.run_id,a.occurrence_id,a.attempt)=(r.project_id,r.run_id,r.occurrence_id,r.attempt)
    where r.project_id=$1 and r.run_id=$2 and o.action_key='verify' and r.result->>'status'='succeeded'
      and exists (select 1 from jsonb_array_elements(r.result->'outputs') output
        where output->>'type'='qa-evidence' and output->>'revisionId'=$3) for share of r,o,a`,
  [request.projectId,request.runId,evidenceId]);
  if (!accepted) throw invalid();
  await requireQaOutput(tx,request,{ actorId:phase.actorId,...accepted },'qa-evidence',report);
  return { phase,draft,candidate:candidate.revision,candidateId,evidenceId };
}

export async function executeGitIntegration(module: ProductModule, request: PhaseRequest, reconcile = false): Promise<PhaseOutcome> {
  try {
    const inputs = await module.database.begin(tx => integrationInputs(tx,request));
    const binding = { installationId: request.installationId, projectId: request.projectId, sourceRevision: inputs.draft.sourceRevision };
    const prior = await module.database.unsafe<{ id: string; bindingDigest: string; state: string; expectedState: string; resourceIdentity?:string; retirementRequired?:boolean }>(`
      select i.id,i.binding_digest as "bindingDigest",i.state,i.expected_state as "expectedState",
        s.destination_identity as "resourceIdentity",coalesce((i.binding#>>'{evidence,retirementRequired}')::boolean,false) as "retirementRequired"
      from bp_shared_operation_intents i join bp_shared_resources s on s.id=i.resource_id and s.kind='git'
      where (i.project_id,i.run_id,i.occurrence_id,i.attempt)=($1,$2,$3,$4) and i.state<>'Absent'
      order by i.created_at desc limit 1`, [request.projectId,request.runId,inputs.phase.occurrenceId,inputs.phase.attempt]);
    let operation = prior[0];
    if (!operation) {
      const current = await workspaceCall('git-stage', { ...binding, draft: inputs.draft.binding, candidate: inputs.candidate });
      if (!current.commit || !current.resourceIdentity) return uncertain('The accepted Git state could not be confirmed.');
      const basedOnAccepted = current.basedOnAccepted === true || current.preserves === true;
      const retirementRequired = current.preserves !== true;
      const allowed = basedOnAccepted && (!retirementRequired || await module.database.begin(tx => hasOutcomeRetirement(tx,request.projectId,request.runId,{
        kind:'git',resourceId:current.resourceIdentity!,expectedState:current.commit!,previous:current.commit!,candidate:inputs.candidate,
      })));
      if (!allowed) {
        return module.database.begin(async tx => {
          const claim = await claimPhaseActivity(tx,request);
          if (claim.status === 'completed') return claim.outcome as PhaseOutcome;
          const { phase,evidenceId,candidateId } = await integrationInputs(tx,request);
          if (basedOnAccepted) {
            await tx.unsafe(`insert into bp_git_replacement_checks(project_id,run_id,occurrence_id,attempt,resource_identity,
              previous_candidate,replacement_candidate,candidate_revision_id) values($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`,
            [request.projectId,request.runId,phase.occurrenceId,phase.attempt,current.resourceIdentity,current.commit,inputs.candidate,candidateId]);
          }
          const result = { projectId:request.projectId,runId:request.runId,occurrenceId:phase.occurrenceId,
            assignmentId:phase.assignmentId,actionId:phase.actionId,attempt:phase.attempt,runRevision:phase.runRevision,
            status:'failed',outputs:[],evidence:{ result:evidenceId },
            reason:'The accepted code changed. Prepare and verify a combined candidate before integrating.' };
          await recordPhaseResult(tx,request,result,module);
          return await applyPhaseResult(tx,request,result) as PhaseOutcome;
        });
      }
      const result = await module.database.begin(tx => reserveSharedOperation(tx,request,{
        resource:{ kind:'git',authorityIdentity:'workspace-provider',destinationIdentity:current.resourceIdentity! },
        expectedState: current.commit!, candidateDigest:contentDigest(inputs.candidate),
        evidence:{ candidate:inputs.candidate,qaEvidenceRevision:inputs.evidenceId,retirementRequired },
      }));
      if (result.kind === 'coordination-wait') return result;
      operation = { ...result.operation, expectedState: current.commit,resourceIdentity:current.resourceIdentity,retirementRequired };
    }
    const gitOperation = { id:operation.id,expected:operation.expectedState,candidate:inputs.candidate };
    if (operation.state !== 'Verified') {
      if (operation.state === 'Reserved') {
        const claim = await noticeOnGateRefusal(module.database, request, () => module.database.begin(tx => claimPhaseActivity(tx,request)));
        if (claim.status === 'completed') return claim.outcome as PhaseOutcome;
        if (claim.status !== 'claimed' && !reconcile) return uncertain('The Git integration claim needs reconciliation.');
        if (!await module.database.begin(tx => startSharedOperation(tx,request,operation.id))) return uncertain('The Git integration operation needs reconciliation.');
      }
      const observed = operation.state === 'Reserved' ? await module.database.begin(async tx => {
        const active = await integrationInputs(tx,request);
        if (active.candidate !== gitOperation.candidate || (operation.retirementRequired &&
            !await hasOutcomeRetirement(tx,request.projectId,request.runId,{
              kind:'git',resourceId:operation.resourceIdentity!,expectedState:gitOperation.expected,
              previous:gitOperation.expected,candidate:gitOperation.candidate,
            }))) throw new ProductError(409,'integration_scope_changed','The verified integration scope changed.');
        return workspaceCall('git-apply',{ ...binding,operation:gitOperation });
      }) : await workspaceCall('git-lookup',{ ...binding,operation:gitOperation });
      if (observed.status === 'stale' || (reconcile && observed.status === 'absent')) {
        await module.database.begin(tx => recordSharedOperationObservation(tx,operation.id,operation.bindingDigest,{ state:'Absent' }));
        return uncertain('The accepted Git state needs to be checked before retrying integration.');
      }
      if (observed.status !== 'confirmed' || observed.receipt?.id !== gitOperation.id ||
          observed.receipt.expected !== gitOperation.expected || observed.receipt.candidate !== gitOperation.candidate) {
        if (operation.state !== 'Confirmed') {
          await module.database.begin(tx => recordSharedOperationObservation(tx,operation.id,operation.bindingDigest,{ state:'Uncertain' }));
        }
        return uncertain('The Git integration outcome still needs reconciliation.');
      }
      await module.database.begin(async tx => {
        if (operation.state !== 'Confirmed') await recordSharedOperationObservation(tx,operation.id,operation.bindingDigest,{ state:'Confirmed',receipt:gitOperation });
        await recordSharedOperationObservation(tx,operation.id,operation.bindingDigest,
          { state:'Verified',receipt:gitOperation,verification:{ commit:gitOperation.candidate } });
      });
    }
    return module.database.begin(async tx => {
      const { phase,evidenceId } = await integrationInputs(tx,request);
      const result = { projectId:request.projectId,runId:request.runId,occurrenceId:phase.occurrenceId,
        assignmentId:phase.assignmentId,actionId:phase.actionId,attempt:phase.attempt,runRevision:phase.runRevision,
        status:'succeeded',outputs:[],evidence:{ result:evidenceId } };
      await recordPhaseResult(tx,request,result,module);
      return await applyPhaseResult(tx,request,result) as PhaseOutcome;
    });
  } catch { return uncertain('The verified Git integration could not be confirmed.'); }
}
