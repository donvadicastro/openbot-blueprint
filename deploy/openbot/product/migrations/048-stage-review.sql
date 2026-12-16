-- Stage review projections. Each row is written in the same transaction as the thread entry that causes it and links back to
-- that entry, so the projections can be rebuilt from the entry log. The gate recomputes the stage mean and eligibility from
-- these facts and never trusts a stored value.

-- One round of review for one stage. A rejection closes the round and opens the next.
create table if not exists bp_stage_rounds (
  project_id text not null,
  thread_id text not null,
  stage text not null check (stage in ('brief','design','implementation','verification','release')),
  round integer not null check (round >= 1),
  artifact_id text,
  artifact_revision_id text,
  direction text check (length(direction) between 1 and 4000),
  source_entry_id text not null,
  opened_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  closed_by_entry_id text,
  primary key(project_id, thread_id, stage, round),
  foreign key(project_id, thread_id, source_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, closed_by_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  check ((closed_at is null) = (closed_by_entry_id is null))
);

-- At most one open round for a thread and stage.
create unique index if not exists bp_stage_rounds_open on bp_stage_rounds(project_id, thread_id, stage) where closed_at is null;

create table if not exists bp_stage_participants (
  project_id text not null,
  thread_id text not null,
  stage text not null,
  round integer not null,
  role text not null check (length(role) between 1 and 100),
  slot_kind text not null check (slot_kind in ('minimum','added')),
  reason text not null check (length(trim(reason)) between 1 and 1000),
  proposal_entry_id text not null,
  state text not null default 'awaiting' check (state in ('awaiting','scored','unavailable','removed','substituted')),
  substitutes_role text check (length(substitutes_role) between 1 and 100),
  changed_by_kind text check (changed_by_kind in ('user','bot','system')),
  changed_by_ref text,
  change_reason text check (length(change_reason) between 1 and 1000),
  change_entry_id text,
  updated_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id, stage, round, role),
  foreign key(project_id, thread_id, stage, round) references bp_stage_rounds(project_id, thread_id, stage, round),
  foreign key(project_id, thread_id, proposal_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, change_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  -- A minimum slot is substituted, never removed
  check (not (slot_kind = 'minimum' and state = 'removed')),
  check ((state in ('removed','substituted','unavailable')) = (change_reason is not null)),
  check ((state = 'substituted') = (substitutes_role is not null))
);

-- One row per assessment entry. A replacing assessment names the one it replaces. Neither is ever changed.
create table if not exists bp_confidence_assessments (
  project_id text not null,
  thread_id text not null,
  entry_id text not null,
  stage text not null,
  round integer not null,
  author_assignment_id text not null,
  role text not null check (length(role) between 1 and 100),
  score smallint not null check (score between 0 and 10),
  explanation text not null check (length(trim(explanation)) between 1 and 4000),
  artifact_id text,
  artifact_revision_id text,
  item_ids jsonb not null check (jsonb_typeof(item_ids)='array' and jsonb_array_length(item_ids) >= 1),
  input_digest text not null check (input_digest ~ '^[0-9a-f]{64}$'),
  replaces_entry_id text,
  basis text check (basis in ('clarified-request','new-evidence','revised-work','feedback','user-decision')),
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id, entry_id),
  unique(project_id, thread_id, replaces_entry_id),
  foreign key(project_id, thread_id, stage, round) references bp_stage_rounds(project_id, thread_id, stage, round),
  foreign key(project_id, thread_id, entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, author_assignment_id) references bp_assignments(project_id, id),
  foreign key(project_id, thread_id, replaces_entry_id) references bp_confidence_assessments(project_id, thread_id, entry_id),
  check ((replaces_entry_id is null) = (basis is null))
);

create index if not exists bp_confidence_assessments_round
  on bp_confidence_assessments(project_id, thread_id, stage, round, role, created_at);

create table if not exists bp_review_findings (
  project_id text not null,
  thread_id text not null,
  entry_id text not null,
  stage text not null,
  round integer not null,
  reporter_role text not null check (length(reporter_role) between 1 and 100),
  item_id text not null check (length(item_id) between 1 and 200),
  against_stage text check (against_stage in ('brief','design','implementation','verification','release')),
  reason text not null check (length(trim(reason)) between 1 and 4000),
  requested_change text not null check (length(trim(requested_change)) between 1 and 4000),
  owner_role text not null check (length(owner_role) between 1 and 100),
  blocking boolean not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, stage, round) references bp_stage_rounds(project_id, thread_id, stage, round),
  foreign key(project_id, thread_id, entry_id) references bp_thread_entries(project_id, thread_id, entry_id)
);

create index if not exists bp_review_findings_round on bp_review_findings(project_id, thread_id, stage, round);

-- A finding resolves only through one of these events. A bot's answer is recorded as answered and leaves the finding open.
create table if not exists bp_finding_events (
  project_id text not null,
  thread_id text not null,
  finding_entry_id text not null,
  entry_id text not null,
  kind text not null check (kind in ('raised','answered','revised','resolved','escalated','reopened','risk-noted')),
  actor_kind text not null check (actor_kind in ('user','bot','system')),
  actor_ref text not null,
  evidence jsonb check (jsonb_typeof(evidence)='array'),
  revision_artifact_id text,
  revision_id text,
  decision_entry_id text,
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id, finding_entry_id, entry_id),
  foreign key(project_id, thread_id, finding_entry_id) references bp_review_findings(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, decision_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  -- Resolution needs evidence, a revision, or a user decision
  check (kind <> 'resolved' or evidence is not null or revision_id is not null or decision_entry_id is not null)
);

