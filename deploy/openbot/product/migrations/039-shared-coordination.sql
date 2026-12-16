create table if not exists bp_work_drafts (
  project_id text not null,
  work_item_id text not null,
  generation integer not null check (generation>0),
  workspace_binding text not null,
  imported_source_revision text not null,
  base_commit text not null check (base_commit ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  created_at timestamptz not null default now(),
  primary key(project_id, work_item_id, generation),
  unique(project_id, workspace_binding),
  foreign key(project_id, work_item_id) references bp_work_items(project_id,id)
);

create table if not exists bp_shared_resources (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('git','deployment')),
  authority_identity text not null,
  destination_identity text not null,
  unique(kind, authority_identity, destination_identity)
);

create table if not exists bp_shared_operation_intents (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  resource_id text not null references bp_shared_resources(id),
  project_id text not null,
  run_id text not null,
  occurrence_id text not null,
  attempt integer not null,
  coordinator_assignment_id text not null,
  expected_state text not null,
  candidate_digest text not null check (candidate_digest ~ '^[0-9a-f]{64}$'),
  binding_digest text not null check (binding_digest ~ '^[0-9a-f]{64}$'),
  binding jsonb not null check (jsonb_typeof(binding)='object'),
  state text not null check (state in ('Reserved','Applying','Uncertain','Confirmed','Verified','Absent')),
  receipt jsonb check (jsonb_typeof(receipt)='object'),
  verification jsonb check (jsonb_typeof(verification)='object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((state in ('Confirmed','Verified')) = (receipt is not null)),
  check ((state='Verified') = (verification is not null)),
  foreign key(project_id,run_id,occurrence_id,attempt) references bp_action_attempts(project_id,run_id,occurrence_id,attempt),
  foreign key(project_id,coordinator_assignment_id) references bp_assignments(project_id,id)
);

create unique index if not exists bp_shared_operation_active_resource on bp_shared_operation_intents(resource_id)
  where state in ('Reserved','Applying','Uncertain','Confirmed');
create unique index if not exists bp_shared_operation_active_attempt on bp_shared_operation_intents(project_id,run_id,occurrence_id,attempt)
  where state in ('Reserved','Applying','Uncertain','Confirmed');

create table if not exists bp_coordination_holds (
  project_id text not null,
  run_id text not null,
  occurrence_id text not null,
  attempt integer not null,
  id text not null,
  coordinator_assignment_id text not null,
  resource_id text references bp_shared_resources(id),
  kind text not null check (kind in ('resource','dependency','decision','verification','capability')),
  reason text not null check (length(trim(reason)) between 1 and 2000),
  next_action text not null check (length(trim(next_action)) between 1 and 2000),
  decision_id text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolution text,
  primary key(project_id,run_id,id),
  check ((resolved_at is null) = (resolution is null)),
  foreign key(project_id,run_id,occurrence_id,attempt) references bp_action_attempts(project_id,run_id,occurrence_id,attempt),
  foreign key(project_id,coordinator_assignment_id) references bp_assignments(project_id,id),
  foreign key(project_id,run_id,decision_id) references bp_workflow_decisions(project_id,run_id,id)
);

create unique index if not exists bp_coordination_holds_active_attempt on bp_coordination_holds(project_id,run_id,occurrence_id,attempt)
  where resolved_at is null;
create index if not exists bp_coordination_holds_resource on bp_coordination_holds(resource_id) where resolved_at is null;

create table if not exists bp_coordination_resume_intents (
  project_id text not null,
  run_id text not null,
  hold_id text not null,
  created_at timestamptz not null default now(),
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  primary key(project_id,run_id,hold_id),
  foreign key(project_id,run_id,hold_id) references bp_coordination_holds(project_id,run_id,id)
);

create index if not exists bp_coordination_resume_pending on bp_coordination_resume_intents(next_attempt_at,created_at) where sent_at is null;

create table if not exists bp_work_dependencies (
  project_id text not null,
  run_id text not null,
  occurrence_id text not null,
  attempt integer not null,
  prerequisite_thread_id text not null,
  result_type text not null,
  required_revision_id text,
  resolved_revision_id text,
  created_at timestamptz not null default now(),
  primary key(project_id,run_id,occurrence_id,attempt,prerequisite_thread_id,result_type),
  check (resolved_revision_id is null or required_revision_id is null or resolved_revision_id=required_revision_id),
  foreign key(project_id,run_id,occurrence_id,attempt) references bp_action_attempts(project_id,run_id,occurrence_id,attempt),
  foreign key(project_id,prerequisite_thread_id) references bp_team_lead_threads(project_id,id)
);

drop trigger if exists bp_work_drafts_immutable on bp_work_drafts;
create trigger bp_work_drafts_immutable before update or delete on bp_work_drafts
  for each row execute function bp_immutable_record();
drop trigger if exists bp_shared_resources_immutable on bp_shared_resources;
create trigger bp_shared_resources_immutable before update or delete on bp_shared_resources
  for each row execute function bp_immutable_record();

create or replace function bp_protect_shared_operation() returns trigger language plpgsql as $$
begin
  if tg_op='DELETE' or
     (new.id,new.resource_id,new.project_id,new.run_id,new.occurrence_id,new.attempt,new.coordinator_assignment_id,
      new.expected_state,new.candidate_digest,new.binding_digest,new.binding,new.created_at) is distinct from
     (old.id,old.resource_id,old.project_id,old.run_id,old.occurrence_id,old.attempt,old.coordinator_assignment_id,
      old.expected_state,old.candidate_digest,old.binding_digest,old.binding,old.created_at) or
     (old.receipt is not null and new.receipt is distinct from old.receipt) or
     (old.verification is not null and new.verification is distinct from old.verification) then
    raise exception 'shared operation bindings and observed evidence cannot be changed' using errcode='23514';
  end if;
  return new;
end;
$$;
drop trigger if exists bp_shared_operation_immutable_binding on bp_shared_operation_intents;
create trigger bp_shared_operation_immutable_binding before update or delete on bp_shared_operation_intents
  for each row execute function bp_protect_shared_operation();
