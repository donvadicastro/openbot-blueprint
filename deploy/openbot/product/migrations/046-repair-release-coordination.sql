-- Migration 040 was previously applied without the retirement flag.
do $$
begin
  if exists (
    select 1 from pg_attribute
    where attrelid = 'bp_release_coordination'::regclass
      and attname = 'retirement_required' and not attisdropped
  ) then
    return;
  end if;

  alter table bp_release_coordination add column retirement_required boolean not null default false;

  -- An older proposal has no recorded preservation check. Require approval
  -- for replacing a different candidate unless preservation is established.
  alter table bp_release_coordination disable trigger bp_release_coordination_immutable;
  update bp_release_coordination c
  set retirement_required = true
  from bp_release_proposals p
  where (c.project_id,c.run_id,c.proposal_id) = (p.project_id,p.run_id,p.id)
    and c.previous_candidate is not null
    and c.previous_candidate is distinct from p.evidence->>'candidateCommit';
  alter table bp_release_coordination enable trigger bp_release_coordination_immutable;
  alter table bp_release_coordination add check (not retirement_required or previous_candidate is not null);
end $$;
