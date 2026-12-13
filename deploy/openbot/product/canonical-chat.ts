import type { ProductActor, ProductQuery } from "./access.js";
import { ProductError } from "./access.js";

export type CanonicalChatCreator = (input: { projectId: string; assignmentId: string; nativeBotId: string }) => Promise<void>;

/**
 * Subquery returning the Team Lead channel a member may open for a project.
 * The caller must already restrict the project to one the user may read. The
 * canonical binding wins; a historical conversation the member still belongs to
 * is the fallback so existing authorized routes keep working.
 */
export function authorizedTeamLeadChannelSql(project: string, user: string, teamLeadRole: string) {
  return `(select c.native_channel_id from bp_conversations c
    join bp_assignments a on a.project_id=c.project_id and a.id=c.team_lead_assignment_id and a.role_key=${teamLeadRole}
    join channel_agents ca on ca.channel_id=c.native_channel_id and ca.agent_id=a.native_bot_id
    join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=${user}
    join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
    left join bp_project_chats pc on pc.project_id=c.project_id and pc.native_channel_id=c.native_channel_id
    where c.project_id=${project}
    order by (pc.native_channel_id is not null) desc, c.created_at, c.native_channel_id limit 1)`;
}

/** Return the channel only when the actor currently has project read access and channel membership. */
export async function authorizedTeamLeadChannel(database: ProductQuery, actor: ProductActor, projectId: string, teamLeadRole: string) {
  const [row] = await database.unsafe<{ channelId: string | null }>(`
    select ${authorizedTeamLeadChannelSql("p.id", "$2", "$3")} as "channelId"
    from bp_projects p join bp_memberships m on m.project_id=p.id and m.user_id=$2 and 'read'=any(m.permissions)
    where p.id=$1`, [projectId, actor.id, teamLeadRole]);
  return row?.channelId ?? null;
}

/** Link a verified user-facing conversation to its project; it never reassigns a channel. */
export async function linkVerifiedSource(transaction: ProductQuery, projectId: string, channelId: string) {
  const [source] = await transaction.unsafe<{ projectId: string }>(`
    insert into bp_chat_sources(project_id,source_channel_id) values($1,$2)
    on conflict(source_channel_id) do update set source_channel_id=excluded.source_channel_id
    returning project_id as "projectId"`, [projectId, channelId]);
  if (!source || source.projectId !== projectId) {
    throw new ProductError(409, "legacy_project_conflict", "A previous conversation belongs to another project.");
  }
}

const eligibleSql = `
  select c.native_channel_id as "channelId", c.team_lead_assignment_id as "assignmentId"
  from bp_conversations c
  join bp_assignments a on a.project_id=c.project_id and a.id=c.team_lead_assignment_id and a.role_key=$2
  join channel_agents ca on ca.channel_id=c.native_channel_id and ca.agent_id=a.native_bot_id
  join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
  left join bp_project_chats pc on pc.project_id=c.project_id and pc.native_channel_id=c.native_channel_id
  where c.project_id=$1
  order by (pc.native_channel_id is not null) desc, c.created_at, c.native_channel_id limit 1`;

/**
 * Resolve the single canonical Team Lead channel for a project. Run inside a
 * transaction: the project-scoped lock serializes concurrent requests, an
 * eligible existing binding is reused, and native creation happens at most once
 * per project (the stable key `team-lead:<project>` identifies its result).
 * Historical memberships and conversation rows are never modified.
 */
export async function ensureCanonicalChat(transaction: ProductQuery, input: {
  projectId: string; archived: boolean; teamLeadRole: string; create?: CanonicalChatCreator;
}): Promise<string> {
  await transaction.unsafe("select pg_advisory_xact_lock(hashtextextended($1,0))", [`team-lead:${input.projectId}`]);
  let [selected] = await transaction.unsafe<{ channelId: string; assignmentId: string }>(eligibleSql, [input.projectId, input.teamLeadRole]);
  if (!selected) {
    // An archived project may not start new native work, including a channel.
    if (input.archived) throw new ProductError(409, "project_archived", "This project is archived.");
    const [assignment] = await transaction.unsafe<{ id: string; nativeBotId: string }>(
      'select id,native_bot_id as "nativeBotId" from bp_assignments where project_id=$1 and role_key=$2', [input.projectId, input.teamLeadRole]);
    if (!assignment || !input.create) {
      throw new ProductError(409, "team_lead_unavailable", "The Team Lead conversation is not available. Retry project creation.");
    }
    await input.create({ projectId: input.projectId, assignmentId: assignment.id, nativeBotId: assignment.nativeBotId });
    [selected] = await transaction.unsafe<{ channelId: string; assignmentId: string }>(eligibleSql, [input.projectId, input.teamLeadRole]);
    if (!selected) throw new ProductError(409, "team_lead_unavailable", "The Team Lead conversation could not be linked. Retry project creation.");
  }
  await linkVerifiedSource(transaction, input.projectId, selected.channelId);
  await transaction.unsafe(`
    insert into bp_project_chats(project_id,native_channel_id,team_lead_assignment_id,creation_key) values($1,$2,$3,$4)
    on conflict(project_id) do update set native_channel_id=excluded.native_channel_id,
      team_lead_assignment_id=excluded.team_lead_assignment_id,resolved_at=now()
    where bp_project_chats.native_channel_id<>excluded.native_channel_id`,
  [input.projectId, selected.channelId, selected.assignmentId, `team-lead:${input.projectId}`]);
  return selected.channelId;
}
