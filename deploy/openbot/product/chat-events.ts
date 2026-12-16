import { ProductError, requireProject, type ProductActor, type ProductQuery } from './access.js';
import type { ProductModule } from './module.js';
import { linkVerifiedSource } from './canonical-chat.js';
import { readWorkItem } from './work-query.js';
import { contentDigest, roleMayReadArtifact, type JsonValue } from './store.js';

/** Build a fresh, viewer-specific state; never accept a projection from a client. */
export async function readChatProjection(module: ProductModule, actor: ProductActor, projectId: string,
  workItemId: string, runId: string, viewId: string, reportRevision?: string) {
  const project = await requireProject(module.database, actor, projectId, 'read');
  const definition = await module.definitionFor(project);
  const view = definition.business?.views.find(item => item.id === viewId);
  if (!view) throw new ProductError(404, 'chat_view_not_found', 'Chat view not found.');
  const work = await readWorkItem(module, actor, projectId, workItemId);
  const run = work.runs.find(item => item.id === runId);
  if (!run) throw new ProductError(404, 'chat_view_not_found', 'Chat view not found.');
  const allowedTypes = view.recordTypes.filter(type => roleMayReadArtifact(definition.business?.artifactTypes.find(item => item.id === type), view.role));
  const fields = [...new Set([...view.summaryFields, ...view.detailFields])];
  // Only records used or produced by this run can appear. Every referenced
  // input/output of the associated attempt must also be visible to the viewer.
  const rows = await module.database.unsafe<{ type: string; revisionId: string; digest: string; payload: Record<string, JsonValue>; stale: boolean }>(`
    select distinct a.type_key as type,r.id as "revisionId",r.digest,r.payload,
      exists(select 1 from bp_artifact_revisions newer where newer.project_id=r.project_id and newer.artifact_id=r.artifact_id
        and (newer.created_at,newer.id)>(r.created_at,r.id)) as stale
    from bp_artifacts a join bp_artifact_revisions r on (r.project_id,r.artifact_id)=(a.project_id,a.id)
    join bp_workflow_runs run on run.project_id=a.project_id and run.id=$3
    join bp_work_items w on (w.project_id,w.id)=(run.project_id,run.work_item_id) and w.id=$2
    join bp_memberships m on m.project_id=run.project_id and m.user_id=$4 and 'read'=any(m.permissions)
    join bp_conversations c on c.project_id=w.project_id and c.native_channel_id=w.native_channel_id
    join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=$4
    join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
    where a.project_id=$1 and a.type_key in (select jsonb_array_elements_text($5::text::jsonb)) and a.status='supplied'
      and ($6::text is null or r.id=$6)
      and (a.allowed_user_ids is null or $4=any(a.allowed_user_ids))
      and exists (select 1 from bp_action_attempts attempt
        left join bp_phase_results result on (result.project_id,result.run_id,result.occurrence_id,result.attempt)=(attempt.project_id,attempt.run_id,attempt.occurrence_id,attempt.attempt)
        where attempt.project_id=run.project_id and attempt.run_id=run.id
          and exists (select 1 from jsonb_array_elements(attempt.input_revisions || coalesce(result.result->'outputs','[]'::jsonb)) ref
            where ref->>'revisionId'=r.id and ref->>'type'=a.type_key)
          and not exists (select 1 from jsonb_array_elements(attempt.input_revisions || coalesce(result.result->'outputs','[]'::jsonb)) ref
            where not exists (select 1 from bp_artifact_revisions ar join bp_artifacts artifact on (artifact.project_id,artifact.id)=(ar.project_id,ar.artifact_id)
              where ar.project_id=attempt.project_id and ar.id=ref->>'revisionId' and artifact.type_key=ref->>'type' and artifact.status='supplied'
                and (artifact.allowed_user_ids is null or $4=any(artifact.allowed_user_ids))))
          and not exists (select 1 from jsonb_array_elements(attempt.input_revisions || coalesce(result.result->'outputs','[]'::jsonb)) ref
            join bp_artifact_revisions qa on qa.project_id=attempt.project_id and qa.id=ref->>'revisionId' and ref->>'type'='qa-evidence'
            cross join (values ('briefRevision','change-brief'),('planRevision','test-plan')) dependency(field,type)
            where not exists (select 1 from bp_artifact_revisions ar join bp_artifacts artifact on (artifact.project_id,artifact.id)=(ar.project_id,ar.artifact_id)
              where ar.project_id=attempt.project_id and ar.id=qa.payload->>dependency.field and artifact.type_key=dependency.type and artifact.status='supplied'
                and (artifact.allowed_user_ids is null or $4=any(artifact.allowed_user_ids)))))
    order by a.type_key,r.id limit 100`, [projectId,workItemId,runId,actor.id,JSON.stringify(allowedTypes),reportRevision ?? null]);
  const records = rows.filter(row => row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload) && contentDigest(row.payload) === row.digest).map(row => ({ type: row.type, revisionId: row.revisionId, stale: row.stale,
    fields: Object.fromEntries(fields.filter(field => Object.prototype.hasOwnProperty.call(row.payload, field)).map(field => [field, row.payload[field]])) }));
  // QA progress is filtered by candidate, brief, plan and report access in readWorkItem.
  const qaProgress = view.role === 'qa' && view.recordTypes.includes('qa-evidence') ? run.qaProgress : [];
  return { projectId, conversationId: work.conversationId, workItemId, runId, viewId,
    role: view.role, state: run.state, phase: run.currentPhase, revision: run.revision, records, qaProgress };
}

