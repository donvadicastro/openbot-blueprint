import { ProductError, requireBotProject, requireOperational, type ProductActor, type ProductQuery } from './access.js';
import { contentDigest, type JsonValue, type ProductDatabase } from './store.js';
import { claimDelivery, expireLeases, recordFailure, recordReply, requireClaimedDelivery, type ClaimedDelivery } from './thread-deliveries.js';
import { acceptEntry, readEntryConfig, readThreadEntries, type EntryInput, type EntryRecipient } from './thread-entries.js';
import { projectThreadData, readThreadRevisions } from './thread-specialist-data.js';
import { preparePhaseAssignment, readPhaseAssignment, recordPhaseAssignment } from './phase-assignment.js';
import { acceptReviewEntry } from './thread-review-entries.js';
import { canonicalLines, composeSummary } from './message-types.js';
import { changeBotMemory, loadBotMemory } from './bot-memory.js';
import { needsClarification, validResponseConfidence, type ResponseConfidence } from './confidence.js';

type ThreadBotDelivery = Pick<ClaimedDelivery, 'projectId' | 'id' | 'threadId' | 'entryId' | 'assignmentId' | 'claimId'>;

type TurnBinding = {
  actorId: string;
  channelId: string;
  botId: string;
  role: string;
  authorKind: 'user' | 'bot' | 'system';
  authorAssignmentId: string | null;
  authorRole: string | null;
  summary: string;
  records: NonNullable<EntryInput['records']>;
  artifacts: NonNullable<EntryInput['artifacts']>;
};
type SendMessage = {
  recipients: string[];
  summary: string;
  records?: EntryInput['records'];
  artifacts?: EntryInput['artifacts'];
  confidence?: ResponseConfidence;
};

const unavailable = () => new ProductError(409, 'thread_bot_unavailable', 'The named assistant cannot act on this thread.');
const invalidReply = () => new ProductError(422, 'invalid_reply', 'The assistant did not send a valid reply.');

export async function readThreadBotBinding(tx: ProductQuery, delivery: ThreadBotDelivery) {
  const [binding] = await tx.unsafe<TurnBinding>(`
    select coalesce(e.author_user_id,h.author_id) as "actorId",h.channel_id as "channelId",a.native_bot_id as "botId",
      a.role_key as role,e.author_kind as "authorKind",e.author_assignment_id as "authorAssignmentId",
      e.author_role as "authorRole",e.summary,e.records,e.artifacts
    from bp_thread_entries e
    join bp_team_lead_threads h on (h.project_id,h.id)=(e.project_id,e.thread_id)
    join bp_assignments a on (a.project_id,a.id)=(e.project_id,$4)
    join bp_thread_entry_recipients r on (r.project_id,r.thread_id,r.entry_id)=(e.project_id,e.thread_id,e.entry_id)
      and r.recipient_kind='bot' and r.recipient_ref=a.id
    where (e.project_id,e.thread_id,e.entry_id)=($1,$2,$3) and a.native_bot_id is not null
    for share of a`, [delivery.projectId, delivery.threadId, delivery.entryId, delivery.assignmentId]);
  if (!binding) throw unavailable();
  return binding;
}

async function authorize(tx: ProductQuery, actor: ProductActor, delivery: ThreadBotDelivery) {
  const claim = await requireClaimedDelivery(tx, { ...delivery, deliveryId: delivery.id });
  if (claim.threadId !== delivery.threadId || claim.entryId !== delivery.entryId) throw unavailable();
  const binding = await readThreadBotBinding(tx, delivery);
  const config = await readEntryConfig(tx, delivery.projectId);
  if (!config || binding.actorId !== actor.id) throw unavailable();
  const { project } = await requireBotProject(tx, actor, binding.channelId, binding.botId,
    binding.role === config.leadRole ? 'read' : 'work', delivery.assignmentId);
  if (project.id !== delivery.projectId || project.state === 'Archived') throw unavailable();
  if (binding.role !== config.leadRole) {
    requireOperational(project);
    const [ready] = await tx.unsafe(`
      select 1 from bp_readiness r join bp_assignments a on (a.project_id,a.id,a.revision)=(r.project_id,r.assignment_id,r.assignment_revision)
      where a.project_id=$1 and a.id=$2 and r.status='Ready' for share of r`, [project.id, delivery.assignmentId]);
    if (!ready) throw unavailable();
  }
  return { binding, config };
}

