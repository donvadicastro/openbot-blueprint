import { createHash } from "node:crypto";
import { ProductError, type ProductQuery } from "./access.js";
import { contentDigest, type JsonValue } from "./store.js";

export type LeadCoverage = { phaseKey: string; assignmentId: string; actionKey: string };
export type LeadRequestInput = {
  projectId: string; workItemId: string; runId: string; planDigest: string;
  lead: { assignmentId: string; botId: string; runId: string };
  trigger: { kind: "user-request" | "accepted-change"; ref: string };
  requestedBy: string; outcome: string; reason: string;
  /** The first entry is the assignment the request starts; later entries are phases the Lead's plan covers. */
  coverage: LeadCoverage[];
};

const invalidRequest = () => new ProductError(422, "invalid_lead_request", "The Team Lead request is incomplete.");

function bounded(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw invalidRequest();
  return value.trim();
}

/** The turn must come from this project's Team Lead bot, acting for the user who owns the work item. */
export async function requireSignedLead(tx: ProductQuery, input: { projectId: string; workItemId: string; requestedBy: string; lead: { assignmentId: string; botId: string } }) {
  const [lead] = await tx.unsafe<{ id: string }>(`select a.id from bp_assignments a
    join bp_projects p on p.id=a.project_id
    join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
    join bp_work_items w on w.project_id=a.project_id and w.id=$4 and w.requested_by=$5
    where a.project_id=$1 and a.id=$2 and a.native_bot_id=$3 and a.role_key=b.definition#>>'{business,teamLeadRole}'
    for share of a,p,b,w`, [input.projectId, input.lead.assignmentId, input.lead.botId, input.workItemId, input.requestedBy]);
  if (!lead) throw new ProductError(403, "project_permission_denied", "Only the project's Team Lead can request work.");
}

/**
 * Persist a signed Team Lead request and the phases it covers inside the caller's transaction.
 * The identity derives from the trigger and assignment, so repeating the same request returns the
 * stored one; a different request for the same identity is rejected.
 */
export async function recordLeadRequest(tx: ProductQuery, input: LeadRequestInput) {
  const outcome = bounded(input.outcome, 1000), reason = bounded(input.reason, 2000), ref = bounded(input.trigger?.ref, 200);
  for (const value of [input.projectId, input.workItemId, input.runId, input.requestedBy, input.lead?.assignmentId, input.lead?.botId, input.lead?.runId]) bounded(value, 200);
  if (!["user-request", "accepted-change"].includes(input.trigger.kind) || !Array.isArray(input.coverage) || !input.coverage.length || input.coverage.length > 200 ||
      input.coverage.some(item => !item || [item.phaseKey, item.assignmentId, item.actionKey].some(value => typeof value !== "string" || !value || value.length > 200)) ||
      new Set(input.coverage.map(item => item.phaseKey)).size !== input.coverage.length) throw invalidRequest();
  // The request must come from this project's Team Lead bot and the user who owns the work item.
  await requireSignedLead(tx, input);
  const [primary] = input.coverage;
  const id = createHash("sha256").update(JSON.stringify([input.projectId, input.trigger.kind, ref, primary.assignmentId, primary.actionKey])).digest("hex");
  const digest = contentDigest({ projectId: input.projectId, workItemId: input.workItemId, runId: input.runId, planDigest: input.planDigest,
    lead: input.lead, trigger: { kind: input.trigger.kind, ref }, requestedBy: input.requestedBy, outcome, reason, coverage: input.coverage } as unknown as JsonValue);
  const inserted = await tx.unsafe<{ id: string }>(`insert into bp_lead_requests(project_id,id,work_item_id,run_id,lead_assignment_id,lead_bot_id,lead_run_id,
      trigger_kind,trigger_ref,requested_by,assignee_assignment_id,action_key,outcome,reason,request_digest)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) on conflict do nothing returning id`,
  [input.projectId, id, input.workItemId, input.runId, input.lead.assignmentId, input.lead.botId, input.lead.runId, input.trigger.kind, ref,
    input.requestedBy, primary.assignmentId, primary.actionKey, outcome, reason, digest]);
  if (!inserted.length) {
    const [existing] = await tx.unsafe<{ id: string; digest: string }>(`select id,request_digest as digest from bp_lead_requests
      where project_id=$1 and id=$2 for share`, [input.projectId, id]);
    if (!existing || existing.digest !== digest) throw new ProductError(409, "lead_request_conflict", "A different request already exists for this trigger.");
    return { id, created: false };
  }
  for (const item of input.coverage) {
    await tx.unsafe(`insert into bp_lead_request_phases(project_id,request_id,run_id,phase_key,assignment_id,action_key)
      values($1,$2,$3,$4,$5,$6) on conflict do nothing`, [input.projectId, id, input.runId, item.phaseKey, item.assignmentId, item.actionKey]);
  }
  return { id, created: true };
}