/** A whole-value JSON Patch avoids retaining data removed by authorization changes. */
export function chatStateEvent(previous: unknown | undefined, current: unknown) {
  if (previous === undefined) return { type: 'STATE_SNAPSHOT' as const, snapshot: current };
  if (JSON.stringify(previous) === JSON.stringify(current)) return undefined;
  return { type: 'STATE_DELTA' as const, delta: [{ op: 'replace' as const, path: '', value: current }] };
}

const noticeUnavailable = () => new ProductError(409, 'notice_unavailable', 'The request notice cannot be published yet.');

/**
 * Make a Team Lead request visible in chat and release it for dispatch. The notice is a product-owned
 * chat projection committed in the caller's transaction, so no connected browser is required. It goes
 * to the canonical project chat when the requester can read it, otherwise to the conversation the work
 * was requested in. The receipt is keyed by the request, so repeating this changes nothing. A request
 * whose authority has lapsed, or that has no readable channel, stays Held and nothing is dispatched.
 */
export async function publishLeadNotice(tx: ProductQuery, projectId: string, requestId: string): Promise<'published' | 'held'> {
  const [request] = await tx.unsafe<{ state: string; outcome: string; reason: string; requestedBy: string; triggerKind: string; triggerRef: string;
    assigneeRole: string; workChannelId: string }>(`select lr.state,lr.outcome,lr.reason,lr.requested_by as "requestedBy",lr.trigger_kind as "triggerKind",
      lr.trigger_ref as "triggerRef",assignee.role_key as "assigneeRole",w.native_channel_id as "workChannelId"
    from bp_lead_requests lr
    join bp_projects p on p.id=lr.project_id
    join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
    join bp_assignments lead on lead.project_id=lr.project_id and lead.id=lr.lead_assignment_id
    join bp_assignments assignee on assignee.project_id=lr.project_id and assignee.id=lr.assignee_assignment_id
    join bp_work_items w on w.project_id=lr.project_id and w.id=lr.work_item_id
    join bp_memberships m on m.project_id=lr.project_id and m.user_id=lr.requested_by
    where lr.project_id=$1 and lr.id=$2 and lr.trigger_kind<>'legacy' and lr.state in ('Held','Eligible','Started')
      and p.state='Operational' and lead.role_key=b.definition#>>'{business,teamLeadRole}' and lead.native_bot_id=lr.lead_bot_id
      and 'read'=any(m.permissions) and 'work'=any(m.permissions)
    for update of lr for share of p,b,lead,assignee,w,m`, [projectId, requestId]);
  if (!request) return 'held';
  if (request.state !== 'Held') return 'published';
  const [channel] = await tx.unsafe<{ channelId: string }>(`select c.native_channel_id as "channelId" from bp_conversations c
    join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=$2
    join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
    left join bp_project_chats pc on pc.project_id=c.project_id and pc.native_channel_id=c.native_channel_id
    where c.project_id=$1 and (pc.native_channel_id is not null or c.native_channel_id=$3)
    order by (pc.native_channel_id is not null) desc,c.native_channel_id limit 1 for share of c,cm,ch`,
  [projectId, request.requestedBy, request.workChannelId]);
  if (!channel) return 'held';
  // The conversation is already an authorized project origin; linking keeps it in scrollback.
  await linkVerifiedSource(tx, projectId, channel.channelId);
  // A monitored change is named by source type and kind only. Paths, values and payloads stay out of chat.
  const [change] = request.triggerKind === 'accepted-change' ? await tx.unsafe<{ kind: string; artifactType: string; interests: string[] }>(`select c.source_kind as kind,
      c.summary->>'artifactType' as "artifactType",
      coalesce((select array_agg(distinct m->>'interestId') from jsonb_array_elements(c.matched) m), '{}') as interests
    from bp_monitor_changes c where c.project_id=$1 and c.id=$2`, [projectId, request.triggerRef]) : [];
  if (request.triggerKind === 'accepted-change' && !change) return 'held';
  const trigger = change ? ` Triggered by a ${change.kind} change on ${change.artifactType ?? 'a project source'} that matched a declared interest.` : '';
  const text = `The Team Lead asked ${request.assigneeRole} to take this on. Outcome: ${request.outcome} Reason: ${request.reason}${trigger}`;
  const body = { kind: 'lead-request', requestId, assignee: request.assigneeRole, outcome: request.outcome, reason: request.reason,
    origin: { kind: request.triggerKind, userId: request.requestedBy, ref: request.triggerRef,
      ...(change ? { change: { kind: change.kind, artifactType: change.artifactType ?? null, interests: change.interests } } : {}) }, text };
  await tx.unsafe(`insert into bp_chat_notices(project_id,notice_key,request_id,channel_id,body,state,published_at)
    values($1,$2,$3,$4,$5::text::jsonb,'Published',now())
    on conflict (project_id,request_id) do update set channel_id=excluded.channel_id,state='Published',published_at=excluded.published_at
    where bp_chat_notices.state='Pending'`, [projectId, `lead-request:${requestId}`, requestId, channel.channelId, JSON.stringify(body)]);
  await tx.unsafe("update bp_lead_requests set state='Eligible',updated_at=now() where project_id=$1 and id=$2 and state='Held'", [projectId, requestId]);
  return 'published';
}

