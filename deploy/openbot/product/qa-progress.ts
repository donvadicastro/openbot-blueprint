import { createHash } from 'node:crypto';
import { ProductError, type ProductQuery } from './access.js';
import { contentDigest, type JsonValue } from './store.js';
import { resolvePhaseActivity, type PhaseRequest } from './phase-activity.js';
import { requireQaOutput } from './swe-qa.js';

type Status = 'queued' | 'running' | 'passed' | 'failed' | 'blocked' | 'not-run';
type Progress = { planRevision?: string; scenarioId: string; status: Status; observed?: string; reason?: string; evidenceId?: string };
const final = new Set<Status>(['passed', 'failed', 'blocked', 'not-run']);

/** Validate one monotonic, idempotent scenario transition. */
export function nextQaScenarioStatus(previous: Status | undefined, next: Status) {
  if (!['queued','running','passed','failed','blocked','not-run'].includes(next)) return false;
  if (!previous) return next === 'queued';
  if (previous === next) return true;
  if (final.has(previous)) return false;
  return previous === 'queued' ? ['running','blocked','not-run'].includes(next) : final.has(next);
}

/** The server, not the bot, determines the project, phase, candidate and assignment. */
export async function recordQaProgress(tx: ProductQuery, request: PhaseRequest, input: Progress) {
  // Fixed sentences only, so the specialist can correct the exact field without any model text being echoed
  const invalid = (message = 'Provide a valid scenario update for the current test plan.') => new ProductError(422, 'invalid_qa_progress', message);
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['planRevision','scenarioId','status','observed','reason','evidenceId'].includes(key)) ||
      (input.planRevision !== undefined && (typeof input.planRevision !== 'string' || !input.planRevision || input.planRevision.length > 200)) ||
      typeof input.scenarioId !== 'string' || !input.scenarioId.trim() || input.scenarioId.length > 200 ||
      typeof input.status !== 'string' || !['queued','running','passed','failed','blocked','not-run'].includes(input.status) ||
      [input.observed,input.reason,input.evidenceId].some(value => value !== undefined && (typeof value !== 'string' || !value.trim() || value.length > 4000)) ||
      (typeof input.evidenceId === 'string' && input.evidenceId.length > 200)) throw invalid();
  await tx.unsafe('select id from bp_workflow_runs where project_id=$1 and id=$2 for update', [request.projectId, request.runId]);
  const phase = await resolvePhaseActivity(tx, request);
  const [receipt] = await tx.unsafe<{ state: string; digest: string }>(`select state,request_digest as digest from bp_phase_activity_receipts
    where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=$4 for update`, [request.projectId,request.runId,phase.occurrenceId,phase.attempt]);
  if (phase.definition.projectType !== 'software-development' || !phase.action.outputTypes.includes('qa-evidence') ||
      !receipt || receipt.state !== 'Running' || receipt.digest !== contentDigest(request as unknown as JsonValue)) throw invalid();
  const candidate = phase.inputRevisions.find(item => item.type === 'candidate');
  const planId = createHash('sha256').update(JSON.stringify([request.projectId,request.runId,phase.occurrenceId,'test-plan'])).digest('hex');
  const [plan] = await tx.unsafe<{ id: string; digest: string; payload: Record<string, JsonValue> }>(`select r.id,r.digest,r.payload from bp_artifacts a
    join bp_artifact_revisions r on r.project_id=a.project_id and r.artifact_id=a.id
    where a.project_id=$1 and a.id=$2 and ($3::text is null or r.id=$3) and a.status='supplied' and (a.allowed_user_ids is null or $4=any(a.allowed_user_ids))
      and not exists (select 1 from bp_artifact_revisions newer where newer.project_id=r.project_id and newer.artifact_id=r.artifact_id
        and (newer.created_at,newer.id)>(r.created_at,r.id)) for share of a,r`,
  [request.projectId,planId,input.planRevision ?? null,phase.actorId]);
  if (!candidate || !plan || contentDigest(plan.payload) !== plan.digest || plan.payload.candidateRevision !== candidate.revisionId ||
      !Array.isArray(plan.payload.scenarios)) throw invalid('Save the test plan first and use its server-bound revision.');
  if (!plan.payload.scenarios.some(item => !!item && typeof item === 'object' && !Array.isArray(item) && item.id === input.scenarioId)) throw invalid('scenarioId must be exactly one of the scenario ids in the saved test plan.');
  await requireQaOutput(tx, request, phase, 'test-plan', plan.payload);
  if (input.status !== 'queued') {
    const [queued] = await tx.unsafe<{ count: number }>(`select count(*)::int as count from bp_qa_scenario_events
      where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=$4 and plan_revision=$5 and status='queued'`,
    [request.projectId,request.runId,phase.occurrenceId,phase.attempt,plan.id]);
    if (queued?.count !== plan.payload.scenarios.length) throw new ProductError(409, 'qa_progress_incomplete', 'Queue every planned scenario before recording execution.');
  }
  if (input.status === 'passed' || input.status === 'failed') {
    if (!input.observed || !input.evidenceId || input.reason !== undefined) throw invalid('A passed or failed update needs observed and evidenceId, and no reason.');
    const [candidateRecord] = await tx.unsafe<{ payload: Record<string, JsonValue>; digest: string }>(`select r.payload,r.digest from bp_artifacts a
      join bp_artifact_revisions r on r.project_id=a.project_id and r.artifact_id=a.id
      where a.project_id=$1 and a.type_key='candidate' and a.status='supplied' and r.id=$2
        and (a.allowed_user_ids is null or $3=any(a.allowed_user_ids)) for share of a,r`, [request.projectId,candidate.revisionId,phase.actorId]);
    const [evidence] = await tx.unsafe<{ exitCode: number; stdout: string; stderr: string; digest: string; qaRevision: string | null }>(`select exit_code as "exitCode",stdout,stderr,digest,qa_revision as "qaRevision" from bp_phase_workspace_evidence
      where project_id=$1 and run_id=$2 and occurrence_id=$3 and tool_key='test-runner' and evidence_id=$4 for share`,
    [request.projectId,request.runId,phase.occurrenceId,input.evidenceId]);
    if (!evidence) throw invalid('evidenceId must be the evidenceId returned by this phase\u2019s test-runner command.');
    if (!candidateRecord || contentDigest(candidateRecord.payload) !== candidateRecord.digest || typeof candidateRecord.payload.revision !== 'string' || !/^[a-f0-9]{40,64}$/.test(candidateRecord.payload.revision) ||
        evidence.qaRevision !== candidateRecord.payload.revision ||
        evidence.digest !== contentDigest({ exitCode: evidence.exitCode, stdout: evidence.stdout, stderr: evidence.stderr, qaRevision: evidence.qaRevision })) throw invalid('The evidence does not belong to the assigned candidate.');
    if (!(evidence.stdout + '\n' + evidence.stderr).includes(input.observed)) throw invalid('observed must be text copied exactly from the test-runner stdout or stderr, not a paraphrase.');
  } else if (input.status === 'blocked' || input.status === 'not-run') {
    if (!input.reason || input.observed !== undefined || input.evidenceId !== undefined) throw invalid('A blocked or not-run update needs a reason and nothing else.');
  } else if (input.observed !== undefined || input.reason !== undefined || input.evidenceId !== undefined) throw invalid('A queued or running update takes only scenarioId and status.');
  const [previous] = await tx.unsafe<{ sequence: number; status: Status; planRevision: string; candidateRevision: string; observed: string | null; reason: string | null; evidenceId: string | null }>(`
    select sequence,status,plan_revision as "planRevision",candidate_revision as "candidateRevision",observed,reason,evidence_id as "evidenceId"
    from bp_qa_scenario_events where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=$4 and scenario_id=$5
    order by sequence desc limit 1 for share`, [request.projectId,request.runId,phase.occurrenceId,phase.attempt,input.scenarioId]);
  if (!nextQaScenarioStatus(previous?.status, input.status)) throw invalid('That status change is not allowed from the scenario\u2019s current status; mark it running before recording its result.');
  if (previous && (previous.planRevision !== plan.id || previous.candidateRevision !== candidate.revisionId)) throw invalid();
  if (previous?.status === input.status) {
    if (previous.observed !== (input.observed ?? null) || previous.reason !== (input.reason ?? null) || previous.evidenceId !== (input.evidenceId ?? null)) throw new ProductError(409, 'qa_progress_conflict', 'This scenario update was already recorded with different details.');
    return { scenarioId: input.scenarioId, status: input.status, sequence: previous.sequence };
  }
  const sequence = (previous?.sequence ?? 0) + 1;
  await tx.unsafe(`insert into bp_qa_scenario_events(project_id,run_id,occurrence_id,attempt,scenario_id,sequence,plan_revision,candidate_revision,status,observed,reason,evidence_id)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`, [request.projectId,request.runId,phase.occurrenceId,phase.attempt,input.scenarioId,sequence,plan.id,candidate.revisionId,input.status,input.observed ?? null,input.reason ?? null,input.evidenceId ?? null]);
  return { scenarioId: input.scenarioId, status: input.status, sequence };
}
