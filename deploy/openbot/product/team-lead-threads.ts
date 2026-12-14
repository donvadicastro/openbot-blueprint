import { randomUUID } from 'node:crypto';
import { ProductError, requirePermission, requireProject, type ProductActor, type ProductQuery } from './access.js';
import { contentDigest, type JsonValue, type ProductDatabase } from './store.js';

type ThreadMessageInput = { messageId: string; text: string; threadId?: string };
type MessageIdentity = { id: string; rootMessageId: string; authorId: string; digest: string };
const missingThread = () => new ProductError(404, 'thread_not_found', 'Team Lead thread not found.');
const messageConflict = () => new ProductError(409, 'thread_message_conflict', 'This message ID already identifies a different send.');
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id);

async function requireChannel(tx: ProductQuery, actor: ProductActor, projectId: string, channelId: string) {
  const project = await requireProject(tx, actor, projectId);
  const [channel] = await tx.unsafe<{ channelId: string; botId: string }>(`
    select pc.native_channel_id as "channelId",a.native_bot_id as "botId" from bp_project_chats pc
    join bp_assignments a on (a.project_id,a.id)=(pc.project_id,pc.team_lead_assignment_id)
    join channel_agents ca on ca.channel_id=pc.native_channel_id and ca.agent_id=a.native_bot_id
    join channel_memberships cm on cm.channel_id=pc.native_channel_id and cm.user_id=$3
    join channels c on c.id=pc.native_channel_id and c.deleted_at is null
    where pc.project_id=$1 and pc.native_channel_id=$2 for share of pc,a,ca,cm,c`, [projectId, channelId, actor.id]);
  if (!channel) throw missingThread();
  return { ...channel, project };
}

/** Native authenticated ingress supplies the actor, canonical channel and durable message ID. */
export async function acceptTeamLeadMessage(tx: ProductQuery, actor: ProductActor, projectId: string, channelId: string, input: ThreadMessageInput) {
  if (!input || !validId(input.messageId) || (input.threadId !== undefined && !validId(input.threadId)) ||
      typeof input.text !== 'string' || !input.text.trim() || input.text.length > 20000 || input.text.includes('\0')) {
    throw new ProductError(422, 'invalid_thread_message', 'Enter a message for the Team Lead.');
  }
  const { project, botId } = await requireChannel(tx, actor, projectId, channelId);
  if (project.state === 'Archived') throw new ProductError(409, 'project_archived', 'This project is archived.');
  const text = input.text.trim(), digest = contentDigest([actor.id, channelId, input.threadId ?? null, text]);
  await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))', [`lead-message:${channelId}:${input.messageId}`]);
  const [existing] = await tx.unsafe<MessageIdentity>(`
    select t.id,t.root_message_id as "rootMessageId",m.author_id as "authorId",m.message_digest as digest
    from bp_team_lead_thread_messages m
    join bp_team_lead_threads t on (t.project_id,t.channel_id,t.id)=(m.project_id,m.channel_id,m.thread_id)
    join bp_team_lead_turns v on (v.project_id,v.channel_id,v.message_id)=(m.project_id,m.channel_id,m.message_id)
    where m.project_id=$1 and m.channel_id=$2 and m.message_id=$3`, [projectId, channelId, input.messageId]);
  if (existing) {
    if (existing.authorId !== actor.id || existing.digest !== digest) throw messageConflict();
    return { threadId: existing.id, messageId: input.messageId };
  }
  const threadId = input.threadId ?? randomUUID();
  if (input.threadId) {
    const [thread] = await tx.unsafe('select id from bp_team_lead_threads where project_id=$1 and channel_id=$2 and id=$3 for share',
      [projectId, channelId, threadId]);
    if (!thread) throw missingThread();
  } else {
    await tx.unsafe(`insert into bp_team_lead_threads(project_id,id,channel_id,root_message_id,author_id)
      values($1,$2,$3,$4,$5)`, [projectId, threadId, channelId, input.messageId, actor.id]);
  }
  await tx.unsafe(`insert into bp_team_lead_thread_messages(project_id,channel_id,thread_id,message_id,author_id,message_digest,body,created_at)
    values($1,$2,$3,$4,$5,$6,$7,clock_timestamp())`, [projectId, channelId, threadId, input.messageId, actor.id, digest, text]);
  const runId = randomUUID();
  await tx.unsafe(`insert into bp_team_lead_turns(project_id,channel_id,thread_id,message_id,run_id,bot_id,turn_cutoff)
    values($1,$2,$3,$4,$5,$6,clock_timestamp())`, [projectId, channelId, threadId, input.messageId, runId, botId]);
  await tx.unsafe('insert into bp_team_lead_turn_intents(project_id,run_id) values($1,$2)', [projectId, runId]);
  return { threadId, messageId: input.messageId };
}

