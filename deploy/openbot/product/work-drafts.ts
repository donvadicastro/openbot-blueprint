import { ProductError, type ProductQuery } from './access.js';
import type { PhaseRequest } from './phase-activity.js';
import { contentDigest } from './store.js';
import { workspaceCall } from './workspace.js';

type Draft = { binding: string; baseCommit: string; sourceRevision: string; generation: number };
type DraftOwner = { workItemId: string; sourceRevision: string | null };

export async function resolveWorkDraft(tx: ProductQuery, request: PhaseRequest, prepare = false): Promise<Draft | undefined> {
  const [owner] = await tx.unsafe<DraftOwner>(`
    select r.work_item_id as "workItemId",v.source_revision as "sourceRevision" from bp_workflow_runs r
    join bp_team_lead_thread_work w on (w.project_id,w.work_item_id)=(r.project_id,r.work_item_id)
    join bp_project_vms v on v.project_id=r.project_id and v.state='Ready'
    where r.project_id=$1 and r.id=$2 for share of v`, [request.projectId,request.runId]);
  if (!owner) return;
  const invalid = () => new ProductError(409,'workspace_draft_unavailable','The isolated draft or its source revision is unavailable.');
  if (!owner.sourceRevision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(owner.sourceRevision)) throw invalid();
  const [existing] = await tx.unsafe<Draft>(`select generation,workspace_binding as binding,base_commit as "baseCommit",
    imported_source_revision as "sourceRevision" from bp_work_drafts where project_id=$1 and work_item_id=$2
    order by generation desc limit 1 for share`, [request.projectId,owner.workItemId]);
  if (existing) {
    if (existing.sourceRevision !== owner.sourceRevision) throw invalid();
    return existing;
  }
  if (!prepare) throw invalid();
  const binding = contentDigest([request.projectId,owner.workItemId,owner.sourceRevision]);
  const response = await workspaceCall('draft', { installationId: request.installationId, projectId: request.projectId,
    draft: binding, sourceRevision: owner.sourceRevision });
  if (response.status !== 'ready' || !response.baseCommit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(response.baseCommit)) throw invalid();
  const [draft] = await tx.unsafe<Draft>(`insert into bp_work_drafts(project_id,work_item_id,generation,workspace_binding,imported_source_revision,base_commit)
    values($1,$2,1,$3,$4,$5) on conflict do nothing returning generation,workspace_binding as binding,base_commit as "baseCommit",
    imported_source_revision as "sourceRevision"`, [request.projectId,owner.workItemId,binding,owner.sourceRevision,response.baseCommit]);
  return draft ?? resolveWorkDraft(tx,request);
}

/** Prepare rework in a new checkout after the authenticated workflow decision. */
export async function refreshWorkDraft(tx: ProductQuery, request: PhaseRequest, previousCandidate: string, deployedCandidate?: string) {
  const original = await resolveWorkDraft(tx,request);
  const invalid = () => new ProductError(409,'workspace_draft_unavailable','The combined draft could not be prepared.');
  if (!original || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(previousCandidate)) throw invalid();
  const [owner] = await tx.unsafe<{ id: string }>('select work_item_id as id from bp_workflow_runs where project_id=$1 and id=$2',
    [request.projectId,request.runId]);
  if (!owner) throw invalid();
  const generation = original.generation + 1;
  const binding = contentDigest([request.projectId,owner.id,original.sourceRevision,generation,previousCandidate,deployedCandidate ?? null]);
  const response = await workspaceCall('draft',{
    installationId:request.installationId,projectId:request.projectId,draft:binding,sourceRevision:original.sourceRevision,
    previousCandidate,...(deployedCandidate ? { deployedCandidate } : {}),
  });
  if (response.status !== 'ready' || !response.baseCommit || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(response.baseCommit)) throw invalid();
  await tx.unsafe(`insert into bp_work_drafts(project_id,work_item_id,generation,workspace_binding,imported_source_revision,base_commit)
    values($1,$2,$3,$4,$5,$6)`,[request.projectId,owner.id,generation,binding,original.sourceRevision,response.baseCommit]);
}
