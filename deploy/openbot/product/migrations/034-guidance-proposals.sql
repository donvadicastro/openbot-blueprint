-- Additive guidance metadata. Existing revisions keep their meaning through the defaults.
-- Revisions stay immutable; a correction appends a revision that points at the one it supersedes.
alter table bp_memory_revisions add column if not exists applicability text
  check (applicability is null or length(trim(applicability)) between 1 and 500);
alter table bp_memory_revisions add column if not exists kind text not null default 'feedback'
  check (kind in ('feedback', 'decision'));
alter table bp_memory_revisions add column if not exists decision_id text;
alter table bp_memory_revisions add column if not exists supersedes_revision integer;
-- A confirmed workflow decision is captured at most once per project.
create unique index if not exists bp_memory_decision_once on bp_memory_revisions(project_id, decision_id)
  where decision_id is not null;

-- Project rule or skill guidance changes. Immutable text (the proposal and its target) never changes;
-- only the decision state moves from Pending to a final state.
create table if not exists bp_guidance_proposals (
  project_id text not null,
  assignment_id text not null,
  id text not null,
  entry_id text not null,
  entry_revision integer not null check (entry_revision > 0),
  target_kind text not null check (target_kind in ('rule', 'skill')),
  target_key text not null check (target_key ~ '^[a-z0-9][a-z0-9._-]{0,99}$'),
  proposed_change text not null check (length(trim(proposed_change)) between 1 and 4000),
  base_revision integer not null check (base_revision >= 0),
  proposed_by text not null references users(id),
  required_permission text not null default 'manage' check (required_permission = 'manage'),
  state text not null default 'Pending' check (state in ('Pending', 'Applied', 'Rejected', 'Superseded')),
  decided_by text references users(id),
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (project_id, assignment_id, id),
  foreign key (project_id, assignment_id, entry_id, entry_revision)
    references bp_memory_revisions(project_id, assignment_id, entry_id, revision),
  check ((state = 'Pending' and decided_by is null and decided_at is null)
    or (state <> 'Pending' and decided_at is not null))
);
create index if not exists bp_guidance_proposals_pending on bp_guidance_proposals(project_id, assignment_id, created_at)
  where state = 'Pending';
create or replace function bp_preserve_guidance_proposal() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or old.state <> 'Pending' or
    (new.project_id, new.assignment_id, new.id, new.entry_id, new.entry_revision, new.target_kind, new.target_key,
     new.proposed_change, new.base_revision, new.proposed_by, new.required_permission, new.created_at)
    is distinct from
    (old.project_id, old.assignment_id, old.id, old.entry_id, old.entry_revision, old.target_kind, old.target_key,
     old.proposed_change, old.base_revision, old.proposed_by, old.required_permission, old.created_at) then
    raise exception 'guidance proposals cannot be changed' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists bp_guidance_proposal_immutable on bp_guidance_proposals;
create trigger bp_guidance_proposal_immutable before update or delete on bp_guidance_proposals
  for each row execute function bp_preserve_guidance_proposal();

-- Append-only project overlays. The primary key makes a stale base revision fail instead of overwrite.
create table if not exists bp_guidance_overlays (
  project_id text not null,
  assignment_id text not null,
  target_kind text not null check (target_kind in ('rule', 'skill')),
  target_key text not null,
  revision integer not null check (revision > 0),
  content text not null check (length(trim(content)) between 1 and 4000),
  proposal_id text not null,
  applied_by text not null references users(id),
  created_at timestamptz not null default now(),
  primary key (project_id, assignment_id, target_kind, target_key, revision),
  unique (project_id, assignment_id, proposal_id),
  foreign key (project_id, assignment_id, proposal_id) references bp_guidance_proposals(project_id, assignment_id, id)
);
drop trigger if exists bp_guidance_overlay_immutable on bp_guidance_overlays;
create trigger bp_guidance_overlay_immutable before update or delete on bp_guidance_overlays
  for each row execute function bp_immutable_record();

-- The server records the first time it observes a Team Lead turn. Retries and continuations of the
-- same turn reuse this time so the raw-history window never slides.
create table if not exists bp_turn_cutoffs (
  actor_id text not null references users(id),
  bot_id text not null,
  thread_id text not null,
  turn_key text not null,
  project_id text not null references bp_projects(id),
  turn_time timestamptz not null default now(),
  primary key (actor_id, bot_id, thread_id, turn_key)
);
drop trigger if exists bp_turn_cutoff_immutable on bp_turn_cutoffs;
create trigger bp_turn_cutoff_immutable before update or delete on bp_turn_cutoffs
  for each row execute function bp_immutable_record();

-- Server-owned message times for origins whose native metadata carries no trustworthy timestamp.
-- The first recorded time wins and is never rewritten.
create table if not exists bp_message_times (
  channel_id text not null,
  message_id text not null,
  created_at timestamptz not null,
  recorded_at timestamptz not null default now(),
  primary key (channel_id, message_id)
);
drop trigger if exists bp_message_time_immutable on bp_message_times;
create trigger bp_message_time_immutable before update or delete on bp_message_times
  for each row execute function bp_immutable_record();
