import { randomUUID } from "node:crypto";
import { ProductError, type ProductQuery } from "./access.js";
import { contentDigest, type JsonValue } from "./store.js";
import {
  checkMessage, MESSAGE_LIMITS, type MessageContext, type MessageRecord, type Principal, type Recipient, type Rejection, type RejectionCode,
} from "./message-types.js";
import { DEFAULT_MESSAGE_LIMITS, type MessageLimits, type MessageType } from "./contract/types.js";

/**
 * The append-only thread entry log. Every message in a thread is an entry with named recipients and an optional typed
 * payload. A bot runs only from a delivery, and a delivery exists only for a bot that an entry names.
 */

export type EntryAuthor = { kind: "user"; userId: string } | { kind: "bot"; assignmentId: string; role: string } | { kind: "system" };
export type EntryRecipient = { kind: "bot"; assignmentId: string } | { kind: "user"; userId: string };
type ArtifactRef = { artifactId: string; revisionId: string };

export interface EntryConfig {
  types: MessageType[];
  roles: string[];
  leadRole: string;
  limits: Partial<MessageLimits>;
}

export interface EntryInput {
  projectId: string;
  threadId: string;
  entryId?: string;
  /** A repeat of the same key by the same author returns the existing entry. */
  idempotencyKey?: string;
  author: EntryAuthor;
  recipients: EntryRecipient[];
  summary: string;
  records?: MessageRecord[];
  artifacts?: ArtifactRef[];
  answersEntryId?: string;
  originalEntryId?: string;
  context?: MessageContext;
  /** Set when the entry mirrors an earlier record. Mirroring happens once. */
  legacy?: { source: "lead-message" | "specialist-message"; id: string };
  /** False while an earlier turn queue still runs the turn for this entry. */
  deliver?: boolean;
  /** Set on a reminder delivery that names the request it repeats. */
  reminderOf?: string;
}

export type EntryRejectionCode = RejectionCode | "addressing-refused" | "cap-reached";
export type EntryRejection = { code: EntryRejectionCode; rule: string };
export type AcceptedEntry = { ok: true; entryId: string; created: boolean; deliveryIds: string[] };
export type RejectedEntry = { ok: false; rejection: EntryRejection; noticeEntryId: string };

const validId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(id);
const refOf = (author: EntryAuthor) => author.kind === "user" ? author.userId : author.kind === "bot" ? author.assignmentId : "";

