import { ProductError, requireOperational, requireProject, type ProductActor, type ProductQuery } from './access.js';
import { holdCoordinatedStep } from './shared-coordination.js';
import { resolvePhaseActivity, type PhaseRequest } from './phase-activity.js';

type DependencyInput = { threadId: string; resultType: string; revisionId?: string };
const validKey = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(value);
const unavailable = () => new ProductError(404,'dependency_unavailable','The dependent step or prerequisite thread is unavailable.');

export async function declareWorkDependency(tx: ProductQuery, actor: ProductActor, projectId: string, runId: string, input: DependencyInput) {
  if (!input || !validKey(input.threadId) || !validKey(input.resultType) ||
      (input.revisionId !== undefined && !validKey(input.revisionId))) throw new ProductError(422,'invalid_dependency','Choose a prerequisite thread and result.');
  const project = await requireProject(tx,actor,projectId,'work');
  requireOperational(project);
  await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))',[`work-dependencies:${projectId}`]);
  const [row] = await tx.unsafe<{ threadId: string; occurrenceId: string; attempt: number; actionId: string }>(`
    select own.thread_id as "threadId",o.id as "occurrenceId",a.attempt,o.action_key as "actionId"
    from bp_workflow_runs r
    join bp_work_items w on (w.project_id,w.id)=(r.project_id,r.work_item_id)
    join bp_team_lead_thread_work own on (own.project_id,own.work_item_id)=(w.project_id,w.id)
    join bp_team_lead_threads source on source.project_id=r.project_id and source.id=$4
    join bp_team_lead_thread_work other on (other.project_id,other.thread_id)=(source.project_id,source.id)
    join channel_memberships member on member.channel_id=w.native_channel_id and member.user_id=$3
    join channel_memberships source_member on source_member.channel_id=source.channel_id and source_member.user_id=$3
    join channels c on c.id=w.native_channel_id and c.deleted_at is null
    join channels source_channel on source_channel.id=source.channel_id and source_channel.deleted_at is null
    join bp_phase_occurrences o on (o.project_id,o.run_id,o.phase_key)=(r.project_id,r.id,r.current_phase)
    join bp_action_attempts a on (a.project_id,a.run_id,a.occurrence_id)=(o.project_id,o.run_id,o.id)
    where r.project_id=$1 and r.id=$2 and w.requested_by=$3 and r.state='Pending' and a.state='Pending'
      and o.occurrence=(select max(current.occurrence) from bp_phase_occurrences current where (current.project_id,current.run_id)=(r.project_id,r.id))
      and a.attempt=(select max(current.attempt) from bp_action_attempts current
        where (current.project_id,current.run_id,current.occurrence_id)=(a.project_id,a.run_id,a.occurrence_id))
    for update of r for share of w,own,o,a,source,other,member,source_member,c,source_channel`,[projectId,runId,actor.id,input.threadId]);
  if (!row) throw unavailable();
  const [kind] = await tx.unsafe(`select 1 from bp_blueprint_versions b join bp_projects p
    on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version)
    cross join lateral jsonb_array_elements(b.definition#>'{business,actions}') action
    cross join lateral jsonb_array_elements(b.definition#>'{business,artifactTypes}') artifact
    where p.id=$1 and action->>'id'=$2 and artifact->>'id'=$3 and (artifact->>'owner'=action->>'role'
      or (artifact->'consumers') ? (action->>'role') or (artifact->'producers') ? (action->>'role'))`,
  [projectId,row.actionId,input.resultType]);
  if (!kind) throw unavailable();
  const [cycle] = await tx.unsafe(`with recursive reach(thread_id) as (
    values($2::text)
    union
    select d.prerequisite_thread_id
    from reach n join bp_team_lead_thread_work w on w.project_id=$1 and w.thread_id=n.thread_id
    join bp_workflow_runs r on (r.project_id,r.work_item_id)=(w.project_id,w.work_item_id) and r.state in ('Pending','Running')
    join bp_work_dependencies d on (d.project_id,d.run_id)=(r.project_id,r.id)
    where d.resolved_revision_id is null and d.cancelled_at is null
  ) select 1 from reach where thread_id=$3`,[projectId,input.threadId,row.threadId]);
  if (cycle) {
    await tx.unsafe(`insert into bp_dependency_cycles(project_id,run_id,occurrence_id,attempt,prerequisite_thread_id)
      values($1,$2,$3,$4,$5) on conflict do nothing`,[projectId,runId,row.occurrenceId,row.attempt,input.threadId]);
    return { recorded:false as const,code:'dependency_cycle',error:'This dependency would create a cycle. Choose which request can proceed first.' };
  }
  const [pin] = await tx.unsafe<{ revisionId: string | null }>(`insert into bp_work_dependencies
    (project_id,run_id,occurrence_id,attempt,prerequisite_thread_id,result_type,required_revision_id)
    values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing returning required_revision_id as "revisionId"`,
  [projectId,runId,row.occurrenceId,row.attempt,input.threadId,input.resultType,input.revisionId ?? null]);
  if (!pin) {
    const [existing] = await tx.unsafe<{ revisionId: string | null }>(`select required_revision_id as "revisionId" from bp_work_dependencies
      where (project_id,run_id,occurrence_id,attempt,prerequisite_thread_id,result_type)=($1,$2,$3,$4,$5,$6)`,
    [projectId,runId,row.occurrenceId,row.attempt,input.threadId,input.resultType]);
    if (!existing || existing.revisionId !== (input.revisionId ?? null)) throw new ProductError(409,'dependency_conflict','The prerequisite has a different result binding.');
  }
  await refreshWorkDependencies(tx,projectId);
  return { recorded:true as const };
}

