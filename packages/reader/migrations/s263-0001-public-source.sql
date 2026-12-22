-- S263 phase 1: PUBLIC-SOURCE ENTRIES (src/api/public-source.ts, src/api/public-source-store.ts). In public, outside
-- Ponder's build schema, so a reindex or a new build id never drops it (as public.nablaz_saved_reads, S261).
-- NOT RUN by the PR that adds it: an operator runs it on the reader's database only when the CTO turns the feature on
-- (NABLAZ_PUBLIC_SOURCE=on) after the legal read. Until then every public-source read answers 503.
-- The same statements are PUBLIC_SOURCE_DDL in src/api/public-source-store.ts (the tests and the hand-run ingester's
-- PGlite database run them from there); a test checks the two stay equal.

create table if not exists public.nablaz_public_source_entries (
  id text primary key check (id ~ '^gh-aw-run-[0-9]{1,20}$'),
  source text not null check (source = 'gh-aw'),
  owner text not null,
  repo text not null,
  repo_id bigint not null,
  owner_type text not null check (owner_type = 'Organization'),
  run_id bigint not null unique,
  occurred_at timestamptz not null,
  read_at timestamptz not null,
  body text not null,
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  actions integer not null,
  has_outcome boolean not null,
  source_status text not null default 'available' check (source_status in ('available', 'source no longer available')),
  status_at timestamptz
);
create index if not exists nablaz_public_source_entries_owner on public.nablaz_public_source_entries (lower(owner), lower(repo), occurred_at desc);
create index if not exists nablaz_public_source_entries_time on public.nablaz_public_source_entries (occurred_at desc, id desc);

create table if not exists public.nablaz_public_source_tombstones (
  key text primary key check (key ~ '^[0-9a-f]{64}$'),
  removed_at timestamptz not null default now(),
  reason text not null check (reason = 'removed on request')
);
