import { ProductError, requireBotProject, type ProductActor, type ProductPermission, type ProductQuery } from "./access.js";
import { authorizedHistorySources, messageTime, messageVisibleTo } from "./project-history.js";

export type VerifiedNativeRun = { actorId: string; botId: string; runId?: string; threadId?: string; depth?: number;
  leadClaimId?: string;
  initiator?: { kind: string; id?: string }; handoff?: { key: string; owner: string } };

function sameInitiator(left: unknown, right: unknown) {
  const normalize = (value: unknown) => {
    if (value === undefined) return { kind: "person", id: undefined };
    if (value === null) return null;
    if (typeof value !== "object" || Array.isArray(value)) return null;
    const item = value as Record<string, unknown>;
    if (item.kind === "person" || item.kind === "deployment") return { kind: item.kind, id: undefined };
    if (!["routine", "responsibility", "memory", "handoff"].includes(item.kind as string) || typeof item.id !== "string" || !item.id) return null;
    return { kind: item.kind, id: item.id };
  };
  const a = normalize(left), b = normalize(right);
  return !!a && !!b && a.kind === b.kind && a.id === b.id;
}

/**
 * Accept only the assertion already verified by OpenBot's native callback boundary.
 * The caller must hold this transaction through the governed action. Delegated
 * runs use the signed source thread and must hold their active native handoff lease.
 */
export async function requireNativeBotContext(database: ProductQuery, actor: ProductActor, run: VerifiedNativeRun,
  permission: ProductPermission = "read", trustedAssignmentId?: string) {
  if (!run || run.actorId !== actor.id || typeof run.botId !== "string" || !run.botId ||
      typeof run.threadId !== "string" || !run.threadId) {
    throw new ProductError(404, "project_not_found", "Project not found.");
  }
  const delegated = run.handoff !== undefined;
  if (delegated) {
    if (!run.handoff || typeof run.handoff.key !== "string" || !run.handoff.key ||
        typeof run.handoff.owner !== "string" || !run.handoff.owner ||
        !Number.isInteger(run.depth) || (run.depth ?? 0) < 0) {
      throw new ProductError(404, "project_not_found", "Project not found.");
    }
    const [claim] = await database.unsafe<{ payload: Record<string, unknown> }>(`
      select payload from work_items where kind='bot.message' and key=$1 and claimed_by=$2
        and finished_at is null and lease_until > now() for share
    `, [run.handoff.key, run.handoff.owner]);
    const work = claim?.payload;
    if (!work || typeof work !== "object" || Array.isArray(work) || work.toBotId !== run.botId ||
        work.actorId !== actor.id || work.threadId !== run.threadId || work.depth !== run.depth ||
        typeof work.fromBotId !== "string" || !work.fromBotId || typeof work.runId !== "string" || !work.runId || typeof work.task !== "string" ||
        !sameInitiator(work.initiator, run.initiator)) {
      throw new ProductError(404, "project_not_found", "Project not found.");
    }
  }
  const direct = await database.unsafe<{ channelId: string }>(`
    select m.channel_id as "channelId" from intelligence_channel_mappings m
    join channel_agents ca on ca.channel_id=m.channel_id and ($4::boolean or ca.agent_id=$3)
    join channel_memberships cm on cm.channel_id=m.channel_id and cm.user_id=$2
    join channels ch on ch.id=m.channel_id and ch.deleted_at is null
    where m.thread_id=$1 and m.user_id=$2
      and (select count(*) from channel_agents all_agents where all_agents.channel_id=m.channel_id)=1
    for share of m,ca,cm,ch
  `, [run.threadId, actor.id, run.botId, delegated]);
  const group = await database.unsafe<{ channelId: string }>(`
    select t.channel_id as "channelId" from group_bot_threads t
    join channel_agents ca on ca.channel_id=t.channel_id and ca.agent_id=t.agent_id
    join channel_memberships cm on cm.channel_id=t.channel_id and cm.user_id=$2
    join channels ch on ch.id=t.channel_id and ch.deleted_at is null
    where t.thread_id=$1 and t.owner_user_id=$2 and ($4::boolean or t.agent_id=$3) for share of t,ca,cm,ch
  `, [run.threadId, actor.id, run.botId, delegated]);
  const channels = new Set([...direct, ...group].map(row => row.channelId));
  if (channels.size !== 1) throw new ProductError(404, "project_not_found", "Project not found.");
  const channelId = [...channels][0];
  const binding = await requireBotProject(database, actor, channelId, run.botId, permission, trustedAssignmentId);
  return { ...binding, channelId };
}

