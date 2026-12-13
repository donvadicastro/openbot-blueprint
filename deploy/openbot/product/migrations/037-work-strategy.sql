-- Work strategy: append-only revisions per work item, a compare-and-set head, project-qualified
-- links to requests and attempts, and the same-chat notice for each revision. Additive only: no
-- existing table or row changes. Runs without a head keep the behavior they had before this feature.

-- One immutable revision. The plan the revision governs is named by run and plan digest, so a
-- run's pinned plan and its finalized attempts keep their original identity when the strategy moves.
create table if not exists bp_work_strategy_revisions (
  project_id text not null,
  work_item_id text not null,
  revision integer not null check (revision >= 1),
  superseded_revision integer,
  -- The run this revision governs, and the earlier run it continues when remaining work moved to a successor.
  run_id text not null,
  successor_of_run_id text,
  plan_digest text not null check (plan_digest ~ '^[a-f0-9]{64}$'),
  origin text not null check (origin in ('lead', 'system')),
  route text not null check (route in ('sandbox', 'development-target', 'none')),
  rationale text not null check (length(trim(rationale)) between 1 and 4000),
  -- Blockers and verification measures as recorded by the Lead, and the validated phase entries.
  blockers jsonb not null default '[]'::jsonb check (jsonb_typeof(blockers) = 'array'),
  verification jsonb not null default '{}'::jsonb check (jsonb_typeof(verification) = 'object'),
  phases jsonb not null check (jsonb_typeof(phases) = 'array'),
  -- Revisions of the checked inputs the entries were validated against (readiness, artifacts, grants).
  checked jsonb not null check (jsonb_typeof(checked) = 'object'),
  checked_digest text not null check (checked_digest ~ '^[a-f0-9]{64}$'),
  proposal_digest text not null check (proposal_digest ~ '^[a-f0-9]{64}$'),
  lead_assignment_id text,
  lead_bot_id text,
  lead_run_id text,
  created_at timestamptz not null default now(),
  primary key (project_id, work_item_id, revision),
  foreign key (project_id, work_item_id) references bp_work_items(project_id, id),
  foreign key (project_id, run_id) references bp_workflow_runs(project_id, id),
  foreign key (project_id, successor_of_run_id) references bp_workflow_runs(project_id, id),
  foreign key (project_id, work_item_id, superseded_revision) references bp_work_strategy_revisions(project_id, work_item_id, revision),
  check ((revision = 1 and superseded_revision is null) or superseded_revision = revision - 1),
  check (origin <> 'lead' or (lead_assignment_id is not null and lead_bot_id is not null and lead_run_id is not null))
);
create index if not exists bp_work_strategy_revisions_run on bp_work_strategy_revisions(project_id, run_id);
drop trigger if exists bp_work_strategy_revision_immutable on bp_work_strategy_revisions;
create trigger bp_work_strategy_revision_immutable before update or delete on bp_work_strategy_revisions
  for each row execute function bp_immutable_record();

-- The compare-and-set pointer to the current revision. Publication moves it only from the revision
-- the author read, so two authors cannot both supersede the same base.
create table if not exists bp_work_strategies (
  project_id text not null,
  work_item_id text not null,
  current_revision integer not null check (current_revision >= 1),
  updated_at timestamptz not null default now(),
  -- When the checked inputs were last compared with the current revision. Bookkeeping only.
  reviewed_at timestamptz not null default now(),
  primary key (project_id, work_item_id),
  foreign key (project_id, work_item_id, current_revision) references bp_work_strategy_revisions(project_id, work_item_id, revision)
);
create or replace function bp_preserve_work_strategy_head() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or new.current_revision not in (old.current_revision, old.current_revision + 1) or
    (new.project_id, new.work_item_id) is distinct from (old.project_id, old.work_item_id) then
    raise exception 'a work strategy moves forward one revision at a time' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists bp_work_strategy_head_forward on bp_work_strategies;
create trigger bp_work_strategy_head_forward before update or delete on bp_work_strategies
  for each row execute function bp_preserve_work_strategy_head();

-- Project-qualified links from a revision to the requests and attempts admitted under it. A link
-- never moves, so completed attempts and their outputs stay addressable under the original revision.
create table if not exists bp_strategy_links (
  project_id text not null,
  work_item_id text not null,
  revision integer not null,
  link_key text not null check (length(link_key) between 1 and 500),
  kind text not null check (kind in ('request', 'attempt')),
  request_id text,
  run_id text,
  occurrence_id text,
  attempt integer,
  created_at timestamptz not null default now(),
  primary key (project_id, link_key),
  foreign key (project_id, work_item_id, revision) references bp_work_strategy_revisions(project_id, work_item_id, revision),
  foreign key (project_id, request_id) references bp_lead_requests(project_id, id),
  foreign key (project_id, run_id, occurrence_id, attempt) references bp_action_attempts(project_id, run_id, occurrence_id, attempt),
  check ((kind = 'request' and request_id is not null and attempt is null) or
    (kind = 'attempt' and request_id is null and run_id is not null and occurrence_id is not null and attempt is not null))
);
create index if not exists bp_strategy_links_revision on bp_strategy_links(project_id, work_item_id, revision);
drop trigger if exists bp_strategy_link_immutable on bp_strategy_links;
create trigger bp_strategy_link_immutable before update or delete on bp_strategy_links
  for each row execute function bp_immutable_record();

-- The same-chat explanation of each revision. Pending until a channel the requester can read is
-- chosen; a Published notice is part of authorized chat reads and never changes. Affected work
-- is admitted only after the current revision's notice is Published.
create table if not exists bp_strategy_notices (
  project_id text not null,
  work_item_id text not null,
  revision integer not null,
  channel_id text,
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  state text not null default 'Pending' check (state in ('Pending', 'Published')),
  notice_failures integer not null default 0,
  notice_next_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  published_at timestamptz,
  primary key (project_id, work_item_id, revision),
  foreign key (project_id, work_item_id, revision) references bp_work_strategy_revisions(project_id, work_item_id, revision),
  foreign key (project_id, channel_id) references bp_conversations(project_id, native_channel_id),
  check ((state = 'Pending' and published_at is null) or (state = 'Published' and channel_id is not null and published_at is not null))
);
create index if not exists bp_strategy_notices_channel on bp_strategy_notices(project_id, channel_id, published_at)
  where state = 'Published';
create index if not exists bp_strategy_notices_pending on bp_strategy_notices(notice_next_attempt_at, created_at)
  where state = 'Pending';
create or replace function bp_preserve_strategy_notice() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or old.state = 'Published' or
    (new.project_id, new.work_item_id, new.revision, new.body, new.created_at)
    is distinct from (old.project_id, old.work_item_id, old.revision, old.body, old.created_at) then
    raise exception 'published strategy notices cannot be changed' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists bp_strategy_notice_immutable on bp_strategy_notices;
create trigger bp_strategy_notice_immutable before update or delete on bp_strategy_notices
  for each row execute function bp_preserve_strategy_notice();
