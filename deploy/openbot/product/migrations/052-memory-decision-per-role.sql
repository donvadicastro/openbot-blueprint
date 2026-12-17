-- A settled workflow decision is remembered once per participating role instead of once per project.
-- Only the index changes; every existing revision keeps its decision reference and its meaning.
drop index if exists bp_memory_decision_once;
create unique index if not exists bp_memory_decision_once_per_role on bp_memory_revisions(project_id, assignment_id, decision_id)
  where decision_id is not null;
