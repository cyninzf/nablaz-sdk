// The public-source entries as the reader serves them: reads only, plain SQL with $n parameters, run through an Exec the
// caller gives (Ponder's handle in src/api/index.ts, PGlite in the tests). Everything that writes, and the table of
// removals, is the ingester's (scripts/public-source/store-write.ts): no route reads that table, so no answer can tell
// what was removed (a run, a workflow, a repository or an organization) from what was never listed.

import type { StoredEntry } from "./public-source.ts";

export type Exec = (text: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

export const ENTRIES = "public.nablaz_public_source_entries";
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
    `select count(*)::int as entries, coalesce(sum(actions), 0)::int as actions, count(*) filter (where has_outcome)::int as outcomes from ${ENTRIES}`,
  );
  return { entries: Number(r?.entries ?? 0), actions: Number(r?.actions ?? 0), outcomes: Number(r?.outcomes ?? 0) };
}
