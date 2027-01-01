-- EVERYDAY AGENT WORK FROM WIKIPEDIA (src/api/wikipedia-source.ts, scripts/wikipedia-source/). In public, outside
-- Ponder's build schema, so a reindex or a new build id never drops it.
-- NOT RUN by the PR that adds it: an operator runs it on the reader's database only when the source is turned on
-- (NABLAZ_WIKIPEDIA_SOURCE=on). The same statements are WIKIPEDIA_DDL in scripts/wikipedia-source/store.ts; a test holds
-- the two equal.
-- An entry is one edit ClueBot NG undid: three version numbers and their SHA-1, the article, the times. The checks hold
-- the proof: the article after equals the article before, and the undone edit differs. There is no column for a person,
-- a summary or a text.
-- The second table holds removals (one entry or one article): fingerprints and a date. No route reads it.

create table if not exists public.nablaz_wikipedia_entries (
  agent_version bigint primary key check (agent_version > 0),
  undone_version bigint not null check (undone_version > 0),
  before_version bigint not null check (before_version > 0),
  agent_sha1 text not null check (agent_sha1 ~ '^[0-9a-f]{40}$'),
  undone_sha1 text not null check (undone_sha1 ~ '^[0-9a-f]{40}$'),
  before_sha1 text not null check (before_sha1 ~ '^[0-9a-f]{40}$'),
  article_id bigint not null check (article_id > 0),
  article_title text not null,
  undone_at timestamptz not null,
  seconds_after integer not null check (seconds_after >= 0),
  approval_version bigint not null check (approval_version = 1230350619),
  latest boolean not null,
  checked_at timestamptz not null,
  constraint nablaz_wikipedia_entries_proven check (agent_sha1 = before_sha1 and undone_sha1 <> before_sha1)
);
create index if not exists nablaz_wikipedia_entries_time on public.nablaz_wikipedia_entries (undone_at desc, agent_version desc);
create index if not exists nablaz_wikipedia_entries_checked on public.nablaz_wikipedia_entries (checked_at);
create index if not exists nablaz_wikipedia_entries_article on public.nablaz_wikipedia_entries (article_id);

create table if not exists public.nablaz_wikipedia_removals (
  key text primary key check (key ~ '^[0-9a-f]{64}$'),
  removed_at timestamptz not null default now()
);
