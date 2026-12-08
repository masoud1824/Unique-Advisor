alter table operators add column if not exists recovery_email text not null default '';
alter table operators add column if not exists recovery_hash text not null default '';
alter table operators add column if not exists recovery_expires timestamptz;
