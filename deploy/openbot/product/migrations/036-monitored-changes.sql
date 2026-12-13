-- Declared interests, qualifying change receipts and evaluation state. Additive only: no existing
-- table or row changes. Event evaluation reads these tables only after migration 035 (Team Lead
-- requests and chat notices) is in place.

-- One row per assignment and version of its declaration set. A set with no declarations is the
-- explicit empty set; the latest version is current.
create table if not exists bp_monitor_sets (
  project_id text not null,
  assignment_id text not null,
  version integer not null check (version >= 1),
  origin text not null check (origin in ('blueprint', 'project')),
  registered_by text not null references users(id),
  created_at timestamptz not null default now(),
  primary key (project_id, assignment_id, version),
  foreign key (project_id, assignment_id) references bp_assignments(project_id, id)
);
drop trigger if exists bp_monitor_set_immutable on bp_monitor_sets;
create trigger bp_monitor_set_immutable before update or delete on bp_monitor_sets
  for each row execute function bp_immutable_record();

-- One declared interest in one set version. The registering principal supplies the permissions
-- under which the source is watched; they are rechecked at every match and evaluation. Only the
-- lifecycle status changes, so a new scope or condition is a new set version.
create table if not exists bp_monitor_declarations (
  project_id text not null,
  assignment_id text not null,
  interest_id text not null check (interest_id ~ '^[a-z][a-z0-9-]*$'),
  version integer not null,
  artifact_type text not null check (length(artifact_type) between 1 and 200),
  source_kind text not null check (source_kind in ('file', 'metric', 'queue')),
  scope jsonb not null check (jsonb_typeof(scope) = 'object'),
  condition jsonb not null check (jsonb_typeof(condition) = 'object'),
  declaration_digest text not null check (declaration_digest ~ '^[a-f0-9]{64}$'),
  registered_by text not null references users(id),
  status text not null default 'Active' check (status in ('Active', 'Retired')),
  created_at timestamptz not null default now(),
  primary key (project_id, assignment_id, interest_id, version),
  foreign key (project_id, assignment_id, version) references bp_monitor_sets(project_id, assignment_id, version)
);
create index if not exists bp_monitor_declarations_source on bp_monitor_declarations(project_id, artifact_type, source_kind) where status = 'Active';

create or replace function bp_preserve_monitor_declaration() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or
    (new.project_id, new.assignment_id, new.interest_id, new.version, new.artifact_type, new.source_kind, new.scope,
     new.condition, new.declaration_digest, new.registered_by, new.created_at)
    is distinct from
    (old.project_id, old.assignment_id, old.interest_id, old.version, old.artifact_type, old.source_kind, old.scope,
     old.condition, old.declaration_digest, old.registered_by, old.created_at) or
    (old.status = 'Retired' and new.status <> 'Retired') then
    raise exception 'monitor declarations cannot be changed' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists bp_monitor_declaration_immutable on bp_monitor_declarations;
create trigger bp_monitor_declaration_immutable before update or delete on bp_monitor_declarations
  for each row execute function bp_preserve_monitor_declaration();

-- A durable qualifying receipt. The id derives from project, source and occurrence, so a repeated
-- or concurrent delivery of the same occurrence meets the same row. The observation holds only the
-- fields the interests match on; payloads and private evidence stay with their own permissions.
create table if not exists bp_monitor_changes (
  project_id text not null,
  id text not null check (id ~ '^[a-f0-9]{64}$'),
  source_artifact_id text not null,
  source_kind text not null check (source_kind in ('file', 'metric', 'queue')),
  occurrence_key text not null check (length(occurrence_key) between 1 and 200),
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  observation jsonb not null check (jsonb_typeof(observation) = 'object'),
  summary jsonb not null check (jsonb_typeof(summary) = 'object'),
  matched jsonb not null check (jsonb_typeof(matched) = 'array'),
  -- The registering principal whose current access authorizes this evaluation.
  principal_id text not null references users(id),
  state text not null default 'Pending' check (state in ('Pending', 'Evaluating', 'Dismissed', 'Held', 'Accepted', 'Suspended')),
  reason text check (reason is null or length(reason) <= 2000),
  decided_by_assignment_id text,
  evaluation_attempts integer not null default 0,
  evaluation_next_attempt_at timestamptz not null default now(),
  evaluation_lease_until timestamptz,
  updated_at timestamptz not null default now(),
  primary key (project_id, id),
  unique (project_id, source_artifact_id, occurrence_key),
  foreign key (project_id) references bp_projects(id)
);
create index if not exists bp_monitor_changes_pending on bp_monitor_changes(evaluation_next_attempt_at, received_at)
  where state in ('Pending', 'Evaluating');

create or replace function bp_preserve_monitor_change() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or
    (new.project_id, new.id, new.source_artifact_id, new.source_kind, new.occurrence_key, new.occurred_at, new.received_at, new.observation, new.summary)
    is distinct from
    (old.project_id, old.id, old.source_artifact_id, old.source_kind, old.occurrence_key, old.occurred_at, old.received_at, old.observation, old.summary) or
    (old.state = 'Dismissed' and new.state <> old.state) then
    raise exception 'monitored change receipts cannot be changed' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists bp_monitor_change_immutable on bp_monitor_changes;
create trigger bp_monitor_change_immutable before update or delete on bp_monitor_changes
  for each row execute function bp_preserve_monitor_change();

-- The distinct requests an accepted change produced. One change can start several assignments;
-- each request keeps its own identity in bp_lead_requests.
create table if not exists bp_monitor_change_requests (
  project_id text not null,
  change_id text not null,
  request_id text not null,
  created_at timestamptz not null default now(),
  primary key (project_id, change_id, request_id),
  foreign key (project_id, change_id) references bp_monitor_changes(project_id, id),
  foreign key (project_id, request_id) references bp_lead_requests(project_id, id)
);
drop trigger if exists bp_monitor_change_request_immutable on bp_monitor_change_requests;
create trigger bp_monitor_change_request_immutable before update or delete on bp_monitor_change_requests
  for each row execute function bp_immutable_record();