export async function cancelWorkDependency(tx: ProductQuery, actor: ProductActor, projectId: string, runId: string, threadId: string,resultType: string) {
  const project = await requireProject(tx,actor,projectId,'work');
  requireOperational(project);
  await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))',[`work-dependencies:${projectId}`]);
  const [cancelled] = await tx.unsafe(`update bp_work_dependencies d set cancelled_at=now(),cancelled_by=$3
    where d.project_id=$1 and d.run_id=$2 and d.prerequisite_thread_id=$4 and d.result_type=$5
      and d.resolved_revision_id is null and d.cancelled_at is null
      and exists(select 1 from bp_workflow_runs r join bp_work_items w on (w.project_id,w.id)=(r.project_id,r.work_item_id)
        join channel_memberships cm on cm.channel_id=w.native_channel_id and cm.user_id=$3
        join channels c on c.id=w.native_channel_id and c.deleted_at is null
        where (r.project_id,r.id)=(d.project_id,d.run_id) and w.requested_by=$3 and r.state in ('Pending','Running'))
    returning d.prerequisite_thread_id`,[projectId,runId,actor.id,threadId,resultType]);
  if (!cancelled) throw unavailable();
  await tx.unsafe(`update bp_dependency_cycles issue set resolved_at=now()
    where issue.project_id=$1 and issue.prerequisite_thread_id=(select work.thread_id from bp_team_lead_thread_work work
      join bp_workflow_runs r on (r.project_id,r.work_item_id)=(work.project_id,work.work_item_id)
      where r.project_id=$1 and r.id=$2) and issue.resolved_at is null`,[projectId,runId]);
  await refreshWorkDependencies(tx,projectId);
  return { cancelled:true };
}

