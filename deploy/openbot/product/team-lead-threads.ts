import { randomUUID } from 'node:crypto';
import { ProductError, requireOperational, requirePermission, requireProject, type ProductActor, type ProductQuery } from './access.js';
import { contentDigest, type JsonValue, type ProductDatabase } from './store.js';
import { readEntryConfig, mirrorUserMessage, readThreadEntries } from './thread-entries.js';
import { projectThreadData, readSpecialistModels, readThreadRevisions, threadModelsFor, validateThreadData, type ThreadData } from './thread-specialist-data.js';

type ThreadMessageInput = { messageId: string; text: string; threadId?: string };
type MessageIdentity = { id: string; rootMessageId: string; authorId: string; digest: string };
const missingThread = () => new ProductError(404, 'thread_not_found', 'Team Lead thread not found.');
const messageConflict = () => new ProductError(409, 'thread_message_conflict', 'This message ID already identifies a different send.');
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id);

async function requireChannel(tx: ProductQuery, actor: ProductActor, projectId: string, channelId: string) {
  const project = await requireProject(tx, actor, projectId);
  const [channel] = await tx.unsafe<{ channelId: string; botId: string; leadAssignmentId: string }>(`
    select pc.native_channel_id as "channelId",a.native_bot_id as "botId",pc.team_lead_assignment_id as "leadAssignmentId" from bp_project_chats pc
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
  const { project, botId, leadAssignmentId } = await requireChannel(tx, actor, projectId, channelId);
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
  // Mirror the message into the entry log in the same transaction. The turn queue still runs the Lead's turn until deliveries replace it.
  const entries = await readEntryConfig(tx, projectId);
  if (entries) await mirrorUserMessage(tx, entries, { projectId, threadId, userId: actor.id, leadAssignmentId, messageId: input.messageId, text });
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
  const specialistMessages = await readSpecialistMessages(tx,actor,turn.projectId,turn.threadId,12,turn.turnCutoff);
  const workflowMessages = await readThreadWorkflowMessages(tx,actor,turn.projectId,turn.threadId,12,turn.turnCutoff);
  return { messages, references, specialistMessages: [...specialistMessages, ...workflowMessages] };
}

type SpecialistExchange = { id:string; authorName:string; recipientName:string; responderName:string; text:string; createdAt:string;
  answer:string | null; answeredAt:string | null; state:'Running' | 'Answered' | 'Uncertain'; requestData:ThreadData; replyData:ThreadData };
type SpecialistRoute = { assignmentId:string; botId:string; revision:number };
type SpecialistReply = { summary:string; data?:ThreadData };

const workflowTasks: Record<string, string> = {
  clarify: 'Please confirm what the user wants to build and ask about any missing details.',
  discover: 'Please turn this request into a change brief with acceptance scenarios.',
  implement: 'Please implement the agreed change in the project workspace.',
  verify: 'Please verify the candidate against the acceptance scenarios and report what passed and any gaps.',
  'prepare-release': 'Please review the candidate and verification evidence for release.',
  deploy: 'Please deploy the approved candidate and verify the outcome.',
};

export function threadWorkflowTask(actionId: string, request: string) {
  const task = Object.hasOwn(workflowTasks,actionId) ? workflowTasks[actionId]
    : `Please handle ${actionId.replaceAll('-',' ')} for this request.`;
  return `${task}\n\n${request}`;
}

async function readThreadWorkflowMessages(tx: ProductQuery, actor: ProductActor, projectId: string, threadId: string, limit: number, cutoff?: string, messageId?: string) {
  const rows = await tx.unsafe<{
    id: string; authorName: string; recipientName: string; actionId: string; request: string; createdAt: string;
    answeredAt: string | null; status: string | null; summary: string | null; question: string | null; reason: string | null;
    restricted: boolean; stopped: boolean; artifacts: NonNullable<ThreadData['artifacts']>; workItemId: string; runId: string;
  }>(`
    select o.id||':'||receipt.attempt as id,coalesce(nullif(trim(lead.name),''),'Team Lead') as "authorName",
      coalesce(nullif(trim(bot.name),''),assignment.role_key) as "recipientName",o.action_key as "actionId",
      left(w.request,8000) as request,receipt.created_at as "createdAt",result.created_at as "answeredAt",w.id as "workItemId",run.id as "runId",
      result.result->>'status' as status,result.result->>'summary' as summary,
      result.result->>'question' as question,result.result->>'reason' as reason,
      coalesce((select jsonb_agg(ref) from (
        select jsonb_build_object('artifactId',revision.artifact_id,'revisionId',revision.id) as ref
        from jsonb_array_elements(coalesce(result.result->'outputs','[]'::jsonb)) output
        join bp_artifact_revisions revision on revision.project_id=run.project_id and revision.id=output->>'revisionId'
        join bp_artifacts artifact on (artifact.project_id,artifact.id)=(revision.project_id,revision.artifact_id)
          and artifact.type_key=output->>'type' and artifact.type_key<>'deployment-evidence'
        order by artifact.type_key limit 6
      ) outputs),'[]'::jsonb) as artifacts,
      (run.state<>'Running' or receipt.state<>'Running' or exists (select 1 from bp_phase_result_rejections rejected
        where (rejected.project_id,rejected.run_id,rejected.occurrence_id,rejected.attempt)=
          (receipt.project_id,receipt.run_id,receipt.occurrence_id,receipt.attempt))) as stopped,
      exists (select 1 from (
        select ref->>'revisionId' as revision_id
        from jsonb_array_elements(attempt.input_revisions || coalesce(result.result->'outputs','[]'::jsonb)) ref
        union select value from jsonb_each_text(coalesce(result.result->'evidence','{}'::jsonb))
      ) refs where not exists (
        select 1 from bp_artifact_revisions revision
        join bp_artifacts artifact on (artifact.project_id,artifact.id)=(revision.project_id,revision.artifact_id)
        where revision.project_id=receipt.project_id and revision.id=refs.revision_id and artifact.status='supplied'
          and (artifact.allowed_user_ids is null or $4=any(artifact.allowed_user_ids))
      )) as restricted
    from bp_team_lead_thread_work link
    join bp_team_lead_threads thread on (thread.project_id,thread.id)=(link.project_id,link.thread_id)
    join bp_project_chats chat on (chat.project_id,chat.native_channel_id)=(thread.project_id,thread.channel_id)
    join bp_assignments lead_assignment on (lead_assignment.project_id,lead_assignment.id)=(chat.project_id,chat.team_lead_assignment_id)
    join bp_work_items w on (w.project_id,w.id)=(link.project_id,link.work_item_id)
    join bp_workflow_runs run on (run.project_id,run.work_item_id)=(w.project_id,w.id)
    join bp_blueprint_versions blueprint on (blueprint.blueprint_key,blueprint.version)=(run.blueprint_key,run.blueprint_version)
    join bp_phase_activity_receipts receipt on (receipt.project_id,receipt.run_id)=(run.project_id,run.id)
    join bp_phase_occurrences o on (o.project_id,o.run_id,o.id)=(receipt.project_id,receipt.run_id,receipt.occurrence_id)
    join bp_action_attempts attempt on (attempt.project_id,attempt.run_id,attempt.occurrence_id,attempt.attempt)=
      (receipt.project_id,receipt.run_id,receipt.occurrence_id,receipt.attempt)
    join bp_assignments assignment on (assignment.project_id,assignment.id)=(o.project_id,o.assignment_id)
    left join bp_phase_results result on (result.project_id,result.run_id,result.occurrence_id,result.attempt)=
      (receipt.project_id,receipt.run_id,receipt.occurrence_id,receipt.attempt) and ($5::timestamptz is null or result.created_at<=$5)
    left join agents lead on lead.id=lead_assignment.native_bot_id
    left join agents bot on bot.id=assignment.native_bot_id
    where link.project_id=$1 and link.thread_id=$2 and assignment.id<>lead_assignment.id
      and ($6::text is null or o.id||':'||receipt.attempt=$6)
      and not (blueprint.definition->>'projectType'='software-development' and o.action_key in ('integrate','deploy'))
      and ($5::timestamptz is null or
      receipt.created_at between $5::timestamptz-interval '24 hours' and $5)
    order by receipt.created_at desc,o.id,receipt.attempt desc limit $3`, [projectId,threadId,limit,actor.id,cutoff ?? null,messageId ?? null]);
  const visible = cutoff ? undefined : await readThreadRevisions(tx,actor,projectId,rows.flatMap(row => row.restricted ? [] : row.artifacts));
  return rows.map(row => {
    const answer = !row.status ? null : row.restricted ? 'The specialist shared a restricted reply.'
      : row.status === 'needs-input' ? row.question
      : row.status === 'succeeded' ? row.summary ?? 'I completed the assigned work.'
      : row.reason ?? row.summary ?? 'I couldn’t complete this assignment.';
    return { id: row.id, authorName: row.authorName, recipientName: row.recipientName, responderName: row.recipientName,
      text: threadWorkflowTask(row.actionId,row.request),
      createdAt: row.createdAt, answer, answeredAt: row.answeredAt,
      workItemId: row.workItemId, runId: row.runId,
      replyData: visible && !row.restricted ? projectThreadData({ artifacts: row.artifacts },visible) : null,
      state: answer ? 'Answered' : row.stopped ? 'Uncertain' : 'Running' };
  });
}

export async function requireLatestTeamLeadMessage(tx: ProductQuery, turn: ThreadTurn) {
  const [newer] = await tx.unsafe(`select 1 from bp_team_lead_turns
    where (project_id,thread_id)=($1,$2) and (turn_cutoff,run_id)>($3::timestamptz,$4) limit 1`,
  [turn.projectId,turn.threadId,turn.turnCutoff,turn.runId]);
  if (newer) throw new ProductError(409,'thread_message_changed','A newer message is waiting in this thread. Let the Team Lead consider it before starting more work.');
}

async function readSpecialistMessages(tx: ProductQuery, actor:ProductActor, projectId:string, threadId:string, limit:number, cutoff?:string, messageId?:string) {
  const rows = await tx.unsafe<SpecialistExchange>(`
    select s.id,coalesce(lead.name,'Team Lead') as "authorName",coalesce(bot.name,a.role_key) as "recipientName",
      coalesce(bot.name,a.role_key) as "responderName",s.task as text,s.created_at as "createdAt",
      s.answer,s.answered_at as "answeredAt",s.request_data as "requestData",s.reply_data as "replyData",
      case when s.state='Running' and (i.state<>'Running' or i.claim_id is distinct from s.claim_id or i.lease_until<=now())
        then 'Uncertain' else s.state end as state
    from bp_thread_specialist_messages s
    join bp_team_lead_turns t on (t.project_id,t.run_id)=(s.project_id,s.lead_run_id)
    join bp_team_lead_turn_intents i on (i.project_id,i.run_id)=(s.project_id,s.lead_run_id)
    join bp_assignments a on (a.project_id,a.id)=(s.project_id,s.recipient_assignment_id)
    left join agents lead on lead.id=t.bot_id
    left join agents bot on bot.id=s.recipient_bot_id
    where t.project_id=$1 and t.thread_id=$2 and ($5::text is null or s.id=$5) and ($4::timestamptz is null or
      (t.turn_cutoff<=$4 and s.created_at >= $4::timestamptz-interval '24 hours'))
    order by s.created_at desc,s.id desc limit $3`,[projectId,threadId,limit,cutoff ?? null,messageId ?? null]);
  const visible = await readThreadRevisions(tx,actor,projectId,rows.flatMap(row=>[...(row.requestData.artifacts ?? []),...(row.replyData.artifacts ?? [])]));
  return rows.map(row=>{
    const requestData = projectThreadData(row.requestData,visible), replyData = projectThreadData(row.replyData,visible);
    return requestData && replyData ? { ...row,requestData,replyData } : {
      ...row,text:'This exchange includes restricted project data.',answer:row.answer ? 'The specialist shared a restricted reply.' : null,
      requestData:null,replyData:null,
    };
  });
}

export async function readThreadReport(tx: ProductQuery, actor: ProductActor, projectId: string, channelId: string,
  threadId: string, messageId: string, direction: 'request'|'reply', kind: 'record'|'artifact', index: number) {
  await requireChannel(tx,actor,projectId,channelId);
  const [thread] = await tx.unsafe('select id from bp_team_lead_threads where (project_id,channel_id,id)=($1,$2,$3) for share',
    [projectId,channelId,threadId]);
  if (!thread) throw missingThread();
  const [message] = await readSpecialistMessages(tx,actor,projectId,threadId,1,undefined,messageId);
  const [workflow] = message ? [] : await readThreadWorkflowMessages(tx,actor,projectId,threadId,1,undefined,messageId);
  const data = direction==='reply' ? (message ?? workflow)?.replyData : message?.requestData;
  if (kind==='record') {
    const record = data?.records[index];
    if (record) return { ...record, revisionId:null, workItemId:null, runId:null };
  } else {
    const artifact = data?.artifacts[index];
    if (artifact) {
      const [revision] = await tx.unsafe<{ payload: JsonValue; digest: string }>(`
        select r.payload,r.digest from bp_artifact_revisions r
        join bp_artifacts a on (a.project_id,a.id)=(r.project_id,r.artifact_id)
        where (r.project_id,r.artifact_id,r.id)=($1,$2,$3) and a.status='supplied'
          and (a.allowed_user_ids is null or $4=any(a.allowed_user_ids)) for share of a,r`,
      [projectId,artifact.artifactId,artifact.revisionId,actor.id]);
      if (revision && contentDigest(revision.payload)===revision.digest) return {
        type:artifact.type,payload:revision.payload,revisionId:artifact.revisionId,
        workItemId:workflow?.workItemId ?? null,runId:workflow?.runId ?? null,
      };
    }
  }
  throw new ProductError(404,'project_report_not_found','Project report is unavailable.');
}

async function authorizeSpecialist(tx: ProductQuery, actor: ProductActor, turn: ThreadTurn, role: string) {
  const { project,botId } = await requireChannel(tx,actor,turn.projectId,turn.channelId);
  requirePermission(project,'work');
  requireOperational(project);
  const binding = await requireTeamLeadTurn(tx,turn);
  if (actor.id !== turn.authorId || botId !== turn.botId || binding.threadId !== turn.threadId) throw missingThread();
  const [recipient] = await tx.unsafe<SpecialistRoute>(`
    select a.id as "assignmentId",a.native_bot_id as "botId",a.revision from bp_assignments a
    join bp_readiness r on (r.project_id,r.assignment_id,r.assignment_revision)=(a.project_id,a.id,a.revision) and r.status='Ready'
    where a.project_id=$1 and a.role_key=$2 and a.native_bot_id<>$3 for share of a,r`,[turn.projectId,role,botId]);
  if (!recipient) throw new ProductError(409,'specialist_unavailable','That project specialist is unavailable or has a readiness check pending.');
  return recipient;
}

/** Persist the Lead's message before calling the specialist, then return its reply to the same Lead turn. */
export async function askThreadSpecialist(database: ProductDatabase, actor: ProductActor, turn: ThreadTurn,
  input: { role:string; task:string; browserUrl?:string; data?:ThreadData },
  deliver: (recipient: SpecialistRoute, id:string, task:string, authorize: () => Promise<void>, exchange: {
    input: ReturnType<typeof projectThreadData>; replyModels: ReturnType<typeof threadModelsFor>; validateReply: (reply:SpecialistReply)=>Promise<void>;
  }) => Promise<string | SpecialistReply>) {
  const task = input.task.trim();
  if (!validId(input.role) || !task || task.length>8000 || task.includes('\0')) throw new ProductError(422,'invalid_specialist_message','Provide a project role and a task.');
  const assignment = await database.begin(async tx => {
    const recipient = await authorizeSpecialist(tx,actor,turn,input.role);
    const {leadRole,models} = await readSpecialistModels(tx,turn.projectId);
    const request = await validateThreadData(tx,actor,turn.projectId,input.data ?? {},models,leadRole,input.role);
    const digest = input.data ? contentDigest([task,input.browserUrl ?? null,request.stored]) : contentDigest([task,input.browserUrl ?? null]);
    await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))',[`lead-specialist:${turn.projectId}:${turn.runId}`]);
    const [existing] = await tx.unsafe<{ id:string; answer:string | null; replyData:ThreadData }>(`select id,answer,reply_data as "replyData" from bp_thread_specialist_messages
      where (project_id,lead_run_id,recipient_assignment_id,task_digest)=($1,$2,$3,$4)`,[turn.projectId,turn.runId,recipient.assignmentId,digest]);
    if (existing) {
      const visible = await readThreadRevisions(tx,actor,turn.projectId,existing.replyData.artifacts ?? []);
      const data = projectThreadData(existing.replyData,visible);
      return { id:existing.id,answer:data ? existing.answer : null,data };
    }
    await requireLatestTeamLeadMessage(tx,turn);
    const [created] = await tx.unsafe<{id:string}>(`insert into bp_thread_specialist_messages
      (project_id,lead_run_id,id,claim_id,recipient_assignment_id,recipient_bot_id,recipient_revision,task,task_digest,request_data)
      select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10::text::jsonb where (select count(*) from bp_thread_specialist_messages where project_id=$1 and lead_run_id=$2)<8
      returning id`, [turn.projectId,turn.runId,randomUUID(),turn.claimId,recipient.assignmentId,recipient.botId,recipient.revision,task,digest,JSON.stringify(request.stored)]);
    if (!created) throw new ProductError(409,'specialist_limit','This turn has reached its specialist message limit. Summarize the results and ask the person to continue if needed.');
    return { id:created.id,recipient,request,leadRole,models };
  });
  if (!assignment.recipient) return assignment.answer ? { state:'answered', answer:assignment.answer,data:assignment.data } : { state:'held', reason:'The original reply is pending or restricted. Check the thread before assigning the same action again.' };
  const {id,recipient,request,leadRole,models} = assignment;
  async function recheck(tx:ProductQuery) {
    const current = await authorizeSpecialist(tx,actor,turn,input.role);
    if (current.assignmentId !== recipient.assignmentId || current.botId !== recipient.botId || current.revision !== recipient.revision) throw missingThread();
  }
  async function checkReply(tx:ProductQuery, reply:SpecialistReply) {
    await recheck(tx);
    const visibleInputs = await readThreadRevisions(tx,actor,turn.projectId,request.stored.artifacts ?? []);
    if (!projectThreadData(request.stored,visibleInputs)) throw new ProductError(404,'thread_artifact_unavailable','A referenced input revision is no longer available.');
    return validateThreadData(tx,actor,turn.projectId,reply.data ?? {},models,input.role,leadRole,true);
  }
  try {
    const result = await deliver(recipient,id,task,() => database.begin(async tx => {
      await recheck(tx);
      await requireLatestTeamLeadMessage(tx,turn);
      const visibleInputs = await readThreadRevisions(tx,actor,turn.projectId,request.stored.artifacts ?? []);
      if (!projectThreadData(request.stored,visibleInputs)) throw missingThread();
    }),{ input:request.projected,replyModels:threadModelsFor(models,input.role,leadRole),
      validateReply:async reply=>{ await database.begin(tx=>checkReply(tx,reply)); } });
    const reply = typeof result==='string' ? { summary:result } : result;
    const answer = reply.summary.trim().slice(0,16000);
    if (!answer) throw new Error('Empty specialist response');
    const data = await database.begin(async tx => {
      const checked = await checkReply(tx,reply);
      await tx.unsafe(`update bp_thread_specialist_messages set state='Answered',answer=$4,reply_data=$5::text::jsonb,answered_at=clock_timestamp()
        where (project_id,id,claim_id)=($1,$2,$3) and state='Running'`,[turn.projectId,id,turn.claimId,answer,JSON.stringify(checked.stored)]);
      return checked.projected;
    });
    return { state:'answered',answer,data };
  } catch {
    await database.unsafe(`update bp_thread_specialist_messages set state='Uncertain'
      where (project_id,id,claim_id)=($1,$2,$3) and state='Running'`,[turn.projectId,id,turn.claimId]);
    return { state:'held',reason:'The specialist did not return a confirmed reply. Report that blocker in the thread.' };
  }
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
  const specialistMessages = await readSpecialistMessages(tx,actor,projectId,threadId,100);
  const workflowMessages = head.workItemId ? await readThreadWorkflowMessages(tx,actor,projectId,threadId,100) : [];
  const entries = await readThreadEntries(tx, projectId, threadId);
  return { ...head, archived: project.state === 'Archived', messages, specialistMessages: [...specialistMessages,...workflowMessages], references, entries };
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
