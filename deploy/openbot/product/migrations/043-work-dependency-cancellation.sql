alter table bp_work_dependencies
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancelled_by text references users(id);

do $$ begin
  if not exists (select 1 from pg_constraint where conrelid='bp_work_dependencies'::regclass
    and conname='bp_work_dependencies_cancellation_pair') then
    alter table bp_work_dependencies add constraint bp_work_dependencies_cancellation_pair
      check ((cancelled_at is null) = (cancelled_by is null));
  end if;
end $$;

create table if not exists bp_dependency_cycles (
  project_id text not null,
  run_id text not null,
  occurrence_id text not null,
  attempt integer not null,
  prerequisite_thread_id text not null,
  reported_at timestamptz not null default now(),
  resolved_at timestamptz,
  primary key(project_id,run_id,occurrence_id,attempt,prerequisite_thread_id),
  foreign key(project_id,run_id,occurrence_id,attempt) references bp_action_attempts(project_id,run_id,occurrence_id,attempt),
  foreign key(project_id,prerequisite_thread_id) references bp_team_lead_threads(project_id,id)
);