type ThreadTurn = { projectId: string; channelId: string; threadId: string; messageId: string; runId: string; botId: string;
  authorId: string; rootMessageId: string; claimId: string; turnCutoff: string };

export async function requireTeamLeadTurn(tx: ProductQuery, input: {
  projectId: string; channelId: string; authorId: string; botId: string; runId: string; claimId: string;
}) {
  const [binding] = await tx.unsafe<{ threadId: string; rootMessageId: string }>(`
    select t.thread_id as "threadId",h.root_message_id as "rootMessageId" from bp_team_lead_turns t
    join bp_team_lead_turn_intents i on (i.project_id,i.run_id)=(t.project_id,t.run_id)
    join bp_team_lead_threads h on (h.project_id,h.id)=(t.project_id,t.thread_id)
    join bp_team_lead_thread_messages m on (m.project_id,m.channel_id,m.message_id)=(t.project_id,t.channel_id,t.message_id)
    where t.project_id=$1 and t.channel_id=$2 and m.author_id=$3 and t.bot_id=$4 and t.run_id=$5
      and i.claim_id=$6 and i.state='Running' and i.lease_until>now() for share of i`,
  [input.projectId, input.channelId, input.authorId, input.botId, input.runId, input.claimId]);
  if (!binding) throw missingThread();
  return binding;
}

export async function claimTeamLeadTurn(tx: ProductQuery): Promise<ThreadTurn | undefined> {
  const claimId = randomUUID();
  await tx.unsafe(`with unavailable as (
    select i.project_id,i.run_id from bp_team_lead_turn_intents i
    join bp_team_lead_turns t on (t.project_id,t.run_id)=(i.project_id,i.run_id)
    join bp_team_lead_thread_messages m on (m.project_id,m.channel_id,m.message_id)=(t.project_id,t.channel_id,t.message_id)
    where (i.state='Pending' or (i.state='Running' and i.lease_until<=now())) and (i.attempts>=3 or not exists (
      select 1 from bp_projects p
      join bp_memberships pm on pm.project_id=p.id and pm.user_id=m.author_id and 'read'=any(pm.permissions)
      join channel_memberships cm on cm.channel_id=t.channel_id and cm.user_id=m.author_id
      join channels c on c.id=t.channel_id and c.deleted_at is null
      where p.id=t.project_id and p.state<>'Archived'))
    limit 20 for update of i skip locked
  ) update bp_team_lead_turn_intents i set state='Failed',claim_id=null,lease_until=null
    from unavailable u where (i.project_id,i.run_id)=(u.project_id,u.run_id)`);
  const [turn] = await tx.unsafe<ThreadTurn>(`
    with picked as (
      select i.project_id,i.run_id,t.channel_id,t.thread_id,t.message_id,t.bot_id,t.turn_cutoff,m.author_id,h.root_message_id
      from bp_team_lead_turn_intents i
      join bp_team_lead_turns t on (t.project_id,t.run_id)=(i.project_id,i.run_id)
      join bp_team_lead_thread_messages m on (m.project_id,m.channel_id,m.message_id)=(t.project_id,t.channel_id,t.message_id)
      join bp_team_lead_threads h on (h.project_id,h.id)=(t.project_id,t.thread_id)
      join bp_projects p on p.id=t.project_id and p.state<>'Archived'
      join bp_memberships pm on pm.project_id=p.id and pm.user_id=m.author_id and 'read'=any(pm.permissions)
      join channel_memberships cm on cm.channel_id=t.channel_id and cm.user_id=m.author_id
      join channels c on c.id=t.channel_id and c.deleted_at is null
      where ((i.state='Pending' and i.next_attempt_at<=now()) or (i.state='Running' and i.lease_until<=now()))
        and not exists (
          select 1 from bp_team_lead_turns other
          join bp_team_lead_turn_intents pending on (pending.project_id,pending.run_id)=(other.project_id,other.run_id)
          where (other.project_id,other.thread_id)=(t.project_id,t.thread_id)
            and (other.turn_cutoff,other.run_id)<(t.turn_cutoff,t.run_id) and pending.state in ('Pending','Running'))
      order by t.turn_cutoff,t.run_id limit 1 for update of i skip locked
    )
    update bp_team_lead_turn_intents i set state='Running',attempts=i.attempts+1,claim_id=$1,lease_until=now()+interval '40 minutes'
    from picked t where (i.project_id,i.run_id)=(t.project_id,t.run_id)
    returning i.project_id as "projectId",t.channel_id as "channelId",t.thread_id as "threadId",
      t.message_id as "messageId",i.run_id as "runId",t.bot_id as "botId",t.author_id as "authorId",
      t.root_message_id as "rootMessageId",i.claim_id as "claimId",t.turn_cutoff::text as "turnCutoff"`, [claimId]);
  return turn;
}