/** Reads the message types, roles, lead role, and limits from the blueprint version the project runs. Returns null for a blueprint without an operating contract. */
export async function readEntryConfig(tx: ProductQuery, projectId: string): Promise<EntryConfig | null> {
  const [row] = await tx.unsafe<{ definition: { business?: { teamLeadRole: string; roles: { id: string }[]; messageTypes?: MessageType[]; messageLimits?: MessageLimits } } }>(`
    /*config:read*/ select b.definition from bp_projects p
    join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
  const business = row?.definition.business;
  // A blueprint published before the operating contract has no entry log to configure
  if (!business) return null;
  return { types: business.messageTypes ?? [], roles: business.roles.map(role => role.id), leadRole: business.teamLeadRole, limits: { ...DEFAULT_MESSAGE_LIMITS, ...business.messageLimits } };
}

/** Writes one entry with its recipients and deliveries, or rejects the message and posts a system notice that names the rule. */
export async function acceptEntry(tx: ProductQuery, config: EntryConfig, input: EntryInput): Promise<AcceptedEntry | RejectedEntry> {
  if (!validId(input.projectId) || !validId(input.threadId) || (input.entryId !== undefined && !validId(input.entryId)) ||
      (input.idempotencyKey !== undefined && !validId(input.idempotencyKey)) || !input.recipients.length) {
    throw new ProductError(422, "invalid_thread_entry", "Name at least one recipient for the message.");
  }
  const { projectId, threadId } = input;
  await tx.unsafe("/*lock*/ select pg_advisory_xact_lock(hashtextextended($1,0))", [`thread-entries:${projectId}:${threadId}`]);
  const [thread] = await tx.unsafe<{ id: string }>("/*thread:read*/ select id from bp_team_lead_threads where project_id=$1 and id=$2 for share", [projectId, threadId]);
  if (!thread) throw new ProductError(404, "thread_not_found", "Team Lead thread not found.");

  const records = input.records ?? [], artifacts = input.artifacts ?? [];
  const digest = contentDigest([input.author.kind, refOf(input.author), threadId, input.summary, records as unknown as JsonValue, artifacts as unknown as JsonValue,
    input.recipients.map(item => item.kind === "bot" ? `bot:${item.assignmentId}` : `user:${item.userId}`).sort(), input.answersEntryId ?? null, input.originalEntryId ?? null]);

  // A replayed message returns the entry it created
  const existing = await findExisting(tx, input);
  if (existing) {
    if (existing.digest !== digest) throw new ProductError(409, "thread_entry_conflict", "This message ID already identifies a different send.");
    return { ok: true, entryId: existing.entryId, created: false, deliveryIds: [] };
  }

  const roster = await readRoster(tx, projectId, [...input.recipients.flatMap(item => item.kind === "bot" ? [item.assignmentId] : []), ...(input.author.kind === "bot" ? [input.author.assignmentId] : [])]);
  const recipients = input.recipients.map(item => item.kind === "user" ? { ...item, role: "" } : { ...item, role: roster.get(item.assignmentId) ?? "" });
  if (recipients.some(item => item.kind === "bot" && !item.role)) {
    return reject(tx, config, input, roster, { code: "addressing-refused", rule: "Name only assistants that belong to this project." });
  }

  // A system entry is written by the server. Every other author passes the checks below.
  if (input.author.kind !== "system") {
    const participants = new Set(await readParticipants(tx, projectId, threadId));
    const failure = await check(tx, config, input, recipients, participants);
    if (failure) return reject(tx, config, input, roster, failure);
  }

  const entryId = input.entryId ?? randomUUID();
  await tx.unsafe(`/*entry:insert*/ insert into bp_thread_entries(project_id,thread_id,entry_id,author_kind,author_user_id,author_assignment_id,author_role,summary,
      records,artifacts,answers_entry_id,original_entry_id,entry_digest,idempotency_key,legacy_source,legacy_id)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9::text::jsonb,$10::text::jsonb,$11,$12,$13,$14,$15,$16)`,
  [projectId, threadId, entryId, input.author.kind, input.author.kind === "user" ? input.author.userId : null,
    input.author.kind === "bot" ? input.author.assignmentId : null, input.author.kind === "bot" ? input.author.role : null,
    input.summary.trim(), JSON.stringify(records), JSON.stringify(artifacts), input.answersEntryId ?? null, input.originalEntryId ?? null,
    digest, input.idempotencyKey ?? null, input.legacy?.source ?? null, input.legacy?.id ?? null]);
  const deliveryIds = await addRecipients(tx, config, input, entryId, recipients);
  return { ok: true, entryId, created: true, deliveryIds };
}

async function findExisting(tx: ProductQuery, input: EntryInput) {
  if (input.legacy) {
    const [row] = await tx.unsafe<{ entryId: string; digest: string }>(`/*entry:legacy*/ select entry_id as "entryId",entry_digest as digest
      from bp_thread_entries where project_id=$1 and legacy_source=$2 and legacy_id=$3`, [input.projectId, input.legacy.source, input.legacy.id]);
    return row;
  }
  if (!input.idempotencyKey) return undefined;
  const [row] = await tx.unsafe<{ entryId: string; digest: string }>(`/*entry:replay*/ select entry_id as "entryId",entry_digest as digest
    from bp_thread_entries where project_id=$1 and thread_id=$2 and author_kind=$3 and coalesce(author_user_id,author_assignment_id,'')=$4 and idempotency_key=$5`,
  [input.projectId, input.threadId, input.author.kind, refOf(input.author), input.idempotencyKey]);
  return row;
}

async function readRoster(tx: ProductQuery, projectId: string, ids: string[]) {
  const rows = await tx.unsafe<{ id: string; role: string }>(`/*roster:read*/ select id,role_key as role from bp_assignments
    where project_id=$1 and id in (select jsonb_array_elements_text($2::text::jsonb))`, [projectId, JSON.stringify([...new Set(ids)])]);
  return new Map(rows.map(row => [row.id, row.role]));
}

/** Roles that take part in an open stage round of the thread. */
async function readParticipants(tx: ProductQuery, projectId: string, threadId: string) {
  const rows = await tx.unsafe<{ role: string }>(`/*round:participants*/ select distinct p.role from bp_stage_participants p
    join bp_stage_rounds r on (r.project_id,r.thread_id,r.stage,r.round)=(p.project_id,p.thread_id,p.stage,p.round)
    where p.project_id=$1 and p.thread_id=$2 and r.closed_at is null and p.state in ('awaiting','scored')`, [projectId, threadId]);
  return rows.map(row => row.role);
}

type Resolved = EntryRecipient & { role: string };

/** Message checks, addressing rules, and caps. The first failure wins. */
async function check(tx: ProductQuery, config: EntryConfig, input: EntryInput, recipients: Resolved[], participants: Set<string>): Promise<EntryRejection | null> {
  const sender: Principal = input.author.kind === "user" ? { kind: "user" } : input.author.kind === "bot" ? { kind: "bot", role: input.author.role } : { kind: "system" };
  const named: Recipient[] = recipients.map(item => item.kind === "user" ? { kind: "user" } : { kind: "bot", role: item.role });
  const limits = { maxRecords: config.limits.maxRecords ?? MESSAGE_LIMITS.maxRecords, maxPayloadBytes: config.limits.maxPayloadBytes ?? MESSAGE_LIMITS.maxPayloadBytes };
  const result = checkMessage({
    types: config.types, roles: config.roles, sender, recipients: named, summary: input.summary, records: input.records ?? [], limits,
    context: { participants: [...participants], ...input.context },
  });
  if (!result.ok) return rejectionOf(result);

  // Specialists address each other only inside the current round. TEAM_LEAD and the user can address any assistant of the project.
  if (input.author.kind === "bot" && input.author.role !== config.leadRole) {
    const outsiders = recipients.filter(item => item.kind === "bot" && item.role !== config.leadRole && !(participants.has(item.role) && participants.has((input.author as { role: string }).role)));
    if (outsiders.length) return { code: "addressing-refused", rule: "Only participants of the current stage round can address each other. Ask TEAM_LEAD to add a participant first." };
  }

  if (input.author.kind === "bot") {
    const perDelivery = config.limits.maxPerDelivery ?? 8;
    const [count] = await tx.unsafe<{ count: string }>(`/*caps:delivery*/ select count(*) from bp_thread_entries
      where project_id=$1 and thread_id=$2 and author_assignment_id=$3 and answers_entry_id is not distinct from $4`,
    [input.projectId, input.threadId, input.author.assignmentId, input.answersEntryId ?? null]);
    if (Number(count?.count ?? 0) >= perDelivery) return { code: "cap-reached", rule: `A bot may send at most ${perDelivery} messages while answering one request.` };
    if (input.author.role !== config.leadRole && recipients.some(item => item.kind === "bot" && item.role !== config.leadRole)) {
      const perRound = config.limits.maxBotEntriesPerRound ?? 40;
      const [round] = await tx.unsafe<{ count: string }>(`/*caps:round*/ select count(distinct e.entry_id) from bp_thread_entries e
        join bp_thread_entry_recipients r on (r.project_id,r.thread_id,r.entry_id)=(e.project_id,e.thread_id,e.entry_id)
        join bp_stage_rounds sr on sr.project_id=e.project_id and sr.thread_id=e.thread_id and sr.closed_at is null and e.created_at>=sr.opened_at
        where e.project_id=$1 and e.thread_id=$2 and e.author_kind='bot' and e.author_role<>$3 and r.recipient_kind='bot' and r.recipient_role<>$3`,
      [input.projectId, input.threadId, config.leadRole]);
      if (Number(round?.count ?? 0) >= perRound) return { code: "cap-reached", rule: `Bots may send at most ${perRound} messages to each other in one stage round.` };
    }
  }
  return null;
}

const rejectionOf = (result: Rejection): EntryRejection => ({ code: result.code, rule: result.rule });

/** A system entry wakes only a named TEAM_LEAD. A bot or user it names reads it in the thread. */
async function addRecipients(tx: ProductQuery, config: EntryConfig, input: EntryInput, entryId: string, recipients: Resolved[]) {
  const deliveryIds: string[] = [];
  for (const recipient of recipients) {
    const ref = recipient.kind === "user" ? recipient.userId : recipient.assignmentId;
    await tx.unsafe(`/*recipient:insert*/ insert into bp_thread_entry_recipients(project_id,thread_id,entry_id,recipient_kind,recipient_ref,recipient_role)
      values($1,$2,$3,$4,$5,$6)`, [input.projectId, input.threadId, entryId, recipient.kind, ref, recipient.kind === "bot" ? recipient.role : null]);
    if (recipient.kind !== "bot" || input.deliver === false) continue;
    if (input.author.kind === "bot" && input.author.assignmentId === recipient.assignmentId) continue;
    if (input.author.kind === "system" && recipient.role !== config.leadRole) continue;
    const id = randomUUID();
    await tx.unsafe(`/*delivery:insert*/ insert into bp_thread_deliveries(project_id,id,thread_id,entry_id,recipient_assignment_id,reminder_of_entry_id)
      values($1,$2,$3,$4,$5,$6)`, [input.projectId, id, input.threadId, entryId, recipient.assignmentId, input.reminderOf ?? null]);
    deliveryIds.push(id);
  }
  return deliveryIds;
}

/** Writes nothing for the rejected message. Posts a system notice to the sender, or to TEAM_LEAD when a cap is reached. */
async function reject(tx: ProductQuery, config: EntryConfig, input: EntryInput, roster: Map<string, string>, rejection: EntryRejection): Promise<RejectedEntry> {
  const lead = await findLead(tx, input.projectId, config.leadRole, roster);
  const toSender: EntryRecipient[] = input.author.kind === "user" ? [{ kind: "user", userId: input.author.userId }]
    : input.author.kind === "bot" ? [{ kind: "bot", assignmentId: input.author.assignmentId }] : [];
  const recipients = rejection.code === "cap-reached" && lead ? [{ kind: "bot" as const, assignmentId: lead }] : toSender;
  const who = input.author.kind === "bot" ? `The ${input.author.role} assistant` : input.author.kind === "user" ? "Your" : "The system";
  const summary = `${who}'s message was not recorded. ${rejection.rule}`;
  const notice = await acceptEntry(tx, config, {
    projectId: input.projectId, threadId: input.threadId, author: { kind: "system" }, recipients, summary,
    answersEntryId: input.answersEntryId,
  });
  if (!notice.ok) throw new ProductError(409, "thread_notice_failed", "The notice could not be recorded.");
  return { ok: false, rejection, noticeEntryId: notice.entryId };
}