/** Raw project messages enter a Team Lead response only from the preceding rolling 24 hours. */
export const rawContextWindowMs = 24 * 60 * 60 * 1000;

export type RawContextMessage = {
  id: string; channelId: string; authorId: string | null; role: "user" | "assistant" | "system"; text: string;
  /** Timestamp from authoritative native server metadata, when the native record carries one. */
  nativeCreatedAt?: string | null;
  /** Message-level access. Absent means every member of the origin channel may read it. */
  visibleTo?: string[] | null;
};

/**
 * Record the server time of a Team Lead turn the first time it is seen and return it on every later
 * call. Retries and continuations pass the same key, so they reuse the original time and the
 * 24-hour window cannot slide. The time is never supplied by the model, a tool argument or the
 * browser. Call this when the turn starts, before assembling any provider input.
 */
export async function recordTurnCutoff(tx: ProductQuery, actor: ProductActor, run: VerifiedNativeRun, turnKey?: string) {
  const key = turnKey ?? run.runId;
  if (typeof key !== "string" || !key || key.length > 200) throw new ProductError(404, "project_not_found", "Project not found.");
  const context = await requireNativeBotContext(tx, actor, run, "read");
  // Only the project's Team Lead turn has a raw-history window.
  const [lead] = await tx.unsafe<{ id: string }>(`select a.id from bp_assignments a
    join bp_projects p on p.id=a.project_id
    join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
    where a.project_id=$1 and a.id=$2 and a.native_bot_id=$3 and a.role_key=b.definition#>>'{business,teamLeadRole}'
    for share of a,p,b`, [context.project.id, context.assignmentId, run.botId]);
  if (!lead) throw new ProductError(404, "project_not_found", "Project not found.");
  await tx.unsafe(`insert into bp_turn_cutoffs(actor_id,bot_id,thread_id,turn_key,project_id) values($1,$2,$3,$4,$5)
    on conflict do nothing`, [actor.id, run.botId, run.threadId, key, context.project.id]);
  const [row] = await tx.unsafe<{ projectId: string; ms: string }>(`select project_id as "projectId",floor(extract(epoch from turn_time)*1000)::bigint::text as ms
    from bp_turn_cutoffs where actor_id=$1 and bot_id=$2 and thread_id=$3 and turn_key=$4 for share`, [actor.id, run.botId, run.threadId, key]);
  // A turn key can never move to another project.
  if (!row || row.projectId !== context.project.id) throw new ProductError(409, "project_binding_changed", "The project conversation changed.");
  return { turnTimeMs: Number(row.ms), context };
}

/**
 * Choose the raw messages that may reach the provider for one Team Lead turn. Apply this to the final
 * candidate list, after any history resolution and immediately before the provider call. Each item
 * must come from an origin the actor can read now, be visible to the actor at message level, and carry
 * a trustworthy timestamp (native metadata or the server's message-time index; a disagreement between
 * the two is untrusted) inside [turn time - 24 hours, turn time], both ends included. The current
 * input is supplied explicitly and does not need a timestamp, but is still authorized. Everything
 * else, including messages of unknown age, is excluded from context and stays in the stored chat.
 */
