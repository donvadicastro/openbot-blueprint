-- A reviewed run is reconciled only after its Team Lead has a delivery of the notice that announced it. The intent first
-- becomes Notified with the notice entry, and is Sent when the engine is asked once that delivery has been claimed.
alter table bp_reconciliation_intents
  add column if not exists thread_id text,
  add column if not exists notice_entry_id text,
  drop constraint if exists bp_reconciliation_intents_state_check,
  drop constraint if exists bp_reconciliation_intents_check,
  drop constraint if exists bp_reconciliation_intents_notice;
alter table bp_reconciliation_intents
  add constraint bp_reconciliation_intents_state_check check (state in ('Pending','Notified','Sent')),
  add constraint bp_reconciliation_intents_check check (
    (state in ('Pending','Notified') and sent_at is null) or (state='Sent' and sent_at is not null)),
  add constraint bp_reconciliation_intents_notice check (state<>'Notified' or notice_entry_id is not null);
