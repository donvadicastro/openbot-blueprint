-- Additive startup summary fields. Existing reports keep their meaning through the defaults.
alter table bp_readiness add column if not exists capabilities jsonb not null default '[]'::jsonb;
alter table bp_readiness add column if not exists issues jsonb not null default '[]'::jsonb;
alter table bp_readiness add column if not exists environment_revision text;
alter table bp_readiness add column if not exists artifact_revision text;
