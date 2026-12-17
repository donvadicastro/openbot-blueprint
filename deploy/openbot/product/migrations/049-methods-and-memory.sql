-- Methods, structured briefs, reuse and pattern decisions, and bot memory changes.
-- Existing bp_memory_entries and bp_memory_revisions rows stay valid and readable.

-- Which stage, round, and method step a provider-written workspace evidence record satisfies.
-- The provider writes the evidence. A bot's own report of a run is never evidence.
create table if not exists bp_method_runs (
  project_id text not null,
  run_id text not null,
  occurrence_id text not null,
  tool_key text not null,
  step integer not null,
  thread_id text not null,
  stage text not null check (stage in ('brief','design','implementation','verification','release')),
  round integer not null check (round >= 1),
  role text not null check (length(role) between 1 and 100),
  method_step_id text not null check (length(method_step_id) between 1 and 100),
  tool_version text not null check (length(tool_version) between 1 and 100),
  parameter_digest text not null check (parameter_digest ~ '^[0-9a-f]{64}$'),
  result_digest text not null check (result_digest ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(project_id, run_id, occurrence_id, tool_key, step),
  foreign key(project_id, run_id, occurrence_id, tool_key, step)
    references bp_phase_workspace_evidence(project_id, run_id, occurrence_id, tool_key, step),
  foreign key(project_id, thread_id, stage, round) references bp_stage_rounds(project_id, thread_id, stage, round)
);

create index if not exists bp_method_runs_round on bp_method_runs(project_id, thread_id, stage, round, role, method_step_id);

-- A brief revision. A change creates a new revision and never edits an old one.
create table if not exists bp_brief_revisions (
  project_id text not null,
  thread_id text not null,
  revision integer not null check (revision >= 1),
  author_role text not null check (length(author_role) between 1 and 100),
  outcome text not null check (length(trim(outcome)) between 1 and 2000),
  scope text not null check (length(trim(scope)) between 1 and 4000),
  decisions jsonb not null default '[]'::jsonb check (jsonb_typeof(decisions)='array'),
  constraints jsonb not null default '[]'::jsonb check (jsonb_typeof(constraints)='array'),
  assumptions jsonb not null default '[]'::jsonb check (jsonb_typeof(assumptions)='array'),
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  supersedes_revision integer,
  artifact_id text,
  artifact_revision_id text,
  source_entry_id text not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id, revision),
  foreign key(project_id, thread_id, supersedes_revision) references bp_brief_revisions(project_id, thread_id, revision),
  foreign key(project_id, thread_id, source_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  check (supersedes_revision is null or supersedes_revision < revision)
);

-- Typed brief items. Area tags may be empty so that an untagged item can be reported as incomplete before review starts.
create table if not exists bp_brief_items (
  project_id text not null,
  thread_id text not null,
  revision integer not null,
  item_id text not null check (length(item_id) between 1 and 200),
  kind text not null check (kind in ('requirement','decision','constraint','assumption','open-question','acceptance-case')),
  text text not null check (length(trim(text)) between 1 and 4000),
  area_tags jsonb not null default '[]'::jsonb check (jsonb_typeof(area_tags)='array'),
  author_role text not null check (length(author_role) between 1 and 100),
  requirement_ref text check (length(requirement_ref) between 1 and 200),
  conditions text check (length(conditions) between 1 and 2000),
  action text check (length(action) between 1 and 2000),
  expected text check (length(expected) between 1 and 2000),
  case_kind text check (case_kind in ('primary','exception','boundary')),
  primary key(project_id, thread_id, revision, item_id),
  foreign key(project_id, thread_id, revision) references bp_brief_revisions(project_id, thread_id, revision),
  -- An acceptance case states an observable result and the requirement it covers
  check (kind <> 'acceptance-case' or (expected is not null and requirement_ref is not null and case_kind is not null))
);

-- The slice of a brief that one reviewer received. The full brief stays readable by everyone.
create table if not exists bp_review_slices (
  project_id text not null,
  thread_id text not null,
  request_entry_id text not null,
  participant_role text not null check (length(participant_role) between 1 and 100),
  brief_revision integer not null,
  areas jsonb not null check (jsonb_typeof(areas)='array'),
  item_ids jsonb not null check (jsonb_typeof(item_ids)='array'),
  primary key(project_id, thread_id, request_entry_id, participant_role),
  foreign key(project_id, thread_id, request_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, brief_revision) references bp_brief_revisions(project_id, thread_id, revision)
);

create table if not exists bp_reuse_decisions (
  project_id text not null,
  thread_id text not null,
  entry_id text not null,
  stage text not null,
  round integer not null,
  capability text not null check (length(trim(capability)) between 1 and 400),
  candidates jsonb not null default '[]'::jsonb check (jsonb_typeof(candidates)='array'),
  choice text not null check (choice in ('reuse','build')),
  reason text not null check (length(trim(reason)) between 1 and 4000),
  primary key(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, stage, round) references bp_stage_rounds(project_id, thread_id, stage, round)
);

-- Approvals for a dependency. Architect and Security each score a new dependency. The user decides an upgrade.
create table if not exists bp_dependency_approvals (
  project_id text not null,
  thread_id text not null,
  entry_id text not null,
  reuse_decision_entry_id text not null,
  dependency text not null check (length(trim(dependency)) between 1 and 400),
  kind text not null check (kind in ('new','upgrade')),
  approver_kind text not null check (approver_kind in ('role','user')),
  approver_role text check (length(approver_role) between 1 and 100),
  score smallint check (score between 0 and 10),
  blocking boolean not null default false,
  audit jsonb check (jsonb_typeof(audit)='object'),
  primary key(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, reuse_decision_entry_id) references bp_reuse_decisions(project_id, thread_id, entry_id),
  check ((approver_kind = 'role') = (approver_role is not null)),
  check ((approver_kind = 'role') = (score is not null)),
  -- An upgrade is decided by the user with the audit result attached
  check (kind <> 'upgrade' or (approver_kind = 'user' and audit is not null))
);

create index if not exists bp_dependency_approvals_decision on bp_dependency_approvals(project_id, thread_id, reuse_decision_entry_id);

-- A pattern decision. A new pattern and a deviation each wait for a user decision recorded as a settled decision.
create table if not exists bp_pattern_decisions (
  project_id text not null,
  thread_id text not null,
  entry_id text not null,
  stage text not null,
  round integer not null,
  concern text not null check (length(trim(concern)) between 1 and 400),
  kind text not null check (kind in ('existing','new','deviation','none-found')),
  pattern_references jsonb not null default '[]'::jsonb check (jsonb_typeof(pattern_references)='array'),
  comparable_sources jsonb not null default '[]'::jsonb check (jsonb_typeof(comparable_sources)='array'),
  reason text not null check (length(trim(reason)) between 1 and 4000),
  primary key(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, stage, round) references bp_stage_rounds(project_id, thread_id, stage, round),
  -- Citing an existing pattern needs a reference. A new pattern needs comparable sources.
  check (kind <> 'existing' or jsonb_array_length(pattern_references) >= 1),
  check (kind <> 'new' or jsonb_array_length(comparable_sources) >= 1)
);

-- Memory changes. An entry is added, replaced, consolidated, or removed as a new immutable revision. A removed entry
-- stays in the history marked as removed and leaves the bot's context from its next turn.
alter table bp_memory_revisions
  add column if not exists change_kind text not null default 'added' check (change_kind in ('added','replaced','consolidated','removed')),
  add column if not exists authored_by_assignment_id text;

create index if not exists bp_memory_revisions_active
  on bp_memory_revisions(project_id, assignment_id, entry_id, revision) where change_kind <> 'removed';

-- The thread statement that announced each change, so the history can show what the user was told.
create table if not exists bp_memory_statements (
  project_id text not null,
  assignment_id text not null,
  entry_id text not null,
  revision integer not null,
  thread_id text not null,
  statement_entry_id text not null,
  source_entry_id text,
  primary key(project_id, assignment_id, entry_id, revision),
  foreign key(project_id, assignment_id, entry_id, revision) references bp_memory_revisions(project_id, assignment_id, entry_id, revision),
  foreign key(project_id, thread_id, statement_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, source_entry_id) references bp_thread_entries(project_id, thread_id, entry_id)
);

do $$
declare name text;
begin
  foreach name in array array['bp_method_runs','bp_brief_revisions','bp_brief_items','bp_review_slices','bp_reuse_decisions',
    'bp_dependency_approvals','bp_pattern_decisions','bp_memory_statements'] loop
    execute format('drop trigger if exists %I on %I', name || '_immutable', name);
    execute format('create trigger %I before update or delete on %I for each row execute function bp_immutable_record()', name || '_immutable', name);
  end loop;
end $$;