/** Retry publication for requests left Held. A failure backs off that request without blocking others. */
export async function dispatchPendingNotice(module: ProductModule) {
  let attempted: { projectId: string; id: string } | undefined;
  try {
    return await module.database.begin(async tx => {
      const [row] = await tx.unsafe<{ projectId: string; id: string }>(`select project_id as "projectId",id from bp_lead_requests
        where state='Held' and trigger_kind<>'legacy' and notice_next_attempt_at<=now()
        order by created_at,project_id,id limit 1 for update skip locked`);
      if (!row) return false;
      attempted = row;
      if (await publishLeadNotice(tx, row.projectId, row.id) !== 'published') throw noticeUnavailable();
      return true;
    });
  } catch (error) {
    if (attempted) await module.database.unsafe(`update bp_lead_requests set notice_failures=notice_failures+1,notice_next_attempt_at=now()+interval '30 seconds'
      where project_id=$1 and id=$2 and state='Held'`, [attempted.projectId, attempted.id]);
    throw error;
  }
}

type NoticeEntry = { phase: string; role: string; state: string; reasons?: { message?: unknown }[] };
const clip = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** Plain-language explanation of one strategy revision. It names phases, roles and server-written reasons only. */
function strategyNoticeText(row: { origin: string; route: string; rationale: string; blockers: string[]; verification: { measures?: string[]; metrics?: boolean;
  load?: { concurrency: number; durationSeconds: number }; reviewNeeded?: string[] }; phases: NoticeEntry[]; previousPhases: NoticeEntry[] | null;
  supersedes: number | null; successorOf: string | null }, revision: number) {
  const route = row.route === 'sandbox' ? 'Engineering and QA build and verify in the project sandbox, and no development deployment is planned.'
    : row.route === 'development-target' ? 'Engineering and QA build and verify in the project sandbox. Release Engineering deploys to the eligible development target only after the exact candidate and target are approved.'
      : 'No viable route is available for the affected work.';
  const previous = new Map((row.previousPhases ?? []).map(item => [item.phase, item.state]));
  const held = row.phases.filter(item => item.state === 'Held' && (row.supersedes === null || previous.get(item.phase) === 'Eligible'));
  const released = row.supersedes === null ? [] : row.phases.filter(item => item.state === 'Eligible' && previous.get(item.phase) === 'Held');
  const verification = [row.verification.metrics ? 'monitoring with the authorized metrics' : '', row.verification.load
    ? `a load test of ${row.verification.load.concurrency} concurrent users for ${row.verification.load.durationSeconds} seconds within the test environment limits` : ''].filter(Boolean);
  const parts = [
    row.origin === 'system' ? `The platform revised the work strategy (revision ${revision}) because checked inputs changed.`
      : `The Team Lead ${row.supersedes === null ? 'set' : 'revised'} the work strategy (revision ${revision}).`,
    route,
    ...(verification.length ? [`Verification includes ${verification.join(' and ')}.`] : []),
    ...(held.length ? [`Held until the strategy is revised: ${held.map(item => `${item.phase} (${item.role})${item.reasons?.[0] ? `, ${clip(item.reasons[0].message, 200)}` : ''}`).join('; ')}.`] : []),
    ...(released.length ? [`Now eligible: ${released.map(item => item.phase).join(', ')}.`] : []),
    ...(row.successorOf ? ['Remaining work continues in a linked successor run; earlier evidence stays with its original revision.'] : []),
    ...(row.verification.reviewNeeded?.length ? ['The Team Lead will review whether to revise the plan. Planned work that is still eligible continues.'] : []),
    ...(row.blockers.length ? [`Blockers: ${row.blockers.slice(0, 5).map(item => clip(item, 300)).join(' ')}`] : []),
    `Reason: ${clip(row.rationale, 600)}`,
  ];
  return parts.join(' ');
}

