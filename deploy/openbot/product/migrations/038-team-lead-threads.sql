create unique index if not exists bp_project_chats_project_channel
  on bp_project_chats(project_id, native_channel_id);

create table if not exists bp_team_lead_threads (
  project_id text not null,
  id text not null,
  channel_id text not null,
  root_message_id text not null check (length(root_message_id) between 1 and 200),
  author_id text not null references users(id),
  created_at timestamptz not null default now(),
  primary key(project_id, id),
  unique(project_id, channel_id, id),
  unique(project_id, channel_id, root_message_id),
  foreign key(project_id, channel_id) references bp_project_chats(project_id, native_channel_id)
);

create index if not exists bp_team_lead_threads_timeline on bp_team_lead_threads(project_id, channel_id, created_at desc, id desc);

create table if not exists bp_team_lead_thread_messages (
  project_id text not null,
  channel_id text not null,
  thread_id text not null,
  message_id text not null check (length(message_id) between 1 and 200),
  author_id text not null references users(id),
  body text not null check (length(trim(body)) between 1 and 20000),
  message_digest text not null check (message_digest ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null,
  primary key(project_id, channel_id, message_id),
  unique(project_id, channel_id, thread_id, message_id),
  foreign key(project_id, channel_id, thread_id) references bp_team_lead_threads(project_id, channel_id, id)
);

create index if not exists bp_team_lead_thread_messages_timeline
  on bp_team_lead_thread_messages(project_id, channel_id, thread_id, created_at, message_id);

create table if not exists bp_team_lead_turns (
  project_id text not null,
  channel_id text not null,
  thread_id text not null,
  message_id text not null,
  run_id text not null check (length(run_id) between 1 and 200),
  bot_id text not null,
  turn_cutoff timestamptz not null,
  primary key(project_id, run_id),
  unique(project_id, channel_id, message_id),
  foreign key(project_id, channel_id, thread_id, message_id)
    references bp_team_lead_thread_messages(project_id, channel_id, thread_id, message_id)
);

create table if not exists bp_team_lead_thread_work (
  project_id text not null,
  thread_id text not null,
  work_item_id text not null,
  created_at timestamptz not null default now(),
  primary key(project_id, thread_id),
  unique(project_id, work_item_id),
  foreign key(project_id, thread_id) references bp_team_lead_threads(project_id, id),
  foreign key(project_id, work_item_id) references bp_work_items(project_id, id)
);

create table if not exists bp_team_lead_turn_intents (
  project_id text not null,
  run_id text not null,
  state text not null default 'Pending' check (state in ('Pending','Running','Answered','Failed')),
  attempts integer not null default 0 check (attempts>=0),
  claim_id text,
  lease_until timestamptz,
  answer text check (length(answer) between 1 and 64000),
  next_attempt_at timestamptz not null default now(),
  primary key(project_id,run_id),
  check ((claim_id is not null and lease_until is not null) = (state='Running')),
  check ((answer is not null) = (state='Answered')),
  foreign key(project_id,run_id) references bp_team_lead_turns(project_id,run_id)
);

create index if not exists bp_team_lead_turn_intents_pending
  on bp_team_lead_turn_intents(next_attempt_at) where state='Pending';

create table if not exists bp_team_lead_thread_references (
  project_id text not null,
  thread_id text not null,
  source_thread_id text not null,
  source_kind text not null check (source_kind in ('decision','artifact-revision')),
  source_run_id text not null,
  source_id text not null check (length(source_id) between 1 and 200),
  purpose text not null check (length(trim(purpose)) between 1 and 1000),
  recorded_by text not null references users(id),
  created_at timestamptz not null default now(),
  primary key(project_id, thread_id, source_thread_id, source_kind, source_run_id, source_id),
  check (thread_id <> source_thread_id),
  foreign key(project_id, thread_id) references bp_team_lead_threads(project_id, id),
  foreign key(project_id, source_thread_id) references bp_team_lead_threads(project_id, id),
  foreign key(project_id, source_run_id) references bp_workflow_runs(project_id, id)
);

drop trigger if exists bp_team_lead_threads_immutable on bp_team_lead_threads;
create trigger bp_team_lead_threads_immutable before update or delete on bp_team_lead_threads
  for each row execute function bp_immutable_record();
drop trigger if exists bp_team_lead_thread_messages_immutable on bp_team_lead_thread_messages;
create trigger bp_team_lead_thread_messages_immutable before update or delete on bp_team_lead_thread_messages
  for each row execute function bp_immutable_record();
drop trigger if exists bp_team_lead_turns_immutable on bp_team_lead_turns;
create trigger bp_team_lead_turns_immutable before update or delete on bp_team_lead_turns
  for each row execute function bp_immutable_record();
drop trigger if exists bp_team_lead_thread_work_immutable on bp_team_lead_thread_work;
create trigger bp_team_lead_thread_work_immutable before update or delete on bp_team_lead_thread_work
  for each row execute function bp_immutable_record();
drop trigger if exists bp_team_lead_thread_references_immutable on bp_team_lead_thread_references;
create trigger bp_team_lead_thread_references_immutable before update or delete on bp_team_lead_thread_references
  for each row execute function bp_immutable_record();
