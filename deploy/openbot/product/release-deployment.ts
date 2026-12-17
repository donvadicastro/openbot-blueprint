import { ProductError, type ProductQuery } from './access.js';
import type { ProductModule } from './module.js';
import { noticeOnGateRefusal } from './phase-gate-notice.js';
import { claimPhaseActivity, resolvePhaseActivity, type PhaseRequest } from './phase-activity.js';
import { requireApprovedRelease } from './release-effect.js';
import { createStagingTarget, type StagingOperation, type StagingReceipt } from './staging-target.js';
import { savePhaseOutput } from './phase-output.js';
import { recordPhaseResult } from './phase-result.js';
import { applyPhaseResult } from './phase-transition.js';
import type { ActionResult } from './actions.js';
import type { PhaseOutcome } from './workflow-activity-routes.js';
import { contentDigest, type JsonValue } from './store.js';
import { recordSharedOperationObservation, reserveSharedOperation, startSharedOperation } from './shared-coordination.js';
import { hasOutcomeRetirement } from './outcome-retirements.js';

const held = (reason: string): PhaseOutcome => ({ kind: 'uncertain', reason });
type Config = { id: string; origin: string; target: ReturnType<typeof createStagingTarget> };
function stagingConfig(): Config | undefined {
  const { STAGING_TARGET_URL: endpoint, STAGING_TARGET_TOKEN: token, STAGING_TARGET_ID: id } = process.env;
  if (!endpoint || !token || !id || id !== id.trim() || id.length > 300) return undefined;
  try { return { id, origin: new URL(endpoint).origin, target: createStagingTarget(endpoint, token) }; } catch { return undefined; }
}
async function lockedProof(tx: ProductQuery, request: PhaseRequest, config: Config, requireClaim = false, applying = false) {
  await tx.unsafe('select id from bp_workflow_runs where project_id=$1 and id=$2 for update', [request.projectId,request.runId]);
  const binding = await requireApprovedRelease(tx, request);
  if (binding.target !== config.id) throw new ProductError(409, 'release_target_unavailable', 'The approved target is not the configured disposable staging target.');
  if (requireClaim) {
    const [claim] = await tx.unsafe<{ state: string; digest: string }>(`select receipt.state,receipt.request_digest as digest from bp_phase_activity_receipts receipt
      join bp_phase_occurrences occurrence on (occurrence.project_id,occurrence.run_id,occurrence.id)=(receipt.project_id,receipt.run_id,receipt.occurrence_id)
      where occurrence.project_id=$1 and occurrence.run_id=$2 and occurrence.phase_key=$3 and occurrence.occurrence=$4 and occurrence.operation_key=$5
        and receipt.attempt=(select max(a.attempt) from bp_action_attempts a where (a.project_id,a.run_id,a.occurrence_id)=(receipt.project_id,receipt.run_id,receipt.occurrence_id))
      for update of receipt`, [request.projectId,request.runId,request.phase,request.occurrence,request.operationKey]);
    if (!claim || claim.state !== 'Running' || claim.digest !== contentDigest(request as unknown as JsonValue)) throw new ProductError(409, 'phase_unavailable', 'The active deployment claim is unavailable.');
  }
  const operation: StagingOperation = { operationId: binding.operationId, projectId: request.projectId, candidateDigest: binding.candidateCommit, target: binding.target };
  const [coordination] = await tx.unsafe<{ resourceId: string; expectedGeneration: number; previous: string; retirementRequired:boolean }>(`
    select resource_identity as "resourceId",expected_generation as "expectedGeneration",
      previous_candidate as previous,retirement_required as "retirementRequired" from bp_release_coordination
    where (project_id,run_id,proposal_id)=($1,$2,$3) for share`, [request.projectId,request.runId,binding.proposalId]);
  if (coordination) {
    operation.resourceId=coordination.resourceId;
    operation.expectedGeneration=coordination.expectedGeneration;
    if (applying && coordination.retirementRequired && !await hasOutcomeRetirement(tx,request.projectId,request.runId,{
      kind:'deployment',resourceId:coordination.resourceId,expectedState:String(coordination.expectedGeneration),
      previous:coordination.previous,candidate:binding.candidateCommit,
    })) throw new ProductError(409,'release_retirement_required','This release needs separate authorization to retire earlier outcomes.');
  }
  return { binding, operation };
}
type Effect = { state: string; receipt: StagingReceipt | null; verification: Record<string, unknown> | null };
type SharedDeployment = { id: string; bindingDigest: string; state: string };
async function sharedDeployment(tx: ProductQuery, request: PhaseRequest, operation: StagingOperation) {
  const [shared] = await tx.unsafe<SharedDeployment>(`
    select i.id,i.binding_digest as "bindingDigest",i.state from bp_shared_operation_intents i
    join bp_shared_resources r on r.id=i.resource_id and r.kind='deployment'
    where i.project_id=$1 and i.run_id=$2 and i.binding#>>'{evidence,releaseOperationId}'=$3
    order by i.created_at desc limit 1`,[request.projectId,request.runId,operation.operationId]);
  if (operation.resourceId && !shared) throw new ProductError(409,'release_coordination_unavailable','The shared release reservation is unavailable.');
  return shared;
}
async function reserveDeploymentDestination(tx: ProductQuery, request: PhaseRequest, config: Config, reconcile = false) {
  const { binding,operation } = await lockedProof(tx,request,config,false,!reconcile);
  if (!operation.resourceId) return;
  const [legacy] = await tx.unsafe(`select 1 from bp_release_effects e
    join bp_release_target_bindings t on (t.project_id,t.run_id,t.proposal_id)=(e.project_id,e.run_id,e.proposal_id)
    where t.endpoint_origin=$1 and t.target_id=$2 and e.state<>'Confirmed'
      and not exists(select 1 from bp_release_coordination pin where (pin.project_id,pin.run_id,pin.proposal_id)=(e.project_id,e.run_id,e.proposal_id))
    limit 1`,[config.origin,binding.target]);
  if (legacy) return held('A previous release needs reconciliation before staging can change again.');
  return reserveSharedOperation(tx,request,{
    resource:{kind:'deployment',authorityIdentity:'private-staging',destinationIdentity:operation.resourceId},
    expectedState:String(operation.expectedGeneration),candidateDigest:contentDigest(operation.candidateDigest),
    evidence:{ releaseOperationId:operation.operationId,proposalId:binding.proposalId,qaEvidenceRevision:binding.qaEvidenceRevision },
  });
}
async function effectForUpdate(tx: ProductQuery, request: PhaseRequest, proposalId: string, operationId: string) {
  const [effect] = await tx.unsafe<Effect>(`select state,receipt,verification from bp_release_effects
    where project_id=$1 and run_id=$2 and proposal_id=$3 and operation_key=$4 for update`, [request.projectId,request.runId,proposalId,operationId]);
  return effect;
}
async function requireTargetBinding(tx: ProductQuery, request: PhaseRequest, proposalId: string, config: Config, create = false) {
  if (create) await tx.unsafe(`insert into bp_release_target_bindings(project_id,run_id,proposal_id,target_id,endpoint_origin)
    values($1,$2,$3,$4,$5)`, [request.projectId,request.runId,proposalId,config.id,config.origin]);
  const [binding] = await tx.unsafe<{ id: string; origin: string }>(`select target_id as id,endpoint_origin as origin from bp_release_target_bindings
    where project_id=$1 and run_id=$2 and proposal_id=$3 for share`, [request.projectId,request.runId,proposalId]);
  if (!binding || binding.id !== config.id || binding.origin !== config.origin) throw new ProductError(409, 'release_target_changed', 'The staging service binding changed; the operation must remain held.');
}
async function reserve(module: ProductModule, request: PhaseRequest, config: Config) {
  return module.database.begin(async tx => {
    const { binding, operation } = await lockedProof(tx, request, config, true);
    const [created] = await tx.unsafe(`insert into bp_release_effects(project_id,run_id,proposal_id,operation_key,state)
      values($1,$2,$3,$4,'Pending') on conflict do nothing returning proposal_id`, [request.projectId,request.runId,binding.proposalId,binding.operationId]);
    const effect = await effectForUpdate(tx, request, binding.proposalId, binding.operationId);
    if (!effect) throw new ProductError(409, 'release_effect_conflict', 'The release operation is bound elsewhere.');
    await requireTargetBinding(tx, request, binding.proposalId, config, Boolean(created));
    if (effect.state !== 'Pending' || effect.receipt) return { dispatch: false, operation };
    await tx.unsafe("update bp_release_effects set state='Dispatching',updated_at=now() where project_id=$1 and run_id=$2 and proposal_id=$3", [request.projectId,request.runId,binding.proposalId]);
    return { dispatch: true, operation };
  });
}
async function dispatch(module: ProductModule, request: PhaseRequest, config: Config) {
  await module.database.begin(async tx => {
    const { operation } = await lockedProof(tx,request,config,true);
    const shared = await sharedDeployment(tx,request,operation);
    if (shared?.state === 'Reserved' && !await startSharedOperation(tx,request,shared.id)) {
      throw new ProductError(409,'release_coordination_unavailable','The staging effect already has a claim.');
    }
  });
  return module.database.begin(async tx => {
    const { binding, operation } = await lockedProof(tx, request, config, true);
    const effect = await effectForUpdate(tx, request, binding.proposalId, binding.operationId);
    if (!effect || effect.state !== 'Dispatching' || effect.receipt) return 'uncertain';
    await requireTargetBinding(tx, request, binding.proposalId, config);
    const shared = await sharedDeployment(tx,request,operation);
    if (shared && !['Applying','Uncertain'].includes(shared.state)) return 'uncertain';
    await lockedProof(tx,request,config,true,true);
    const result = await config.target.deploy(operation);
    await tx.unsafe(`update bp_release_effects set state='Uncertain',receipt=$4::text::jsonb,updated_at=now()
      where project_id=$1 and run_id=$2 and proposal_id=$3`, [request.projectId,request.runId,binding.proposalId,result.status === 'confirmed' ? JSON.stringify(result.receipt) : null]);
    if (shared) {
      if (result.status === 'confirmed') await recordSharedOperationObservation(tx,shared.id,shared.bindingDigest,{state:'Confirmed',receipt:result.receipt});
      else await recordSharedOperationObservation(tx,shared.id,shared.bindingDigest,{state:result.status === 'stale' || result.status === 'busy' ? 'Absent' : 'Uncertain'});
    }
    return result.status;
  });
}
async function verifyAndFinish(module: ProductModule, request: PhaseRequest, config: Config): Promise<PhaseOutcome> {
  return module.database.begin(async tx => {
    const { binding,operation } = await lockedProof(tx, request, config, true);
    const effect = await effectForUpdate(tx, request, binding.proposalId, binding.operationId);
    if (!effect?.receipt) return held('The staging receipt is not confirmed; reconcile the release before continuing.');
    await requireTargetBinding(tx, request, binding.proposalId, config);
    const verified = effect.state === 'Confirmed' && effect.verification ? effect.verification : await config.target.verify(effect.receipt);
    if (verified.status !== 'verified') return held('The staging receipt is recorded, but post-deployment verification is not confirmed.');
    if (effect.state !== 'Confirmed') await tx.unsafe(`update bp_release_effects set state='Confirmed',verification=$4::text::jsonb,updated_at=now()
      where project_id=$1 and run_id=$2 and proposal_id=$3`, [request.projectId,request.runId,binding.proposalId,JSON.stringify(verified)]);
    const shared = await sharedDeployment(tx,request,operation);
    if (shared && shared.state !== 'Verified') {
      await recordSharedOperationObservation(tx,shared.id,shared.bindingDigest,
        { state:'Verified',receipt:effect.receipt,verification:verified as Record<string,JsonValue> });
    }
    const phase = await resolvePhaseActivity(tx, request);
    const output = await savePhaseOutput(tx, request, 'deployment-evidence', { candidateRevision: binding.candidateRevision,
      target: binding.target, receipt: effect.receipt.receiptId, verified: true });
    const result: ActionResult = { projectId: request.projectId, runId: request.runId, occurrenceId: phase.occurrenceId,
      assignmentId: phase.assignmentId, actionId: phase.actionId, attempt: phase.attempt, runRevision: phase.runRevision,
      status: 'succeeded', outputs: [{ type: 'deployment-evidence', revisionId: output.revisionId }], evidence: { result: output.revisionId } };
    await recordPhaseResult(tx, request, result, module);
    return await applyPhaseResult(tx, request, result) as PhaseOutcome;
  });
}