/**
 * Explain a strategy revision in the project chat and make it visible before affected work is admitted. The
 * notice is a product-owned projection committed in the caller's transaction, written once per revision. It
 * goes to the canonical project chat when the requester can read it, otherwise to the work item's own
 * conversation. Repeating this changes nothing. With no readable channel the notice stays Pending and
 * affected work is not admitted.
 */
export async function publishStrategyNotice(tx: ProductQuery, projectId: string, workItemId: string, revision: number): Promise<'published' | 'held'> {
  const [row] = await tx.unsafe<{ origin: string; route: string; rationale: string; blockers: string[]; verification: Record<string, never>; phases: NoticeEntry[];
    previousPhases: NoticeEntry[] | null; supersedes: number | null; successorOf: string | null; runId: string; requestedBy: string; workChannelId: string; noticeState: string | null }>(`
    select s.origin,s.route,s.rationale,s.blockers,s.verification,s.phases,prev.phases as "previousPhases",s.superseded_revision as supersedes,
      s.successor_of_run_id as "successorOf",s.run_id as "runId",w.requested_by as "requestedBy",w.native_channel_id as "workChannelId",n.state as "noticeState"
    from bp_work_strategy_revisions s
    join bp_work_items w on w.project_id=s.project_id and w.id=s.work_item_id
    join bp_projects p on p.id=s.project_id
    join bp_memberships m on m.project_id=s.project_id and m.user_id=w.requested_by
    left join bp_work_strategy_revisions prev on (prev.project_id,prev.work_item_id,prev.revision)=(s.project_id,s.work_item_id,s.superseded_revision)
    left join bp_strategy_notices n on (n.project_id,n.work_item_id,n.revision)=(s.project_id,s.work_item_id,s.revision)
    where s.project_id=$1 and s.work_item_id=$2 and s.revision=$3 and p.state='Operational' and 'read'=any(m.permissions) and 'work'=any(m.permissions)
    for share of s,w,p,m`, [projectId, workItemId, revision]);
  if (!row) return 'held';
  if (row.noticeState === 'Published') return 'published';
  const text = strategyNoticeText(row, revision);
  const body = { kind: 'strategy-revision', workItemId, revision, supersedes: row.supersedes, origin: row.origin, route: row.route, runId: row.runId,
    phases: row.phases.map(item => ({ phase: item.phase, role: item.role, state: item.state })), text };
  await tx.unsafe(`insert into bp_strategy_notices(project_id,work_item_id,revision,body) values($1,$2,$3,$4::text::jsonb) on conflict do nothing`,
    [projectId, workItemId, revision, JSON.stringify(body)]);
  const [channel] = await tx.unsafe<{ channelId: string }>(`select c.native_channel_id as "channelId" from bp_conversations c
    join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=$2
    join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
    left join bp_project_chats pc on pc.project_id=c.project_id and pc.native_channel_id=c.native_channel_id
    where c.project_id=$1 and (pc.native_channel_id is not null or c.native_channel_id=$3)
    order by (pc.native_channel_id is not null) desc,c.native_channel_id limit 1 for share of c,cm,ch`, [projectId, row.requestedBy, row.workChannelId]);
  if (!channel) return 'held';
  await linkVerifiedSource(tx, projectId, channel.channelId);
  await tx.unsafe(`update bp_strategy_notices set channel_id=$4,state='Published',published_at=now()
    where project_id=$1 and work_item_id=$2 and revision=$3 and state='Pending'`, [projectId, workItemId, revision, channel.channelId]);
  return 'published';
}

/** Retry publication for strategy notices left Pending. A failure backs off that notice without blocking others. */
export async function dispatchPendingStrategyNotice(module: ProductModule) {
  let attempted: { projectId: string; workItemId: string; revision: number } | undefined;
  try {
    return await module.database.begin(async tx => {
      const [row] = await tx.unsafe<{ projectId: string; workItemId: string; revision: number }>(`select project_id as "projectId",work_item_id as "workItemId",revision
        from bp_strategy_notices where state='Pending' and notice_next_attempt_at<=now()
        order by created_at,project_id,work_item_id,revision limit 1 for update skip locked`);
      if (!row) return false;
      attempted = row;
      if (await publishStrategyNotice(tx, row.projectId, row.workItemId, row.revision) !== 'published') throw noticeUnavailable();
      return true;
    });
  } catch (error) {
    if (attempted) await module.database.unsafe(`update bp_strategy_notices set notice_failures=notice_failures+1,notice_next_attempt_at=now()+interval '30 seconds'
      where project_id=$1 and work_item_id=$2 and revision=$3 and state='Pending'`, [attempted.projectId, attempted.workItemId, attempted.revision]);
    throw error;
  }
}