async function findLead(tx: ProductQuery, projectId: string, leadRole: string, known: Map<string, string>) {
  for (const [id, role] of known) if (role === leadRole) return id;
  const [row] = await tx.unsafe<{ id: string }>(`/*lead:read*/ select id from bp_assignments where project_id=$1 and role_key=$2 order by id limit 1`, [projectId, leadRole]);
  return row?.id;
}

/** Mirrors ingress and creates a Lead delivery for blueprints that opt in to typed thread messages. */
export async function mirrorUserMessage(tx: ProductQuery, config: EntryConfig, input: {
  projectId: string; threadId: string; userId: string; leadAssignmentId: string; messageId: string; text: string;
}) {
  const result = await acceptEntry(tx, config, {
    projectId: input.projectId, threadId: input.threadId, entryId: undefined, author: { kind: "user", userId: input.userId },
    recipients: [{ kind: "bot", assignmentId: input.leadAssignmentId }], summary: input.text,
    legacy: { source: "lead-message", id: input.messageId }, deliver: config.types.length > 0,
  });
  if (!result.ok) throw new ProductError(422, "invalid_thread_entry", result.rejection.rule);
  return result;
}

export interface ThreadEntryView {
  id: string;
  authorKind: "user" | "bot" | "system";
  authorName: string;
  authorRole: string | null;
  summary: string;
  records: MessageRecord[];
  artifacts: ArtifactRef[];
  answersEntryId: string | null;
  originalEntryId: string | null;
  legacyId: string | null;
  createdAt: string;
  recipients: { kind: "bot" | "user"; role: string | null }[];
}