export async function readThreadBotInput(tx: ProductQuery, actor: ProductActor, delivery: ThreadBotDelivery) {
  const { binding } = await authorize(tx, actor, delivery);
  const data = projectThreadData({ artifacts: binding.artifacts }, await readThreadRevisions(tx, actor, delivery.projectId, binding.artifacts));
  if (!data) throw new ProductError(403, 'thread_artifact_unavailable', 'An attached revision is unavailable.');
  const entries = (await readThreadEntries(tx, delivery.projectId, delivery.threadId, 12)).filter(entry =>
    Date.parse(entry.createdAt) >= Date.now() - 24 * 60 * 60 * 1000);
  const visible = await readThreadRevisions(tx, actor, delivery.projectId, entries.flatMap(entry => entry.artifacts));
  const history = entries.flatMap(entry => projectThreadData({ artifacts: entry.artifacts }, visible)
    ? [{ id: entry.id, sender: entry.authorRole ?? entry.authorKind, summary: entry.summary.slice(0, 2000), records: entry.records }]
    : []);
  const memory = await loadBotMemory(tx, delivery.projectId, delivery.assignmentId);
  return { ...binding, artifacts: data.artifacts, history, memory };
}

export async function rememberFromThread(tx: ProductQuery, actor: ProductActor, delivery: ThreadBotDelivery,
  expected: TurnAddress, change: Parameters<typeof changeBotMemory>[2]) {
  const { binding } = await authorize(tx, actor, delivery);
  if (binding.botId !== expected.botId || binding.actorId !== expected.actorId) throw unavailable();
  return changeBotMemory(tx, { ...delivery, channelId: binding.channelId }, change);
}

type TurnAddress = Pick<TurnBinding, 'actorId' | 'botId'>;

/** The caller supplies a server-claimed delivery and authenticated actor. A bot only chooses its recipients and content. */
export async function sendThreadBotMessage(tx: ProductQuery, actor: ProductActor, delivery: ThreadBotDelivery,
  input: SendMessage, expected: TurnAddress) {
  const { binding, config } = await authorize(tx, actor, delivery);
  if (binding.actorId !== expected.actorId || binding.botId !== expected.botId) throw unavailable();
  const stageConfidence = input.records?.find(record => record.type === 'confidence-assessment');
  if (config.types.some(type => type.id === 'response-confidence') && !input.confidence && !stageConfidence) {
    throw new ProductError(422, 'confidence_required', 'Attach your own confidence score and explain what would improve the response if it is below 8.');
  }
  if (input.records?.some(record => record.type === 'response-confidence') || (input.confidence && stageConfidence)) {
    throw new ProductError(422, 'invalid_confidence', 'Attach one confidence assessment to the message.');
  }
  if (input.confidence && !validResponseConfidence(input.confidence)) {
    throw new ProductError(422, 'invalid_confidence', 'Use a score from 0 to 10. Below 8, explain what is missing and what would improve the response.');
  }
  const confidence = input.confidence?.score ?? stageConfidence?.payload.score;
  const needsLead = binding.role !== config.leadRole && typeof confidence === 'number' && needsClarification(confidence);
  const records = input.confidence ? [...(input.records ?? []), { type: 'response-confidence', payload: input.confidence }] : input.records;
  const roles = [...new Set([...input.recipients.filter(role => role !== 'user'), ...(needsLead ? [config.leadRole] : [])])];
  const rows = await tx.unsafe<{ id: string; role: string }>(`
    select id,role_key as role from bp_assignments where project_id=$1 and native_bot_id is not null
      and role_key in (select jsonb_array_elements_text($2::text::jsonb)) for share`, [delivery.projectId, JSON.stringify(roles)]);
  const recipients: EntryRecipient[] = input.recipients.includes('user') ? [{ kind: 'user', userId: actor.id }] : [];
  for (const role of roles.filter(role => role !== config.leadRole || input.recipients.includes(role))) {
    const matches = rows.filter(row => row.role === role);
    if (matches.length !== 1) throw unavailable();
    recipients.push({ kind: 'bot', assignmentId: matches[0].id });
  }
  const artifacts = input.artifacts ?? [];
  const visible = await readThreadRevisions(tx, actor, delivery.projectId, artifacts);
  if (!projectThreadData({ artifacts }, visible)) throw new ProductError(403, 'thread_artifact_unavailable', 'An attached revision is unavailable.');
  await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))', [`thread-entries:${delivery.projectId}:${delivery.threadId}`]);
  const assignmentRecord = input.records?.find(record => record.type === 'phase-assignment');
  if (assignmentRecord && input.records?.length !== 1) throw new ProductError(422, 'invalid_assignment', 'Send the phase assignment in its own message.');
  const assignment = assignmentRecord
    ? await preparePhaseAssignment(tx, delivery, binding.role, input.recipients, assignmentRecord.payload) : undefined;
  if (assignment) {
    const existing = await readPhaseAssignment(tx, delivery, assignment);
    if (existing) return { message: { ok: true as const, ...existing, created: false, deliveryIds: [] }, answersSender: false };
  }
  const retry = input.records?.find(record => record.type === 'retry-request');
  const reminderOf = retry ? await prepareThreadReminder(tx, delivery, binding.role, config.leadRole,
    recipients, retry.payload.requestEntryId, config.limits.maxRetries ?? 3) : undefined;
  const canonical = canonicalLines(config.types, input.records ?? []);
  const summary = canonical.length && !input.summary.startsWith(canonical.join('\n'))
    ? composeSummary(config.types, input.records ?? [], input.summary) : input.summary;
  const message = await acceptReviewEntry(tx, actor, {
    projectId: delivery.projectId, threadId: delivery.threadId, answersEntryId: delivery.entryId,
    idempotencyKey: contentDigest([delivery.id, input.summary, [...new Set(input.recipients)].sort(),
      (records ?? []) as unknown as JsonValue, artifacts]),
    author: { kind: 'bot', assignmentId: delivery.assignmentId, role: binding.role },
    recipients, summary, records, artifacts,
    context: {
      ...(assignment ? { previousOwner: assignment.previousOwner, assignee: assignment.responsibleRole } : {}),
      ...(reminderOf ? { unansweredRecipients: roles } : {}),
    },
    ...(reminderOf ? { reminderOf, originalEntryId: reminderOf } : {}),
  });
  if (assignment && message.ok && message.created) await recordPhaseAssignment(tx, delivery, assignment, message.entryId);
  if (message.ok && message.created && needsLead && !input.recipients.includes(config.leadRole)) {
    const [lead] = rows.filter(row => row.role === config.leadRole);
    if (!lead) throw unavailable();
    const notice = await acceptEntry(tx, config, {
      projectId: delivery.projectId, threadId: delivery.threadId, author: { kind: 'system' },
      recipients: [{ kind: 'bot', assignmentId: lead.id }], answersEntryId: message.entryId, idempotencyKey: `confidence-${message.entryId}`,
      summary: `${binding.role} reported confidence ${confidence}/10. Review the explanation in the referenced response and clarify the missing input.`,
    });
    if (!notice.ok) throw unavailable();
  }
  return { message, answersSender: binding.role === config.leadRole
    ? recipients.some(recipient => recipient.kind === 'user')
    : recipients.some(recipient => recipient.kind === 'bot' && recipient.assignmentId === binding.authorAssignmentId)
      || (binding.authorKind === 'user' && recipients.some(recipient => recipient.kind === 'user')) };
}