-- A blocking finding that needs the user reuses the workflow decision record.
create table if not exists bp_blocking_questions (
  project_id text not null,
  thread_id text not null,
  finding_entry_id text not null,
  decision_id text not null,
  dependent_work text not null check (length(trim(dependent_work)) between 1 and 1000),
  source_entry_id text not null,
  primary key(project_id, thread_id, finding_entry_id),
  foreign key(project_id, thread_id, finding_entry_id) references bp_review_findings(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, source_entry_id) references bp_thread_entries(project_id, thread_id, entry_id)
);

-- Only the authorized user creates a settled decision. It is delivered to the affected roles and is never edited.
create table if not exists bp_settled_decisions (
  project_id text not null,
  thread_id text not null,
  entry_id text not null,
  stage text,
  round integer,
  scope text not null check (length(trim(scope)) between 1 and 1000),
  decision text not null check (length(trim(decision)) between 1 and 4000),
  affected_roles jsonb not null default '[]'::jsonb check (jsonb_typeof(affected_roles)='array'),
  linked_findings jsonb not null default '[]'::jsonb check (jsonb_typeof(linked_findings)='array'),
  subject_entry_id text,
  decided_by text not null references users(id),
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, subject_entry_id) references bp_thread_entries(project_id, thread_id, entry_id)
);

-- At most one risk note for a role and decision. It never reopens the decision.
create table if not exists bp_risk_notes (
  project_id text not null,
  thread_id text not null,
  decision_entry_id text not null,
  role text not null check (length(role) between 1 and 100),
  note text not null check (length(trim(note)) between 1 and 2000),
  source_entry_id text not null,
  primary key(project_id, thread_id, decision_entry_id, role),
  foreign key(project_id, thread_id, decision_entry_id) references bp_settled_decisions(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, source_entry_id) references bp_thread_entries(project_id, thread_id, entry_id)
);

-- The user's decision on a round. An acknowledgment is unique per round and user. A rejection closes the round.
create table if not exists bp_stage_outcomes (
  project_id text not null,
  thread_id text not null,
  stage text not null,
  round integer not null,
  user_id text not null references users(id),
  action text not null check (action in ('acknowledge','reject')),
  direction text check (length(direction) between 1 and 4000),
  idempotency_key text check (length(idempotency_key) between 1 and 200),
  source_entry_id text not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id, source_entry_id),
  foreign key(project_id, thread_id, stage, round) references bp_stage_rounds(project_id, thread_id, stage, round),
  foreign key(project_id, thread_id, source_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  check ((action = 'reject') = (direction is not null))
);

create unique index if not exists bp_stage_outcomes_acknowledgment
  on bp_stage_outcomes(project_id, thread_id, stage, round, user_id) where action = 'acknowledge';

-- A withdrawal ends eligibility for every later stage of the request.
create table if not exists bp_thread_withdrawals (
  project_id text not null,
  thread_id text not null,
  user_id text not null references users(id),
  source_entry_id text not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id),
  foreign key(project_id, thread_id, source_entry_id) references bp_thread_entries(project_id, thread_id, entry_id)
);

-- An assignment starts a phase. A repeat of the same key returns the existing row.
create table if not exists bp_phase_assignments (
  project_id text not null,
  thread_id text not null,
  assignment_key text not null check (length(assignment_key) between 1 and 200),
  stage text not null,
  round integer not null,
  assigning_role text not null check (length(assigning_role) between 1 and 100),
  responsible_role text not null check (length(responsible_role) between 1 and 100),
  run_id text,
  phase text not null check (length(phase) between 1 and 100),
  artifact_id text,
  artifact_revision_id text,
  case_ids jsonb not null default '[]'::jsonb check (jsonb_typeof(case_ids)='array'),
  source_entry_id text not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id, assignment_key),
  foreign key(project_id, thread_id, stage, round) references bp_stage_rounds(project_id, thread_id, stage, round),
  foreign key(project_id, thread_id, source_entry_id) references bp_thread_entries(project_id, thread_id, entry_id)
);

create unique index if not exists bp_phase_assignments_phase
  on bp_phase_assignments(project_id, thread_id, stage, round, phase, coalesce(run_id, ''));

-- Relayed input. Direct-report guidance is accepted only from TEAM_LEAD to its declared direct reports.
create table if not exists bp_input_handoffs (
  project_id text not null,
  thread_id text not null,
  source_entry_id text not null,
  recipient_role text not null check (length(recipient_role) between 1 and 100),
  source_type text not null check (source_type in ('user-instruction','confirmed-decision','authorized-evidence','direct-report-guidance')),
  source_reference text not null check (length(source_reference) between 1 and 400),
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  primary key(project_id, thread_id, source_entry_id, recipient_role),
  foreign key(project_id, thread_id, source_entry_id) references bp_thread_entries(project_id, thread_id, entry_id)
);

-- Facts never change after they are written. Participants and rounds change state only through their own columns.
do $$
declare name text;
begin
  foreach name in array array['bp_confidence_assessments','bp_review_findings','bp_finding_events','bp_blocking_questions',
    'bp_settled_decisions','bp_risk_notes','bp_stage_outcomes','bp_thread_withdrawals','bp_phase_assignments','bp_input_handoffs'] loop
    execute format('drop trigger if exists %I on %I', name || '_immutable', name);
    execute format('create trigger %I before update or delete on %I for each row execute function bp_immutable_record()', name || '_immutable', name);
  end loop;
end $$;
