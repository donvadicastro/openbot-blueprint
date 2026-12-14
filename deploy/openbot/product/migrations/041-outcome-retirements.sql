create table if not exists bp_outcome_retirements (
  project_id text not null,
  run_id text not null,
  resource_kind text not null check (resource_kind in ('git','deployment')),
  resource_identity text not null check (length(resource_identity) between 1 and 300),
  expected_state text not null check (length(expected_state) between 1 and 200),
  previous_candidate text not null check (previous_candidate ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  replacement_candidate text not null check (replacement_candidate ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  reason text not null check (length(trim(reason)) between 1 and 2000),
  authorized_by text not null references users(id),
  created_at timestamptz not null default now(),
  primary key(project_id,run_id,resource_kind,resource_identity,expected_state,previous_candidate,replacement_candidate,authorized_by),
  foreign key(project_id,run_id) references bp_workflow_runs(project_id,id)
);
drop trigger if exists bp_outcome_retirement_immutable on bp_outcome_retirements;
create trigger bp_outcome_retirement_immutable before update or delete on bp_outcome_retirements
  for each row execute function bp_immutable_record();

create table if not exists bp_git_replacement_checks (
  project_id text not null,
  run_id text not null,
  occurrence_id text not null,
  attempt integer not null,
  resource_identity text not null,
  previous_candidate text not null,
  replacement_candidate text not null,
  candidate_revision_id text not null,
  recorded_at timestamptz not null default now(),
  primary key(project_id,run_id,occurrence_id,attempt),
  foreign key(project_id,run_id,occurrence_id,attempt) references bp_action_attempts(project_id,run_id,occurrence_id,attempt)
);
drop trigger if exists bp_git_replacement_check_immutable on bp_git_replacement_checks;
create trigger bp_git_replacement_check_immutable before update or delete on bp_git_replacement_checks
  for each row execute function bp_immutable_record();