async function prepareThreadReminder(tx: ProductQuery, delivery: ThreadBotDelivery, role: string, leadRole: string,
  recipients: EntryRecipient[], original: unknown, maxRetries: number) {
  const [recipient] = recipients;
  if (role !== leadRole || recipients.length !== 1 || recipient.kind !== 'bot' || typeof original !== 'string') {
    throw new ProductError(422, 'invalid_reminder', 'A reminder must name one recipient of an earlier Team Lead request.');
  }
  const [request] = await tx.unsafe<{ entryId: string; reminders: string }>(`
    select d.entry_id as "entryId",(select count(*) from bp_thread_deliveries other
      where (other.project_id,other.thread_id,other.recipient_assignment_id,other.reminder_of_entry_id)=
      (d.project_id,d.thread_id,d.recipient_assignment_id,d.entry_id))::text as reminders
    from bp_thread_deliveries d
    join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
    where d.project_id=$1 and d.thread_id=$2 and d.entry_id=$3 and d.recipient_assignment_id=$4
      and e.author_assignment_id=$5 and d.reminder_of_entry_id is null
      and not e.records @> '[{"type":"phase-assignment"}]'::jsonb`,
  [delivery.projectId, delivery.threadId, original, recipient.assignmentId, delivery.assignmentId]);
  if (!request || Number(request.reminders) >= maxRetries) {
    throw new ProductError(409, 'reminder_unavailable', 'That request is unavailable or has reached its reminder limit.');
  }
  return request.entryId;
}

export async function postAwaitingThreadReplies(tx: ProductQuery, actor: ProductActor, delivery: ThreadBotDelivery, expected: TurnAddress, confidence: ResponseConfidence) {
  const { binding, config } = await authorize(tx, actor, delivery);
  if (binding.role !== config.leadRole || binding.botId !== expected.botId) throw unavailable();
  const requests = await tx.unsafe<{ entryId: string; recipient: string; ageMinutes: number }>(`
    select d.entry_id as "entryId",a.role_key as recipient,
      greatest(0,floor(extract(epoch from now()-d.created_at)/60))::integer as "ageMinutes"
    from bp_thread_deliveries d
    join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
    join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
    where d.project_id=$1 and d.thread_id=$2 and e.author_assignment_id=$3 and d.state<>'Answered'
      and d.reminder_of_entry_id is null
    order by d.created_at,d.id limit 20`, [delivery.projectId, delivery.threadId, delivery.assignmentId]);
  if (!requests.length) return { status: 'no-waiting-replies' };
  return sendThreadBotMessage(tx, actor, delivery, {
    recipients: ['user'], confidence, summary: `Awaiting replies from ${[...new Set(requests.map(request => request.recipient))].join(', ')}.`,
    records: [{ type: 'awaiting-reply', payload: { requests } }],
  }, expected);
}

