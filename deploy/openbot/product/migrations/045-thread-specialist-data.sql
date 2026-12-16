alter table bp_thread_specialist_messages
  add column if not exists request_data jsonb not null default '{}'::jsonb check (jsonb_typeof(request_data)='object'),
  add column if not exists reply_data jsonb not null default '{}'::jsonb check (jsonb_typeof(reply_data)='object');
