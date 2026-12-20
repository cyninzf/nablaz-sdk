-- S261: SAVED READ v0 (src/api/saved-read.ts). One row per saved read: the frozen document's canonical bytes (RFC 8785,
-- JCS) and their SHA-256 as the id. In public, outside Ponder's build schema, so a reindex or a new build id never drops
-- it (as public.nablaz_stall_restarts, #78). Written once, never changed: no UPDATE, no DELETE (the trigger refuses both).
-- NOT RUN by the PR that adds it: an operator runs it on the reader's database when saved reads are switched on
-- (NABLAZ_SAVED_READ=on). Until then both routes answer 503.

create table if not exists public.nablaz_saved_reads (
  id text primary key check (id ~ '^[0-9a-f]{64}$'),
  body text not null,
  created_at timestamptz not null default now()
);

create or replace function public.nablaz_saved_reads_immutable() returns trigger language plpgsql as $$
begin
  raise exception 'nablaz_saved_reads is append-only: % refused', tg_op;
end;
$$;

drop trigger if exists nablaz_saved_reads_immutable on public.nablaz_saved_reads;
create trigger nablaz_saved_reads_immutable before update or delete on public.nablaz_saved_reads
  for each row execute function public.nablaz_saved_reads_immutable();
