-- Verified user-facing conversations that may contribute to a project's chat.
-- The composite key keeps legacy bp_conversations rows and their work/feedback
-- foreign keys intact; a channel can be linked to only one project.
create table if not exists bp_chat_sources (
  project_id text not null,
  source_channel_id text not null,
  verified_at timestamptz not null default now(),
  primary key (project_id, source_channel_id),
  unique (source_channel_id),
  foreign key (project_id, source_channel_id) references bp_conversations(project_id, native_channel_id)
);

-- One canonical Team Lead channel per project, and one owner per canonical channel.
-- creation_key is the stable key used to reconcile native channel creation.
create table if not exists bp_project_chats (
  project_id text primary key references bp_projects(id),
  native_channel_id text not null,
  team_lead_assignment_id text not null,
  creation_key text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz not null default now(),
  unique (native_channel_id),
  unique (creation_key),
  foreign key (project_id, native_channel_id) references bp_chat_sources(project_id, source_channel_id),
  foreign key (project_id, team_lead_assignment_id) references bp_assignments(project_id, id)
);

-- Existing conversations were verified when they were created or imported.
insert into bp_chat_sources (project_id, source_channel_id)
select project_id, native_channel_id from bp_conversations
on conflict do nothing;

-- Keep a single existing eligible Team Lead channel per project, selected by
-- stable creation-time and channel ID ordering.
insert into bp_project_chats (project_id, native_channel_id, team_lead_assignment_id, creation_key)
select distinct on (c.project_id) c.project_id, c.native_channel_id, c.team_lead_assignment_id, 'team-lead:' || c.project_id
from bp_conversations c
join bp_assignments a on a.project_id = c.project_id and a.id = c.team_lead_assignment_id
join channel_agents ca on ca.channel_id = c.native_channel_id and ca.agent_id = a.native_bot_id
join channels ch on ch.id = c.native_channel_id and ch.deleted_at is null
order by c.project_id, c.created_at, c.native_channel_id
on conflict do nothing;