export async function readTeamLeadTurnContext(tx: ProductQuery, actor: ProductActor, turn: ThreadTurn) {
  const channel = await requireChannel(tx, actor, turn.projectId, turn.channelId);
  if (actor.id !== turn.authorId || channel.botId !== turn.botId || channel.project.state === 'Archived') throw missingThread();
  const [claim] = await tx.unsafe(`select 1 from bp_team_lead_turn_intents where project_id=$1 and run_id=$2
    and claim_id=$3 and state='Running' and lease_until>now() for share`, [turn.projectId, turn.runId, turn.claimId]);
  if (!claim) throw missingThread();
  const messages = await tx.unsafe<{ id: string; text: string; answer: string | null }>(`
    select id,text,answer from (
      select m.message_id as id,left(m.body,case when m.message_id in ($4,$5) then 20000 else 2000 end) as text,
        case when m.message_id<>$5 then left(i.answer,2000) end as answer,m.created_at
      from bp_team_lead_thread_messages m
      join bp_team_lead_turns t on (t.project_id,t.channel_id,t.message_id)=(m.project_id,m.channel_id,m.message_id)
      join bp_team_lead_turn_intents i on (i.project_id,i.run_id)=(t.project_id,t.run_id)
      where m.project_id=$1 and m.channel_id=$2 and m.thread_id=$3 and (
        m.message_id in ($4,$5) or t.turn_cutoff between $6::timestamptz-interval '24 hours' and $6::timestamptz)
      order by (m.message_id in ($4,$5)) desc,m.created_at desc,m.message_id desc limit 12
    ) messages order by created_at,id`, [turn.projectId, turn.channelId, turn.threadId, turn.rootMessageId, turn.messageId, turn.turnCutoff]);
  const references = await authorizedThreadDecisions(tx, actor, turn.projectId, turn.threadId, turn.turnCutoff);
  return { messages, references };
}

async function authorizedThreadDecisions(tx: ProductQuery, actor: ProductActor, projectId: string, threadId: string, cutoff?: string) {
  return tx.unsafe<{ threadId: string; decisionId: string; question: string; answer: JsonValue; purpose: string }>(`
    select ref.source_thread_id as "threadId",ref.source_id as "decisionId",
      left(d.question,1000) as question,d.answer,ref.purpose
    from bp_team_lead_thread_references ref
    join bp_team_lead_threads h on (h.project_id,h.id)=(ref.project_id,ref.source_thread_id)
    join channel_memberships cm on cm.channel_id=h.channel_id and cm.user_id=$3
    join channels c on c.id=h.channel_id and c.deleted_at is null
    join bp_team_lead_thread_work w on (w.project_id,w.thread_id)=(h.project_id,h.id)
    join bp_workflow_runs r on (r.project_id,r.work_item_id,r.id)=(w.project_id,w.work_item_id,ref.source_run_id)
    join bp_workflow_decisions d on (d.project_id,d.run_id,d.id)=(r.project_id,r.id,ref.source_id)
    where ref.project_id=$1 and ref.thread_id=$2 and ref.source_kind='decision' and d.state='Answered'
      and ($4::timestamptz is null or (ref.created_at<=$4 and d.answered_at<=$4))
      and ${visibleDecisionArtifacts('$3')}
    order by ref.created_at desc,ref.source_thread_id,ref.source_id limit 8`, [projectId, threadId, actor.id, cutoff ?? null]);
}