export async function finishThreadBotTurn(tx: ProductQuery, actor: ProductActor, delivery: ThreadBotDelivery,
  binding: TurnBinding, result: { text: string; replyEntryId?: string; confidence?: ResponseConfidence }) {
  const current = await authorize(tx, actor, delivery);
  if (current.binding.botId !== binding.botId) throw unavailable();
  let entryId = result.replyEntryId;
  if (!entryId) {
    if (!result.text.trim() || (current.config.types.some(type => type.id === 'response-confidence') && !result.confidence)) throw invalidReply();
    const direct = binding.role !== current.config.leadRole && binding.authorRole ? binding.authorRole : 'user';
    const reply = await sendThreadBotMessage(tx, actor, delivery, { recipients: [direct], summary: result.text.trim().slice(0, 20000), confidence: result.confidence }, binding);
    if (!reply.message.ok) throw invalidReply();
    entryId = reply.message.entryId;
  }
  await recordReply(tx, { ...delivery, deliveryId: delivery.id, replyEntryId: entryId });
}

export function createThreadBotDispatch(database: ProductDatabase, handle: (delivery: ThreadBotDelivery, binding: TurnBinding) => Promise<void>) {
  let active = 0;
  return async function dispatch() {
    if (active >= 3) return false;
    active++;
    let delivery;
    try {
      await database.begin(expireLeases);
      if (await database.begin(publishDeliveryFailure)) return true;
      delivery = await database.begin(tx => claimDelivery(tx, { leaseMinutes: 40, excludeLeadIngress: true }));
    } finally { if (!delivery) active--; }
    if (!delivery) return false;
    const claimed = delivery;
    void Promise.resolve().then(async () => {
      const binding = await database.begin(tx => readThreadBotBinding(tx, claimed));
      await handle(claimed, binding);
    }).catch(error => database.begin(tx => recordFailure(tx, { ...claimed, deliveryId: claimed.id,
      errorClass: error instanceof ProductError && error.code === 'invalid_reply' ? 'invalid-reply'
        : error instanceof ProductError && error.code === 'memory_unavailable' ? 'memory-unavailable' : 'turn-failed',
    }))).catch(() => { /* The lease expires if the database was unavailable. */ }).finally(() => { active--; });
    return true;
  };
}

/** Publish separately from the failure transaction. A restart can recover any notice that has not been posted. */
export async function publishDeliveryFailure(tx: ProductQuery) {
  const [failure] = await tx.unsafe<{
    projectId: string; threadId: string; id: string; entryId: string; role: string; leadAssignmentId: string;
    requesterId: string; errorClass: string;
  }>(`
    select d.project_id as "projectId",d.thread_id as "threadId",d.id,d.entry_id as "entryId",a.role_key as role,
      c.team_lead_assignment_id as "leadAssignmentId",coalesce(e.author_user_id,h.author_id) as "requesterId",d.error_class as "errorClass"
    from bp_thread_deliveries d
    join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
    join bp_team_lead_threads h on (h.project_id,h.id)=(d.project_id,d.thread_id)
    join bp_project_chats c on (c.project_id,c.native_channel_id)=(h.project_id,h.channel_id)
    join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
    where d.state='Failed' and not exists (
      select 1 from bp_thread_entries notice where (notice.project_id,notice.thread_id)=(d.project_id,d.thread_id)
        and notice.author_kind='system' and notice.idempotency_key=d.id)
    order by d.updated_at,d.id limit 1`);
  if (!failure) return false;
  const config = await readEntryConfig(tx, failure.projectId);
  if (!config) return false;
  const result = await acceptEntry(tx, config, {
    projectId: failure.projectId, threadId: failure.threadId, author: { kind: 'system' },
    idempotencyKey: failure.id, answersEntryId: failure.entryId,
    summary: `The ${failure.role} assistant could not answer the referenced request (${failure.errorClass}).`,
    records: [{ type: 'failure-notice', payload: { bot: failure.role, requestEntryId: failure.entryId, errorClass: failure.errorClass } }],
    recipients: failure.role === config.leadRole ? [{ kind: 'user', userId: failure.requesterId }]
      : [{ kind: 'bot', assignmentId: failure.leadAssignmentId }],
  });
  return result.ok && result.created;
}
