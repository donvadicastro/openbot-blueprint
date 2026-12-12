-- A Team Lead request is the durable authorization for assigned work. Its content never changes;
-- only the lifecycle state and notice retry bookkeeping move.
create table if not exists bp_lead_requests (
  project_id text not null,
  id text not null,
  work_item_id text not null,
  run_id text not null,
  lead_assignment_id text not null,
  -- The signed native Lead turn that issued the request.
  lead_bot_id text not null,
  lead_run_id text not null,
  trigger_kind text not null check (trigger_kind in ('user-request', 'accepted-change', 'legacy')),
  trigger_ref text not null check (length(trigger_ref) between 1 and 200),
  requested_by text not null references users(id),
  assignee_assignment_id text not null,
  action_key text not null,
  outcome text not null check (length(trim(outcome)) between 1 and 1000),
  reason text not null check (length(trim(reason)) between 1 and 2000),
  request_digest text not null check (request_digest ~ '^[a-f0-9]{64}$'),
  state text not null default 'Held' check (state in ('Held', 'Eligible', 'Started', 'Terminal', 'Revoked')),
  notice_failures integer not null default 0,
  notice_next_attempt_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (project_id, id),
  unique (project_id, trigger_kind, trigger_ref, assignee_assignment_id, action_key),
  foreign key (project_id, work_item_id) references bp_work_items(project_id, id),
  foreign key (project_id, run_id) references bp_workflow_runs(project_id, id),
  foreign key (project_id, lead_assignment_id) references bp_assignments(project_id, id),
  foreign key (project_id, assignee_assignment_id) references bp_assignments(project_id, id)
);
create index if not exists bp_lead_requests_run on bp_lead_requests(project_id, run_id);
create index if not exists bp_lead_requests_held on bp_lead_requests(notice_next_attempt_at, created_at) where state = 'Held';

-- The phases one request authorizes. A phase outside this set needs a new request.
create table if not exists bp_lead_request_phases (
  project_id text not null,
  request_id text not null,
  run_id text not null,
  phase_key text not null,
  assignment_id text not null,
  action_key text not null,
  primary key (project_id, run_id, phase_key),
  foreign key (project_id, request_id) references bp_lead_requests(project_id, id),
  foreign key (project_id, run_id) references bp_workflow_runs(project_id, id),
  foreign key (project_id, assignment_id) references bp_assignments(project_id, id)
);

create or replace function bp_preserve_lead_request() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or
    (new.project_id, new.id, new.work_item_id, new.run_id, new.lead_assignment_id, new.lead_bot_id, new.lead_run_id,
     new.trigger_kind, new.trigger_ref, new.requested_by, new.assignee_assignment_id, new.action_key,
     new.outcome, new.reason, new.request_digest, new.created_at)
    is distinct from
    (old.project_id, old.id, old.work_item_id, old.run_id, old.lead_assignment_id, old.lead_bot_id, old.lead_run_id,
     old.trigger_kind, old.trigger_ref, old.requested_by, old.assignee_assignment_id, old.action_key,
     old.outcome, old.reason, old.request_digest, old.created_at) then
    raise exception 'team lead requests cannot be changed' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists bp_lead_request_immutable on bp_lead_requests;
create trigger bp_lead_request_immutable before update or delete on bp_lead_requests
  for each row execute function bp_preserve_lead_request();
drop trigger if exists bp_lead_request_phase_immutable on bp_lead_request_phases;
create trigger bp_lead_request_phase_immutable before update or delete on bp_lead_request_phases
  for each row execute function bp_immutable_record();

-- Idempotent chat notice receipts: one projection per request. Pending until a channel the requester
-- can read is chosen; a Published notice is part of authorized chat reads and never changes.
create table if not exists bp_chat_notices (
  project_id text not null,
  notice_key text not null check (length(notice_key) between 1 and 200),
  request_id text not null,
  channel_id text,
  body jsonb not null check (jsonb_typeof(body) = 'object'),
  state text not null default 'Pending' check (state in ('Pending', 'Published')),
  created_at timestamptz not null default now(),
  published_at timestamptz,
  primary key (project_id, notice_key),
  unique (project_id, request_id),
  foreign key (project_id, request_id) references bp_lead_requests(project_id, id),
  foreign key (project_id, channel_id) references bp_conversations(project_id, native_channel_id),
  check ((state = 'Pending' and published_at is null) or (state = 'Published' and channel_id is not null and published_at is not null))
);
create index if not exists bp_chat_notices_channel on bp_chat_notices(project_id, channel_id, published_at, notice_key)
  where state = 'Published';
create or replace function bp_preserve_chat_notice() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or old.state = 'Published' or
    (new.project_id, new.notice_key, new.request_id, new.body, new.created_at)
    is distinct from (old.project_id, old.notice_key, old.request_id, old.body, old.created_at) then
    raise exception 'published chat notices cannot be changed' using errcode = '23514';
  end if;
  return new;
end;
$$;
drop trigger if exists bp_chat_notice_immutable on bp_chat_notices;
create trigger bp_chat_notice_immutable before update or delete on bp_chat_notices
  for each row execute function bp_preserve_chat_notice();

-- Runs that started before this feature keep running: their existing attempts and receipts are the
-- evidence of the original user request. A legacy request covers the run and creates no new notice,
-- so no effect is repeated to recreate one. A run still Pending has not started and needs a new request.
insert into bp_lead_requests(project_id, id, work_item_id, run_id, lead_assignment_id, lead_bot_id, lead_run_id,
  trigger_kind, trigger_ref, requested_by, assignee_assignment_id, action_key, outcome, reason, request_digest, state)
select distinct on (r.project_id, r.id) r.project_id, 'legacy:' || r.id, r.work_item_id, r.id, lead.id, lead.native_bot_id, 'legacy',
  'legacy', 'run:' || r.id, w.requested_by, o.assignment_id, o.action_key,
  left(w.request, 1000), 'Started before Team Lead requests were recorded.',
  encode(sha256(convert_to(r.project_id || ':' || r.id, 'UTF8')), 'hex'), 'Started'
from bp_workflow_runs r
join bp_projects p on p.id = r.project_id
join bp_blueprint_versions b on b.blueprint_key = p.blueprint_key and b.version = p.blueprint_version
join bp_assignments lead on lead.project_id = r.project_id and lead.role_key = b.definition#>>'{business,teamLeadRole}'
join bp_work_items w on w.project_id = r.project_id and w.id = r.work_item_id
join bp_phase_occurrences o on o.project_id = r.project_id and o.run_id = r.id
where r.state in ('Running', 'Blocked')
  and not exists (select 1 from bp_lead_requests existing where existing.project_id = r.project_id and existing.run_id = r.id)
order by r.project_id, r.id, o.occurrence, lead.id
on conflict do nothing;