/** Pin only an accepted result that the dependent requester can still read. */
export async function refreshWorkDependencies(tx: ProductQuery, projectId?: string) {
  await tx.unsafe(`
    with candidates as (
      select d.project_id,d.run_id,d.occurrence_id,d.attempt,d.prerequisite_thread_id,d.result_type,latest.revision_id
      from bp_work_dependencies d
      join bp_workflow_runs target on (target.project_id,target.id)=(d.project_id,d.run_id)
      join bp_work_items target_work on (target_work.project_id,target_work.id)=(target.project_id,target.work_item_id)
      join bp_team_lead_thread_work src on (src.project_id,src.thread_id)=(d.project_id,d.prerequisite_thread_id)
      join bp_work_items source_work on (source_work.project_id,source_work.id)=(src.project_id,src.work_item_id)
      join channel_memberships cm on cm.channel_id=source_work.native_channel_id and cm.user_id=target_work.requested_by
      join channels c on c.id=source_work.native_channel_id and c.deleted_at is null
      join lateral (
        select ar.id as revision_id
        from bp_workflow_runs source
        join bp_phase_results pr on (pr.project_id,pr.run_id)=(source.project_id,source.id)
        cross join lateral jsonb_array_elements(pr.result->'outputs') out
        join bp_artifact_revisions ar on ar.project_id=source.project_id and ar.id=out->>'revisionId'
        join bp_artifacts a on (a.project_id,a.id)=(ar.project_id,ar.artifact_id)
        where (source.project_id,source.work_item_id)=(src.project_id,src.work_item_id) and source.state='Completed'
          and pr.result->>'status'='succeeded' and out->>'type'=d.result_type and a.type_key=d.result_type and a.status='supplied'
          and (d.required_revision_id is null or ar.id=d.required_revision_id)
          and (a.allowed_user_ids is null or target_work.requested_by=any(a.allowed_user_ids))
        order by ar.created_at desc,ar.id desc limit 1
      ) latest on true
      where d.resolved_revision_id is null and d.cancelled_at is null and ($1::text is null or d.project_id=$1)
      limit 50 for update of d skip locked
    )
    update bp_work_dependencies d set resolved_revision_id=c.revision_id from candidates c
    where (d.project_id,d.run_id,d.occurrence_id,d.attempt,d.prerequisite_thread_id,d.result_type)=
      (c.project_id,c.run_id,c.occurrence_id,c.attempt,c.prerequisite_thread_id,c.result_type)`,[projectId ?? null]);
  await tx.unsafe(`
    with resolved as (
      update bp_coordination_holds h set resolved_at=now(),resolution='The prerequisite has been resolved.'
      where h.kind='dependency' and h.resolved_at is null and ($1::text is null or h.project_id=$1)
        and exists (select 1 from bp_work_dependencies d where
          (d.project_id,d.run_id,d.occurrence_id,d.attempt)=(h.project_id,h.run_id,h.occurrence_id,h.attempt))
        and not exists (select 1 from bp_work_dependencies d where
          (d.project_id,d.run_id,d.occurrence_id,d.attempt)=(h.project_id,h.run_id,h.occurrence_id,h.attempt)
          and d.resolved_revision_id is null and d.cancelled_at is null)
      returning project_id,run_id,id
    ) insert into bp_coordination_resume_intents(project_id,run_id,hold_id)
      select project_id,run_id,id from resolved on conflict do nothing`,[projectId ?? null]);
}

export async function checkWorkDependencies(tx: ProductQuery, request: PhaseRequest) {
  const [waiting] = await tx.unsafe(`select 1 from bp_work_dependencies d
    join bp_phase_occurrences o on (o.project_id,o.run_id,o.id)=(d.project_id,d.run_id,d.occurrence_id)
    where d.project_id=$1 and d.run_id=$2 and o.phase_key=$3 and o.occurrence=$4 and o.operation_key=$5
      and d.resolved_revision_id is null and d.cancelled_at is null and d.attempt=(select max(a.attempt) from bp_action_attempts a
        where (a.project_id,a.run_id,a.occurrence_id)=(d.project_id,d.run_id,d.occurrence_id))
    limit 1`,[request.projectId,request.runId,request.phase,request.occurrence,request.operationKey]);
  if (!waiting) return;
  return holdCoordinatedStep(tx,request,{ kind:'dependency',reason:'This step is waiting for a prerequisite thread result.',
    nextAction:'The step will resume when the required result is available.' });
}