/**
 * Admit one assignment only under a verified, visible Team Lead request. Every call rechecks current
 * authority: the project is Operational, the requester still holds read and work access and still
 * reads the channel carrying the durable notice, and the Lead bot is still the project's Lead.
 * A run that began before requests were recorded is covered by its migrated legacy request.
 */
export async function requireLeadAdmission(tx: ProductQuery, input: { projectId: string; runId: string; phaseKey: string; assignmentId: string; actionKey: string }) {
  const [admitted] = await tx.unsafe<{ id: string }>(`select lr.id from bp_lead_requests lr
    join bp_lead_request_phases cp on cp.project_id=lr.project_id and cp.request_id=lr.id
    join bp_projects p on p.id=lr.project_id
    join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
    join bp_assignments lead on lead.project_id=lr.project_id and lead.id=lr.lead_assignment_id
    join bp_memberships m on m.project_id=lr.project_id and m.user_id=lr.requested_by
    join bp_chat_notices n on n.project_id=lr.project_id and n.request_id=lr.id
    join bp_conversations c on c.project_id=n.project_id and c.native_channel_id=n.channel_id
    join channel_memberships cm on cm.channel_id=n.channel_id and cm.user_id=lr.requested_by
    join channels ch on ch.id=n.channel_id and ch.deleted_at is null
    where lr.project_id=$1 and lr.run_id=$2 and cp.run_id=$2 and cp.phase_key=$3 and cp.assignment_id=$4 and cp.action_key=$5
      and lr.trigger_kind<>'legacy' and lr.state in ('Eligible','Started') and n.state='Published'
      and p.state='Operational' and lead.role_key=b.definition#>>'{business,teamLeadRole}' and lead.native_bot_id=lr.lead_bot_id
      and 'read'=any(m.permissions) and 'work'=any(m.permissions)
    order by lr.created_at,lr.id limit 1 for share of lr,cp,p,lead,m,n,c,cm,ch`,
  [input.projectId, input.runId, input.phaseKey, input.assignmentId, input.actionKey]);
  if (admitted) return { requestId: admitted.id, legacy: false as const };
  const [legacy] = await tx.unsafe<{ id: string }>(`select lr.id from bp_lead_requests lr
    join bp_projects p on p.id=lr.project_id
    join bp_memberships m on m.project_id=lr.project_id and m.user_id=lr.requested_by
    where lr.project_id=$1 and lr.run_id=$2 and lr.trigger_kind='legacy' and lr.state='Started'
      and p.state='Operational' and 'read'=any(m.permissions) and 'work'=any(m.permissions)
    limit 1 for share of lr,p,m`, [input.projectId, input.runId]);
  if (legacy) return { requestId: legacy.id, legacy: true as const };
  throw new ProductError(409, "lead_request_required", "A visible Team Lead request is required before this work can start.");
}

/** Move a request that has produced its first attempt to Started. Other states are left alone. */
export async function markLeadRequestStarted(tx: ProductQuery, projectId: string, requestId: string) {
  await tx.unsafe("update bp_lead_requests set state='Started',updated_at=now() where project_id=$1 and id=$2 and state='Eligible'", [projectId, requestId]);
}

/** A finished run admits no further attempts under its requests. */
export async function closeLeadRequests(tx: ProductQuery, projectId: string, runId: string) {
  await tx.unsafe(`update bp_lead_requests set state='Terminal',updated_at=now()
    where project_id=$1 and run_id=$2 and state in ('Held','Eligible','Started') and trigger_kind<>'legacy'`, [projectId, runId]);
}
