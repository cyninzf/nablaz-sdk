// S263 phase 1: the public-source store (migrations/s263-0001-public-source.sql). Plain SQL with $n parameters, run
// through an Exec the caller gives: PGlite in the tests and in the hand-run ingester (scripts/public-source/), Ponder's
// handle in the served reader (src/api/index.ts, reads only). Removal (CTO ruling): an entry id in, the entry gone from
// every read, a tombstone kept with no facts (only tombstoneKey(id)), so a later ingest of the same run is refused.

import { ENTRY_ID, jcs, sha256Hex, tombstoneKey, type PublicSourceEntry, type StoredEntry } from "./public-source.ts";

export type Exec = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

export const ENTRIES = "public.nablaz_public_source_entries";
export const TOMBSTONES = "public.nablaz_public_source_tombstones";

export const PUBLIC_SOURCE_DDL = [
  `create table if not exists ${ENTRIES} (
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
)`,
  `create index if not exists nablaz_public_source_entries_owner on ${ENTRIES} (lower(owner), lower(repo), occurred_at desc)`,
  `create index if not exists nablaz_public_source_entries_time on ${ENTRIES} (occurred_at desc, id desc)`,
  `create table if not exists ${TOMBSTONES} (
  key text primary key check (key ~ '^[0-9a-f]{64}$'),
  removed_at timestamptz not null default now(),
  reason text not null check (reason = 'removed on request')
)`,
];

export async function migrate(x: Exec) {
  for (const s of PUBLIC_SOURCE_DDL) await x(s);
}

export type PutResult = "written" | "unchanged" | "tombstoned";

/** Writes one entry (the ingester only). A tombstoned id is refused; an existing id keeps its frozen body. */
export async function putEntry(x: Exec, e: PublicSourceEntry): Promise<PutResult> {
  if (await isTombstoned(x, e.id)) return "tombstoned";
  const body = jcs(e);
  const rows = await x(
    `insert into ${ENTRIES} (id, source, owner, repo, repo_id, owner_type, run_id, occurred_at, read_at, body, body_sha256, actions, has_outcome)
     values ($1, 'gh-aw', $2, $3, $4, 'Organization', $5, $6, $7, $8, $9, $10, true) on conflict (id) do nothing returning id`,
    [e.id, e.subject.owner, e.subject.repo, e.subject.repoId, e.run.id, e.occurredAt, e.readAt, body, sha256Hex(body), e.facts.actions.length],
  );
  return rows.length ? "written" : "unchanged";
}

export async function isTombstoned(x: Exec, id: string): Promise<boolean> {
  return (await x(`select 1 from ${TOMBSTONES} where key = $1`, [tombstoneKey(id)])).length > 0;
}

/** Removal on request: the entry deleted and a tombstone written, in one transaction. Answers whether an entry was there. */
export async function removeEntry(x: Exec, id: string): Promise<{ removed: boolean; tombstone: string }> {
  if (!ENTRY_ID.test(id)) throw new Error("not a public-source entry id");
  const key = tombstoneKey(id);
  await x("begin");
  try {
    const gone = await x(`delete from ${ENTRIES} where id = $1 returning id`, [id]);
    await x(`insert into ${TOMBSTONES} (key, reason) values ($1, 'removed on request') on conflict (key) do nothing`, [key]);
    await x("commit");
    return { removed: gone.length > 0, tombstone: key };
  } catch (e) {
    await x("rollback");
    throw e;
  }
}

/** Ruling 3: a source answering 404 later marks the entry; its frozen body and fingerprints are kept. */
export async function setSourceStatus(x: Exec, id: string, gone: boolean, at: string) {
  await x(`update ${ENTRIES} set source_status = $2, status_at = $3 where id = $1`, [id, gone ? "source no longer available" : "available", at]);
}

const stored = (r: Record<string, unknown>): StoredEntry => ({
  id: String(r.id),
  body: String(r.body),
  bodySha256: String(r.body_sha256),
  sourceStatus: String(r.source_status),
  statusAt: r.status_at === null || r.status_at === undefined ? null : new Date(String(r.status_at)).toISOString(),
});

export const READ_MAX = 200;

/** An organization's (or one repository's) entries, newest first. */
export async function entriesOf(x: Exec, owner: string, repo: string | null, limit = READ_MAX): Promise<StoredEntry[]> {
  const rows = repo
    ? await x(`select * from ${ENTRIES} where lower(owner) = lower($1) and lower(repo) = lower($2) order by occurred_at desc, id desc limit $3`, [owner, repo, limit])
    : await x(`select * from ${ENTRIES} where lower(owner) = lower($1) order by occurred_at desc, id desc limit $2`, [owner, limit]);
  return rows.map(stored);
}

export async function entryById(x: Exec, id: string): Promise<StoredEntry | null> {
  const [r] = await x(`select * from ${ENTRIES} where id = $1`, [id]);
  return r ? stored(r) : null;
}

/** The newest entries across the store (GET /feed's public-source block). */
export async function recentEntries(x: Exec, limit: number): Promise<StoredEntry[]> {
  return (await x(`select * from ${ENTRIES} order by occurred_at desc, id desc limit $1`, [limit])).map(stored);
}

export async function counts(x: Exec) {
  const [r] = await x(
    `select count(*)::int as entries, coalesce(sum(actions), 0)::int as actions, count(*) filter (where has_outcome)::int as outcomes,
            (select count(*)::int from ${TOMBSTONES}) as tombstones from ${ENTRIES}`,
  );
  return { entries: Number(r?.entries ?? 0), actions: Number(r?.actions ?? 0), outcomes: Number(r?.outcomes ?? 0), tombstones: Number(r?.tombstones ?? 0) };
}