export async function selectRawLeadContext(tx: ProductQuery, actor: ProductActor, run: VerifiedNativeRun,
  input: { messages: RawContextMessage[]; currentMessageId?: string; turnKey?: string }) {
  if (!input || !Array.isArray(input.messages) || input.messages.length > 5000 ||
      (input.currentMessageId !== undefined && (typeof input.currentMessageId !== "string" || !input.currentMessageId))) {
    throw new ProductError(404, "project_not_found", "Project not found.");
  }
  const { turnTimeMs, context } = await recordTurnCutoff(tx, actor, run, input.turnKey);
  const sources = await authorizedHistorySources(tx, actor, context.project.id);
  const candidates = input.messages.filter(message => message && typeof message.id === "string" && message.id && message.id.length <= 200 &&
    typeof message.channelId === "string" && sources.has(message.channelId) && messageVisibleTo(message, actor.id));
  const indexed = new Map<string, number>();
  if (candidates.length) {
    const rows = await tx.unsafe<{ channelId: string; messageId: string; ms: string }>(`select channel_id as "channelId",message_id as "messageId",
      floor(extract(epoch from created_at)*1000)::bigint::text as ms from bp_message_times
      where channel_id in (select jsonb_array_elements_text($1::text::jsonb)) and message_id in (select jsonb_array_elements_text($2::text::jsonb))`,
    [JSON.stringify([...new Set(candidates.map(message => message.channelId))]), JSON.stringify([...new Set(candidates.map(message => message.id))])]);
    for (const row of rows) indexed.set(`${row.channelId}\u0000${row.messageId}`, Number(row.ms));
  }
  const from = turnTimeMs - rawContextWindowMs;
  const selected = new Map<string, { message: RawContextMessage; time: number; current: boolean }>();
  for (const message of candidates) {
    const identity = `${message.channelId}\u0000${message.id}`;
    const native = messageTime(message.nativeCreatedAt), stored = indexed.get(identity);
    const time = native !== undefined && stored !== undefined && native !== stored ? undefined : native ?? stored;
    const current = message.id === input.currentMessageId;
    if (!current && (time === undefined || time < from || time > turnTimeMs)) continue;
    if (!selected.has(identity)) selected.set(identity, { message, time: time ?? turnTimeMs, current });
  }
  // Oldest first; the current input is always last among messages at the same instant.
  const messages = [...selected.values()].sort((a, b) => a.time - b.time || Number(a.current) - Number(b.current) || (a.message.channelId < b.message.channelId ? -1 : a.message.channelId > b.message.channelId ? 1 : a.message.id < b.message.id ? -1 : 1))
    .map(({ message, time }) => ({ conversationId: message.channelId, messageId: message.id, authorId: message.authorId, role: message.role,
      text: message.text, createdAt: new Date(time).toISOString() }));
  return { cutoff: { from, to: turnTimeMs }, messages, implicitReplay: false as const };
}

/**
 * Index the creation time of a message whose native record has no trustworthy timestamp. Server code
 * calls this when it first stores the message; the first value wins, and a time in the future is
 * rejected. This is a server-owned fact, never read from model or browser input.
 */
export async function recordMessageTime(tx: ProductQuery, channelId: string, messageId: string, createdAt: string, now = Date.now()) {
  const time = messageTime(createdAt);
  if (typeof channelId !== "string" || !channelId || channelId.length > 200 || typeof messageId !== "string" || !messageId || messageId.length > 200 ||
      time === undefined || time > now + 300000) throw new ProductError(404, "project_not_found", "Project not found.");
  await tx.unsafe("insert into bp_message_times(channel_id,message_id,created_at) values($1,$2,to_timestamp($3::double precision/1000.0)) on conflict do nothing", [channelId, messageId, time]);
}

/** The provider must receive exactly the bounded input; stored-thread replay would bypass the cutoff. */
export function assertExplicitProviderInput(call: { replay?: unknown; threadId?: unknown; previousResponseId?: unknown; conversationId?: unknown; resume?: unknown }) {
  if (!call || call.replay !== "none" || call.threadId || call.previousResponseId || call.conversationId || call.resume) {
    throw new ProductError(409, "implicit_replay_blocked", "The provider may not replay stored conversation history.");
  }
}
