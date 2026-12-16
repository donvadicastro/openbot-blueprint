import { ProductError, requireOperational, requireProject, type ProductActor, type ProductQuery } from './access.js';

type RetirementBinding = {
  kind: 'git' | 'deployment'; resourceId: string; expectedState: string; previous: string; candidate: string;
};
const commit = (value: unknown) => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const bounded = (value: unknown, max: number): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= max && !value.includes('\0');

export async function authorizeOutcomeRetirement(tx: ProductQuery, actor: ProductActor, projectId: string, runId: string,
  input: RetirementBinding & { reason: string }) {
  if (!input || !['git','deployment'].includes(input.kind) || !bounded(input.resourceId,300) ||
      !bounded(input.expectedState,200) || !commit(input.previous) || !commit(input.candidate) ||
      input.previous === input.candidate || !bounded(input.reason,2000)) {
    throw new ProductError(422,'invalid_outcome_retirement','Identify the resource, previous outcome and exact replacement, and explain the authorized change.');
  }
  requireOperational(await requireProject(tx,actor,projectId,'approve'));
  const [run] = await tx.unsafe(`select r.id from bp_workflow_runs r
    join bp_work_items w on (w.project_id,w.id)=(r.project_id,r.work_item_id)
    join channel_memberships m on m.channel_id=w.native_channel_id and m.user_id=$3
    join channels c on c.id=w.native_channel_id and c.deleted_at is null
    where (r.project_id,r.id)=($1,$2) and r.state='Running'
      and exists(select 1 from (
        select g.candidate_revision_id from bp_git_replacement_checks g
        join bp_phase_occurrences o on (o.project_id,o.run_id,o.id)=(g.project_id,g.run_id,g.occurrence_id)
        where $5='git' and r.current_phase='integrate'
          and (g.project_id,g.run_id,g.resource_identity,g.previous_candidate,g.replacement_candidate)=($1,$2,$6,$7,$4)
          and g.previous_candidate=$8 and o.occurrence=(select max(occurrence) from bp_phase_occurrences where project_id=$1 and run_id=$2)
        union all
        select p.candidate_revision_id from bp_release_coordination s join bp_release_proposals p
          on (p.project_id,p.run_id,p.id)=(s.project_id,s.run_id,s.proposal_id)
        where $5='deployment' and r.current_phase in ('prepare-release','deploy') and s.retirement_required
          and (s.project_id,s.run_id,s.resource_identity,s.previous_candidate,s.expected_generation::text,p.evidence->>'candidateCommit')=($1,$2,$6,$7,$8,$4)
          and p.id=(select id from bp_release_proposals where project_id=$1 and run_id=$2 order by created_at desc,id desc limit 1)
        ) checked join bp_artifact_revisions ar on ar.project_id=$1 and ar.id=checked.candidate_revision_id
        join bp_artifacts a on (a.project_id,a.id)=(ar.project_id,ar.artifact_id)
        where a.type_key='candidate' and a.status='supplied'
          and ar.payload->>'revision'=$4 and (a.allowed_user_ids is null or $3=any(a.allowed_user_ids)))
    for share of r,w,m,c`,[projectId,runId,actor.id,input.candidate,input.kind,input.resourceId,input.previous,input.expectedState]);
  if (!run) throw new ProductError(404,'work_item_not_found','The candidate and its workflow are unavailable.');
  await tx.unsafe(`insert into bp_outcome_retirements(project_id,run_id,resource_kind,resource_identity,expected_state,previous_candidate,replacement_candidate,reason,authorized_by)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9) on conflict do nothing`,
  [projectId,runId,input.kind,input.resourceId,input.expectedState,input.previous,input.candidate,input.reason.trim(),actor.id]);
  return { recorded:true };
}

export async function hasOutcomeRetirement(tx: ProductQuery, projectId: string, runId: string, input: RetirementBinding) {
  const [row] = await tx.unsafe(`
    select e.authorized_by from bp_outcome_retirements e
    join bp_workflow_runs r on (r.project_id,r.id)=(e.project_id,e.run_id)
    join bp_work_items w on (w.project_id,w.id)=(r.project_id,r.work_item_id)
    join bp_memberships m on m.project_id=e.project_id and m.user_id=e.authorized_by
    join channel_memberships cm on cm.channel_id=w.native_channel_id and cm.user_id=e.authorized_by
    join channels c on c.id=w.native_channel_id and c.deleted_at is null
    where (e.project_id,e.run_id,e.resource_kind,e.resource_identity,e.expected_state,e.previous_candidate,e.replacement_candidate)=($1,$2,$3,$4,$5,$6,$7)
      and 'read'=any(m.permissions) and 'approve'=any(m.permissions)
    for share of e,m,cm,c`,[projectId,runId,input.kind,input.resourceId,input.expectedState,input.previous,input.candidate]);
  return Boolean(row);
}