function visibleDecisionArtifacts(memberParameter: '$3' | '$7') {
  return `not exists (
    select 1 from (
      select jsonb_array_elements(a.input_revisions || coalesce(x.result->'outputs','[]'::jsonb))->>'revisionId' as revision_id
      from bp_action_attempts a
      join (
        select project_id,run_id,occurrence_id,attempt,decision_id from bp_phase_decision_bindings
        union all
        select project_id,run_id,occurrence_id,attempt,decision_id from bp_phase_clarifications
      ) b on (b.project_id,b.run_id,b.occurrence_id,b.attempt)=(a.project_id,a.run_id,a.occurrence_id,a.attempt)
      left join bp_phase_results x on (x.project_id,x.run_id,x.occurrence_id,x.attempt)=(a.project_id,a.run_id,a.occurrence_id,a.attempt)
      where (b.project_id,b.run_id,b.decision_id)=(d.project_id,d.run_id,d.id)
      union all
      select p.evidence->>fields.field from bp_release_decision_bindings b
      join bp_release_proposals p on (p.project_id,p.run_id,p.id)=(b.project_id,b.run_id,b.proposal_id)
      cross join (values ('candidateRevision'),('qaEvidenceRevision'),('briefRevision'),('planRevision'),
        ('runbookRevision'),('targetRevision')) fields(field)
      where (b.project_id,b.run_id,b.decision_id)=(d.project_id,d.run_id,d.id)
    ) refs where not exists (
      select 1 from bp_artifact_revisions ar
      join bp_artifacts a on (a.project_id,a.id)=(ar.project_id,ar.artifact_id)
      where ar.project_id=d.project_id and ar.id=refs.revision_id and a.status='supplied'
        and (a.allowed_user_ids is null or ${memberParameter}=any(a.allowed_user_ids))))`;
}

export async function referenceTeamLeadDecision(tx: ProductQuery, actor: ProductActor, projectId: string, channelId: string,
  threadId: string, input: { sourceThreadId: string; runId: string; decisionId: string; purpose: string }) {
  if (!input || !validId(input.sourceThreadId) || !validId(input.runId) || !validId(input.decisionId) ||
      input.sourceThreadId === threadId || typeof input.purpose !== 'string' || !input.purpose.trim() ||
      input.purpose.length > 1000 || input.purpose.includes('\0')) {
    throw new ProductError(422, 'invalid_thread_reference', 'Choose a confirmed decision in another thread.');
  }
  const { project } = await requireChannel(tx, actor, projectId, channelId);
  requirePermission(project, 'work');
  if (project.state === 'Archived') throw new ProductError(409, 'project_archived', 'This project is archived.');
  const [matched] = await tx.unsafe(`
    select d.id from bp_team_lead_threads target
    join bp_team_lead_threads source on source.project_id=target.project_id and source.id=$4
    join channel_memberships cm on cm.channel_id=source.channel_id and cm.user_id=$7
    join channels c on c.id=source.channel_id and c.deleted_at is null
    join bp_team_lead_thread_work w on (w.project_id,w.thread_id)=(source.project_id,source.id)
    join bp_workflow_runs r on (r.project_id,r.work_item_id,r.id)=(w.project_id,w.work_item_id,$5)
    join bp_workflow_decisions d on (d.project_id,d.run_id,d.id)=(r.project_id,r.id,$6)
    where (target.project_id,target.channel_id,target.id)=($1,$2,$3) and d.state='Answered' and ${visibleDecisionArtifacts('$7')}
    for share of target,source,cm,c,w,r,d`,
  [projectId, channelId, threadId, input.sourceThreadId, input.runId, input.decisionId, actor.id]);
  if (!matched) throw missingThread();
  await tx.unsafe(`insert into bp_team_lead_thread_references
    (project_id,thread_id,source_thread_id,source_kind,source_run_id,source_id,purpose,recorded_by)
    values($1,$2,$3,'decision',$4,$5,$6,$7) on conflict do nothing`,
  [projectId, threadId, input.sourceThreadId, input.runId, input.decisionId, input.purpose.trim(), actor.id]);
  return { recorded: true };
}

export async function listTeamLeadThreads(tx: ProductQuery, actor: ProductActor, projectId: string, channelId: string, cursor?: string) {
  const { project } = await requireChannel(tx, actor, projectId, channelId);
  const before = cursor ? Buffer.from(cursor, 'base64url').toString('utf8') : null;
  if (before !== null && (!validId(before) || Buffer.from(before).toString('base64url') !== cursor)) throw missingThread();
  const rows = await tx.unsafe<{ id: string; text: string; authorName: string; createdAt: string; state: string }>(`
    select h.id,m.body as text,coalesce(nullif(trim(u.name),''),'Project member') as "authorName",m.created_at as "createdAt",i.state
    from bp_team_lead_threads h
    join bp_team_lead_thread_messages m on (m.project_id,m.channel_id,m.message_id)=(h.project_id,h.channel_id,h.root_message_id)
    join users u on u.id=m.author_id
    join bp_team_lead_turns t on (t.project_id,t.channel_id,t.message_id)=(m.project_id,m.channel_id,m.message_id)
    join bp_team_lead_turn_intents i on (i.project_id,i.run_id)=(t.project_id,t.run_id)
    where h.project_id=$1 and h.channel_id=$2 and ($3::text is null or (h.created_at,h.id)<(
      select b.created_at,b.id from bp_team_lead_threads b where b.project_id=$1 and b.channel_id=$2 and b.id=$3))
    order by h.created_at desc,h.id desc limit 31`, [projectId, channelId, before]);
  const threads = rows.slice(0,30);
  return { threads, archived: project.state === 'Archived',
    cursor: rows.length > 30 ? Buffer.from(threads[29].id).toString('base64url') : null };
}