async function staleReleaseOutcome(module: ProductModule, request: PhaseRequest, config: Config): Promise<PhaseOutcome> {
  return module.database.begin(async tx => {
    const { binding } = await lockedProof(tx,request,config,true);
    const phase = await resolvePhaseActivity(tx,request);
    if (!phase.plan.workflow.transitions.some(transition =>
      transition.from === request.phase && transition.when.status === 'failed' && transition.when.decision === 'rework-release')) {
      return held('Staging changed after approval. Prepare and approve a candidate for the current staging state.');
    }
    const result: ActionResult = { projectId:request.projectId,runId:request.runId,occurrenceId:phase.occurrenceId,
      assignmentId:phase.assignmentId,actionId:phase.actionId,attempt:phase.attempt,runRevision:phase.runRevision,
      status:'failed',outputs:[],evidence:{ result:binding.qaEvidenceRevision },
      reason:'Staging changed after approval. Rework and verify a candidate for the current staging state.' };
    await recordPhaseResult(tx,request,result,module);
    return applyPhaseResult(tx,request,result) as Promise<PhaseOutcome>;
  });
}

/** Reserve and commit the operation key before sending any staging effect. */
export async function executeReleaseDeployment(module: ProductModule, request: PhaseRequest): Promise<PhaseOutcome> {
  const config = stagingConfig();
  if (!config) return held('The disposable staging target is not configured.');
  try {
    const destination = await module.database.begin(tx => reserveDeploymentDestination(tx,request,config));
    if (destination?.kind === 'coordination-wait' || destination?.kind === 'uncertain') return destination;
    const claim = await noticeOnGateRefusal(module.database, request, () => module.database.begin(tx => claimPhaseActivity(tx, request)));
    if (claim.status === 'completed') return claim.outcome as PhaseOutcome;
    if (claim.status !== 'claimed') return held('The deployment was already started; reconcile it before continuing.');
    const reservation = await reserve(module, request, config);
    if (!reservation.dispatch) return held('The deployment has a prior operation; reconcile it before continuing.');
    const sent = await dispatch(module, request, config);
    if (sent === 'busy') return held('The shared staging environment is waiting for verification of another release.');
    if (sent === 'stale') return await staleReleaseOutcome(module,request,config);
    if (sent !== 'confirmed') return held('The staging effect was not confirmed; reconcile it before continuing.');
    return await verifyAndFinish(module, request, config);
  } catch (error) {
    if (error instanceof ProductError && error.code === 'release_retirement_required') return held(error.message);
    return held('The approved deployment could not be confirmed; reconcile it before continuing.');
  }
}

