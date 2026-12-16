import type { PhaseRequest, resolvePhaseActivity } from './phase-activity.js';

import { ProductError, type ProductQuery } from "./access.js";
import { contentDigest, roleMayReadArtifact, type JsonValue } from "./store.js";
import type { BusinessAction, BusinessContract } from "./contract/types.js";

/** Pin authorized initial inputs or prior outputs from the same workflow run. */
export async function resolveWorkflowInputs(tx: ProductQuery, projectId: string, runId: string | null,
  actorId: string, business: BusinessContract, roleId: string, action: BusinessAction) {
  const inputs: { type: string; revisionId: string }[] = [];
  for (const typeKey of action.inputTypes) {
    const type = business.artifactTypes.find(item => item.id === typeKey);
    if (!roleMayReadArtifact(type, roleId)) throw new ProductError(403, 'input_denied', 'The specialist cannot read a required input.');
    const initial = [...business.initialization.requiredArtifacts, ...business.initialization.recommendedArtifacts].includes(typeKey);
    const [revision] = await tx.unsafe<{ id: string; digest: string; payload: JsonValue }>(`select r.id,r.digest,r.payload from bp_artifacts a
      join bp_artifact_revisions r on r.project_id=a.project_id and r.artifact_id=a.id
      where a.project_id=$1 and a.type_key=$2 and a.status='supplied' and (a.allowed_user_ids is null or $3=any(a.allowed_user_ids))
        and not exists (select 1 from bp_artifact_revisions newer where newer.project_id=r.project_id and newer.artifact_id=r.artifact_id
          and (newer.created_at,newer.id)>(r.created_at,r.id))
        and (($4::boolean and a.id=a.type_key) or exists (select 1 from bp_phase_results pr,
          jsonb_array_elements(pr.result->'outputs') output where pr.project_id=a.project_id and pr.run_id=$5
            and output->>'type'=a.type_key and output->>'revisionId'=r.id))
      order by r.created_at desc,r.id desc limit 1 for share of a,r`, [projectId, typeKey, actorId, initial, runId]);
    if (!revision || contentDigest(revision.payload) !== revision.digest) throw new ProductError(409, 'input_unavailable', `The specialist needs an authorized ${typeKey} input.`);
    inputs.push({ type: typeKey, revisionId: revision.id });
  }
  return inputs;
}

export async function readWorkDependencyInputs(tx: ProductQuery, request: PhaseRequest, phase: Awaited<ReturnType<typeof resolvePhaseActivity>>) {
  const rows = await tx.unsafe<{ type: string; revisionId: string | null; payload: unknown }>(`
    select d.result_type as type,ar.id as "revisionId",ar.payload
    from bp_work_dependencies d
    join bp_team_lead_threads h on (h.project_id,h.id)=(d.project_id,d.prerequisite_thread_id)
    left join channel_memberships cm on cm.channel_id=h.channel_id and cm.user_id=$5
    left join channels c on c.id=h.channel_id and c.deleted_at is null
    left join bp_artifact_revisions ar0 on (ar0.project_id,ar0.id)=(d.project_id,d.resolved_revision_id)
    left join bp_artifacts a on (a.project_id,a.id)=(ar0.project_id,ar0.artifact_id)
      and a.status='supplied' and (a.allowed_user_ids is null or $5=any(a.allowed_user_ids))
    left join bp_artifact_revisions ar on (ar.project_id,ar.artifact_id,ar.id)=(a.project_id,a.id,ar0.id)
      and cm.user_id is not null and c.id is not null
    where (d.project_id,d.run_id,d.occurrence_id,d.attempt)=($1,$2,$3,$4) and d.cancelled_at is null`,
  [request.projectId,request.runId,phase.occurrenceId,phase.attempt,phase.actorId]);
  if (rows.some(row => !row.revisionId)) throw new ProductError(409,'dependency_unavailable','The prerequisite result is no longer available to this member.');
  return rows;
}
