// Everything that writes the public-source store, used by the hand-run ingester only (scripts/public-source/): the
// tables (migrations/s263-0001-public-source.sql, the same statements), one entry written, one removed, one marked gone.
//
// Removal on request: the entry is deleted, and the removals table keeps a fingerprint of its id and the date, nothing
// else. Only the ingester reads that table, so that the same run is not listed again; no route does (src/api/ never
// names it).

import { ENTRY_ID, jcs, sha256Hex, type PublicSourceEntry } from "../../src/api/public-source.ts";
import { ENTRIES, type Exec } from "../../src/api/public-source-store.ts";

/** The fingerprint a removal keeps: no fact of the removed entry. */
export const tombstoneKey = (id: string) => sha256Hex(`nablaz.public-source.tombstone/1:${id}`);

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
  removed_at timestamptz not null default now()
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
    await x(`insert into ${TOMBSTONES} (key) values ($1) on conflict (key) do nothing`, [key]);
    await x("commit");
    return { removed: gone.length > 0, tombstone: key };
  } catch (e) {
    await x("rollback");
    throw e;
  }
}

/** A source answering 404 later marks the entry; its frozen body and fingerprints are kept. */
export async function setSourceStatus(x: Exec, id: string, gone: boolean, at: string) {
  await x(`update ${ENTRIES} set source_status = $2, status_at = $3 where id = $1`, [id, gone ? "source no longer available" : "available", at]);
}

/** Whether an entry is stored (so its run is not read again). */
export async function isStored(x: Exec, id: string): Promise<boolean> {
  return (await x(`select 1 from ${ENTRIES} where id = $1`, [id])).length > 0;
}

/** The workflows that have written an output NablaZ holds an entry for: the ones a run reads in full. */
export async function knownWriters(x: Exec): Promise<{ owner: string; repo: string; repoId: number; path: string }[]> {
  const rows = await x(`select owner, repo, repo_id, body::jsonb->'run'->>'workflowPath' as path from ${ENTRIES} order by occurred_at, id`);
  // The newest name wins: a repository can be renamed, its id stays.
  const by = new Map(rows.map((r) => [`${String(r.repo_id)}:${String(r.path)}`, { owner: String(r.owner), repo: String(r.repo), repoId: Number(r.repo_id), path: String(r.path) }]));
  return [...by.values()];
}