/** A lost response is resolved by operation ID before any repeat dispatch. */
export async function reconcileReleaseDeployment(module: ProductModule, request: PhaseRequest): Promise<PhaseOutcome> {
  const config = stagingConfig();
  if (!config) return held('The disposable staging target is not configured.');
  try {
    const destination = await module.database.begin(tx => reserveDeploymentDestination(tx,request,config,true));
    if (destination?.kind === 'coordination-wait' || destination?.kind === 'uncertain') return destination;
    const lookup = await module.database.begin(async tx => {
      const { binding, operation } = await lockedProof(tx, request, config, true);
      let effect = await effectForUpdate(tx, request, binding.proposalId, binding.operationId);
      if (!effect) {
        await tx.unsafe(`insert into bp_release_effects(project_id,run_id,proposal_id,operation_key,state) values($1,$2,$3,$4,'Dispatching')`, [request.projectId,request.runId,binding.proposalId,binding.operationId]);
        await requireTargetBinding(tx, request, binding.proposalId, config, true);
        return 'dispatch' as const;
      }
      await requireTargetBinding(tx, request, binding.proposalId, config);
      if (effect.receipt) return 'verify' as const;
      const found = await config.target.lookup(operation);
      if (found.status === 'uncertain') return 'uncertain' as const;
      if (found.status === 'confirmed') {
        const shared = await sharedDeployment(tx,request,operation);
        if (shared && shared.state !== 'Confirmed' && shared.state !== 'Verified') {
          await recordSharedOperationObservation(tx,shared.id,shared.bindingDigest,{state:'Confirmed',receipt:found.receipt});
        }
        await tx.unsafe(`update bp_release_effects set state='Uncertain',receipt=$4::text::jsonb,updated_at=now() where project_id=$1 and run_id=$2 and proposal_id=$3`, [request.projectId,request.runId,binding.proposalId,JSON.stringify(found.receipt)]);
        return 'verify' as const;
      }
      await tx.unsafe("update bp_release_effects set state='Dispatching',updated_at=now() where project_id=$1 and run_id=$2 and proposal_id=$3", [request.projectId,request.runId,binding.proposalId]);
      return 'dispatch' as const;
    });
    if (lookup === 'uncertain') return held('The staging effect is still uncertain; reconcile it before continuing.');
    if (lookup === 'dispatch') {
      const sent = await dispatch(module, request, config);
      if (sent === 'busy') return held('The shared staging environment is waiting for verification of another release.');
      if (sent === 'stale') return await staleReleaseOutcome(module,request,config);
      if (sent !== 'confirmed') return held('The staging effect was not confirmed; reconcile it before continuing.');
    }
    return await verifyAndFinish(module, request, config);
  } catch (error) {
    if (error instanceof ProductError && error.code === 'release_retirement_required') return held(error.message);
    return held('The approved deployment could not be reconciled.');
  }
}
