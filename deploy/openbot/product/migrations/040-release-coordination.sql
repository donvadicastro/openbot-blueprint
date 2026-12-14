create table if not exists bp_release_coordination (
  project_id text not null,
  run_id text not null,
  proposal_id text not null,
  resource_identity text not null,
  expected_generation integer not null check (expected_generation>=0),
  previous_candidate text,
  retirement_required boolean not null default false,
  primary key(project_id,run_id,proposal_id),
  check (not retirement_required or previous_candidate is not null),
  foreign key(project_id,run_id,proposal_id) references bp_release_proposals(project_id,run_id,id)
);
drop trigger if exists bp_release_coordination_immutable on bp_release_coordination;
create trigger bp_release_coordination_immutable before update or delete on bp_release_coordination
  for each row execute function bp_immutable_record();
