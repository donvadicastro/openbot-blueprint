-- A reviewed run can revisit a phase. Its assignment starts only the named occurrence.
alter table bp_phase_assignments add column if not exists occurrence integer check (occurrence > 0);
drop index if exists bp_phase_assignments_phase;
create unique index bp_phase_assignments_phase
  on bp_phase_assignments(project_id, thread_id, stage, round, phase, coalesce(run_id, ''), coalesce(occurrence, 0));

-- Delivery notification state is mutable. The accepted assignment and occurrence binding are immutable.
create table if not exists bp_phase_assignment_dispatch (
  project_id text not null,
  thread_id text not null,
  assignment_key text not null,
  next_attempt_at timestamptz not null default now(),
  signaled_at timestamptz,
  primary key(project_id, thread_id, assignment_key),
  foreign key(project_id, thread_id, assignment_key)
    references bp_phase_assignments(project_id, thread_id, assignment_key)
);
