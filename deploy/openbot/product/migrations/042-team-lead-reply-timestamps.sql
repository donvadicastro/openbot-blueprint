alter table bp_team_lead_turn_intents
  add column if not exists answered_at timestamptz check (answered_at is null or state='Answered');
