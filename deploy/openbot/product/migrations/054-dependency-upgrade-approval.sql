-- An upgrade approval answers an Engineer's upgrade request, so it has no reuse decision to point at.
alter table bp_dependency_approvals alter column reuse_decision_entry_id drop not null;
alter table bp_dependency_approvals drop constraint if exists bp_dependency_approvals_new_needs_reuse;
alter table bp_dependency_approvals add constraint bp_dependency_approvals_new_needs_reuse
  check (kind <> 'new' or reuse_decision_entry_id is not null);