/** The entries of a thread with who each one names and its typed records. The caller has already authorized the reader. */
export async function readThreadEntries(tx: ProductQuery, projectId: string, threadId: string, limit = 200): Promise<ThreadEntryView[]> {
  return tx.unsafe<ThreadEntryView>(`/*entries:read*/ select * from (
      select e.entry_id as id,e.author_kind as "authorKind",
        coalesce(nullif(trim(u.name),''),case e.author_kind when 'system' then 'System' else initcap(e.author_role) end,'Project member') as "authorName",
        e.author_role as "authorRole",e.summary,e.records,e.artifacts,e.answers_entry_id as "answersEntryId",
        e.original_entry_id as "originalEntryId",e.legacy_id as "legacyId",e.created_at as "createdAt",
        coalesce((select jsonb_agg(jsonb_build_object('kind',r.recipient_kind,'role',r.recipient_role) order by r.recipient_kind,r.recipient_ref)
          from bp_thread_entry_recipients r where (r.project_id,r.thread_id,r.entry_id)=(e.project_id,e.thread_id,e.entry_id)),'[]'::jsonb) as recipients
      from bp_thread_entries e left join users u on u.id=e.author_user_id
      where e.project_id=$1 and e.thread_id=$2 order by e.created_at desc,e.entry_id desc limit $3::integer
    ) recent order by "createdAt",id`, [projectId, threadId, limit]);
}