export async function readTeamLeadThread(tx: ProductQuery, actor: ProductActor, projectId: string, channelId: string, threadId: string) {
  const { project } = await requireChannel(tx, actor, projectId, channelId);
  const [head] = await tx.unsafe<{ id: string; rootMessageId: string; workItemId: string | null }>(`
    select h.id,h.root_message_id as "rootMessageId",w.work_item_id as "workItemId" from bp_team_lead_threads h
    left join bp_team_lead_thread_work w on (w.project_id,w.thread_id)=(h.project_id,h.id)
    where h.project_id=$1 and h.channel_id=$2 and h.id=$3`, [projectId, channelId, threadId]);
  if (!head) throw missingThread();
  const messages = await tx.unsafe<{ id: string; authorId: string; authorName: string; createdAt: string; text: string;
    answer: string | null; responderName: string; answeredAt: string | null; state: string }>(`
    select * from (
      select m.message_id as id,m.author_id as "authorId",coalesce(nullif(trim(u.name),''),'Project member') as "authorName",
        m.created_at as "createdAt",m.body as text,i.answer,coalesce(nullif(trim(bot.name),''),'Team Lead') as "responderName",
        i.answered_at as "answeredAt",i.state
      from bp_team_lead_thread_messages m
      join users u on u.id=m.author_id
      join bp_team_lead_turns t on (t.project_id,t.channel_id,t.message_id)=(m.project_id,m.channel_id,m.message_id)
      join bp_team_lead_turn_intents i on (i.project_id,i.run_id)=(t.project_id,t.run_id)
      left join agents bot on bot.id=t.bot_id
      where m.project_id=$1 and m.channel_id=$2 and m.thread_id=$3
      order by (m.message_id=$4) desc,m.created_at desc,m.message_id desc limit 200
    ) recent order by "createdAt",id`, [projectId, channelId, threadId, head.rootMessageId]);
  const references = await authorizedThreadDecisions(tx, actor, projectId, threadId);
  const notices = head.workItemId ? await tx.unsafe<{ id: string; text: string; publishedAt: string }>(`
    select n.notice_key as id,n.body->>'text' as text,n.published_at as "publishedAt" from bp_chat_notices n
    join bp_lead_requests r on (r.project_id,r.id)=(n.project_id,n.request_id)
    where n.project_id=$1 and r.work_item_id=$2 and n.channel_id=$3 and n.state='Published'
    order by n.published_at desc,n.notice_key desc limit 20`, [projectId, head.workItemId, channelId]) : [];
  return { ...head, archived: project.state === 'Archived', messages, references, notices };
}

export type TeamLeadTurnHandler = (turn: ThreadTurn) => Promise<string>;

/** Called by the durable scheduler. A lost worker leaves the lease available for recovery. */
export function createTeamLeadTurnDispatch(database: ProductDatabase, handle: TeamLeadTurnHandler) {
  let active = 0;
  return async function dispatch() {
    if (active >= 3) return false;
    const turn = await database.begin(claimTeamLeadTurn);
    if (!turn) return false;
    active++;
    void handle(turn).then(async answer => {
      if (!answer.trim()) throw new Error('Empty Team Lead response');
      await database.unsafe(`update bp_team_lead_turn_intents set state='Answered',answer=$4,answered_at=clock_timestamp(),claim_id=null,lease_until=null
        where (project_id,run_id,claim_id)=($1,$2,$3) and state='Running'`,
      [turn.projectId, turn.runId, turn.claimId, answer.trim().slice(0, 64000)]);
    }).catch(async () => {
      await database.unsafe(`update bp_team_lead_turn_intents set state=case when attempts>=3 then 'Failed' else 'Pending' end,
        claim_id=null,lease_until=null,next_attempt_at=now()+interval '30 seconds'
        where (project_id,run_id,claim_id)=($1,$2,$3) and state='Running'`, [turn.projectId, turn.runId, turn.claimId]);
    }).catch(() => { /* A database outage leaves the durable lease recoverable. */ }).finally(() => { active--; });
    return true;
  };
}
