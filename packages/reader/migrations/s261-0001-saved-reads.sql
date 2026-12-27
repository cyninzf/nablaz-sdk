-- S261: SAVED READ v0 (src/api/saved-read.ts). One row per saved read: the frozen document's canonical bytes (RFC 8785,
-- JCS) and their SHA-256 as the id. In public, outside Ponder's build schema, so a reindex or a new build id never drops
-- it (as public.nablaz_stall_restarts, #78). Written once, never changed: no UPDATE, no DELETE (the trigger refuses both).
-- NOT RUN by the PR that adds it: an operator runs it on the reader's database when saved reads are switched on
-- (NABLAZ_SAVED_READ=on). Until then both routes answer 503.

create table if not exists public.nablaz_saved_reads (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  body text not null,
  -- Who saved it, for one address's share of the day: a keyed hash of the address that changes each UTC day, never the
  -- address (src/api/saved-read-store.ts callerOf). Never served.
  caller text check (caller ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);

-- The daily total of new bytes (src/api/saved-read-store.ts DAY_SQL) reads the day's rows by this index.
create index if not exists nablaz_saved_reads_created_at on public.nablaz_saved_reads (created_at);

create or replace function public.nablaz_saved_reads_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'nablaz_saved_reads is append-only: % refused', tg_op;
end;
$$;

drop trigger if exists nablaz_saved_reads_immutable on public.nablaz_saved_reads;
create trigger nablaz_saved_reads_immutable before update or delete on public.nablaz_saved_reads
  for each row execute function public.nablaz_saved_reads_immutable();

-- The write role (src/api/saved-read-store.ts): it can add a saved read and read one back, and can change nothing else.
-- Created without a password, so it cannot log in with one until an operator sets it, outside this file:
--   \password nablaz_saved_reads_writer
-- then the role's connection string is set as NABLAZ_SAVED_READ_DATABASE_URL. The reader checks the role's rights before
-- each save and refuses one that can do more.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'nablaz_saved_reads_writer') then
    create role nablaz_saved_reads_writer login nosuperuser nocreatedb nocreaterole noreplication nobypassrls noinherit connection limit 10;
  end if;
end;
$$;

revoke all on public.nablaz_saved_reads from public;
revoke all on public.nablaz_saved_reads from nablaz_saved_reads_writer;
grant usage on schema public to nablaz_saved_reads_writer;
grant select, insert on public.nablaz_saved_reads to nablaz_saved_reads_writer;
