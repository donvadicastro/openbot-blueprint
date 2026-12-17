-- Method receipts have their own immutable command binding so a phase can use more than one fixed method tool.
create table if not exists bp_method_provider_receipts (
  project_id text not null,
  run_id text not null,
  occurrence_id text not null,
  attempt integer not null,
  thread_id text not null,
  stage text not null,
  round integer not null,
  role text not null,
  step_key text not null,
  tool_key text not null,
  tool_version text not null,
  exit_code integer not null check (exit_code between 0 and 255),
  parameter_digest text not null check (parameter_digest ~ '^[0-9a-f]{64}$'),
  result_digest text not null check (result_digest ~ '^[0-9a-f]{64}$'),
  primary key(project_id,run_id,occurrence_id,attempt,step_key),
  foreign key(project_id,run_id,occurrence_id,attempt) references bp_action_attempts(project_id,run_id,occurrence_id,attempt),
  foreign key(project_id,thread_id,stage,round) references bp_stage_rounds(project_id,thread_id,stage,round)
);

create index if not exists bp_method_provider_receipts_review
  on bp_method_provider_receipts(project_id,thread_id,stage,round,role,step_key);

drop trigger if exists bp_method_provider_receipts_immutable on bp_method_provider_receipts;
create trigger bp_method_provider_receipts_immutable before update or delete on bp_method_provider_receipts
  for each row execute function bp_immutable_record();
