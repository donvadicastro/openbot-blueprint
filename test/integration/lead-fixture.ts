import { saveWorkflowSelection as saveSigned } from '/app/server/src/product/workflow-routing.ts';

type Query = { unsafe: <T = any>(sql: string, params?: unknown[]) => Promise<T[]> };

/** The project's Team Lead identity, as a signed Lead run would present it. */
export async function leadAuthorship(database: Query, projectId: string, runId = 'fixture-lead-run') {
  const [lead] = await database.unsafe<{ assignmentId: string; botId: string }>(`select a.id as "assignmentId",a.native_bot_id as "botId"
    from bp_assignments a join bp_projects p on p.id=a.project_id
    join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
    where a.project_id=$1 and a.role_key=b.definition#>>'{business,teamLeadRole}'`, [projectId]);
  if (!lead) throw Error(`Fixture project ${projectId} has no Team Lead assignment`);
  return { ...lead, runId };
}

/** Fixture-only: add the signed Team Lead authorship that every prepared plan now requires. */
export function leadSelection(database: Query) {
  return async (module: any, actor: any, projectId: string, input: any, key: string, schema: unknown, authorize?: any) =>
    saveSigned(module, actor, projectId, input.lead ? input : { ...input, lead: await leadAuthorship(database, projectId) }, key, schema, authorize);
}

/** Fixture-only: cover a run inserted directly with the migrated legacy request that pre-feature runs receive. */
export async function legacyRequest(database: Query, projectId: string, runId: string) {
  await database.unsafe(`insert into bp_lead_requests(project_id,id,work_item_id,run_id,lead_assignment_id,lead_bot_id,lead_run_id,trigger_kind,trigger_ref,
      requested_by,assignee_assignment_id,action_key,outcome,reason,request_digest,state)
    select r.project_id,'legacy:'||r.id,r.work_item_id,r.id,lead.id,lead.native_bot_id,'legacy','legacy','run:'||r.id,w.requested_by,o.assignment_id,o.action_key,
      'Fixture run','Fixture run started directly',repeat('a',64),'Started'
    from bp_workflow_runs r join bp_work_items w on w.project_id=r.project_id and w.id=r.work_item_id
    join bp_projects p on p.id=r.project_id
    join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
    join bp_assignments lead on lead.project_id=r.project_id and lead.role_key=b.definition#>>'{business,teamLeadRole}'
    join bp_phase_occurrences o on o.project_id=r.project_id and o.run_id=r.id
    where r.project_id=$1 and r.id=$2 order by o.occurrence limit 1 on conflict do nothing`, [projectId, runId]);
}
