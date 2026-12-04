-- Existing commands retain step one, including their original provider keys.
alter table bp_phase_workspace_commands add column if not exists step integer not null default 1 check (step >= 1 and (tool_key='workspace-edit' or step=1));
alter table bp_phase_workspace_evidence add column if not exists step integer not null default 1 check (step >= 1 and (tool_key='workspace-edit' or step=1));
alter table bp_phase_workspace_commands drop constraint bp_phase_workspace_commands_pkey,
  add primary key(project_id,run_id,occurrence_id,step);
alter table bp_phase_workspace_evidence drop constraint bp_phase_workspace_evidence_pkey,
  add primary key(project_id,run_id,occurrence_id,tool_key,step);
