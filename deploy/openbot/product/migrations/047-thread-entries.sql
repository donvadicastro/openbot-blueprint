-- Thread entries: the append-only message log, who each entry names, and one delivery per named bot.
-- A bot runs only from a claimed delivery, so a message is the only way to reach a bot.

create table if not exists bp_thread_entries (
  project_id text not null,
  thread_id text not null,
  entry_id text not null check (length(entry_id) between 1 and 200),
  author_kind text not null check (author_kind in ('user','bot','system')),
  author_user_id text references users(id),
  author_assignment_id text,
  author_role text check (length(author_role) between 1 and 100),
  summary text not null check (length(trim(summary)) between 1 and 20000),
  records jsonb not null default '[]'::jsonb check (jsonb_typeof(records)='array' and jsonb_array_length(records)<=6),
  artifacts jsonb not null default '[]'::jsonb check (jsonb_typeof(artifacts)='array' and jsonb_array_length(artifacts)<=6),
  answers_entry_id text,
  original_entry_id text,
  entry_digest text not null check (entry_digest ~ '^[0-9a-f]{64}$'),
  idempotency_key text check (length(idempotency_key) between 1 and 200),
  legacy_source text check (legacy_source in ('lead-message','specialist-message')),
  legacy_id text check (length(legacy_id) between 1 and 200),
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id) references bp_team_lead_threads(project_id, id),
  foreign key(project_id, author_assignment_id) references bp_assignments(project_id, id),
  foreign key(project_id, thread_id, answers_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, original_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  check ((author_kind='user') = (author_user_id is not null)),
  check ((author_kind='bot') = (author_assignment_id is not null)),
  check ((legacy_source is null) = (legacy_id is null))
);

create index if not exists bp_thread_entries_timeline on bp_thread_entries(project_id, thread_id, created_at, entry_id);

-- A replayed message returns its existing entry. The key is scoped to the author.
create unique index if not exists bp_thread_entries_replay
  on bp_thread_entries(project_id, thread_id, author_kind, coalesce(author_user_id, author_assignment_id, ''), idempotency_key)
  where idempotency_key is not null;

-- Mirroring an earlier record into an entry happens once.
create unique index if not exists bp_thread_entries_legacy
  on bp_thread_entries(project_id, legacy_source, legacy_id) where legacy_source is not null;

-- Who an entry names. Every authorized reader sees the entry. Only a named bot gets a delivery.
create table if not exists bp_thread_entry_recipients (
  project_id text not null,
  thread_id text not null,
  entry_id text not null,
  recipient_kind text not null check (recipient_kind in ('bot','user')),
  recipient_ref text not null check (length(recipient_ref) between 1 and 200),
  recipient_role text check (length(recipient_role) between 1 and 100),
  primary key(project_id, thread_id, entry_id, recipient_kind, recipient_ref),
  foreign key(project_id, thread_id, entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  check (recipient_kind <> 'bot' or recipient_role is not null)
);

create index if not exists bp_thread_entry_recipients_bot
  on bp_thread_entry_recipients(project_id, recipient_ref, thread_id, entry_id) where recipient_kind='bot';

-- One delivery per entry and bot recipient. The delivery carries the mutable state. The entry never changes.
create table if not exists bp_thread_deliveries (
  project_id text not null,
  id text not null check (length(id) between 1 and 200),
  thread_id text not null,
  entry_id text not null,
  recipient_assignment_id text not null,
  state text not null default 'Pending' check (state in ('Pending','Running','Answered','Failed')),
  attempts integer not null default 0 check (attempts >= 0),
  claim_id text,
  lease_until timestamptz,
  error_class text check (error_class in ('lease-expired','invalid-reply','turn-failed','memory-unavailable')),
  reminder_of_entry_id text,
  answered_by_entry_id text,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key(project_id, id),
  unique(project_id, thread_id, entry_id, recipient_assignment_id),
  foreign key(project_id, thread_id, entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, recipient_assignment_id) references bp_assignments(project_id, id),
  foreign key(project_id, thread_id, reminder_of_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  foreign key(project_id, thread_id, answered_by_entry_id) references bp_thread_entries(project_id, thread_id, entry_id),
  check ((claim_id is not null and lease_until is not null) = (state='Running')),
  check ((error_class is not null) = (state='Failed')),
  check ((answered_by_entry_id is not null) = (state='Answered'))
);

create index if not exists bp_thread_deliveries_pending
  on bp_thread_deliveries(project_id, created_at, id) where state='Pending';
create index if not exists bp_thread_deliveries_leases
  on bp_thread_deliveries(lease_until) where state='Running';
create index if not exists bp_thread_deliveries_open
  on bp_thread_deliveries(project_id, thread_id, recipient_assignment_id) where state in ('Pending','Running','Failed');

drop trigger if exists bp_thread_entries_immutable on bp_thread_entries;
create trigger bp_thread_entries_immutable before update or delete on bp_thread_entries
  for each row execute function bp_immutable_record();
drop trigger if exists bp_thread_entry_recipients_immutable on bp_thread_entry_recipients;
create trigger bp_thread_entry_recipients_immutable before update or delete on bp_thread_entry_recipients
  for each row execute function bp_immutable_record();
