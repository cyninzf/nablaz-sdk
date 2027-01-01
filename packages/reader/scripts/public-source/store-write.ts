// Everything that writes the public-source store, used by the hand-run ingester only (scripts/public-source/): the
// tables (migrations/s263-0001-public-source.sql, the same statements), one entry written, a removal, one marked gone.
//
// A removal on request covers one run, one workflow, one repository or one organization. Every entry inside it is
// deleted, and the removals table keeps fingerprints of the scope and the date, nothing else. Only the ingester reads
// that table, so that nothing inside a removed scope is listed again, later runs included; no route does (src/api/ never
// names it).

import { ENTRY_ID, jcs, sha256Hex, type PublicSourceEntry } from "../../src/api/public-source.ts";
import { ENTRIES, type Exec } from "../../src/api/public-source-store.ts";

/** Where a run sits, as GitHub names it now. An id not known yet is 0. */
export type Place = { runId: number; owner: string; ownerId: number; repo: string; repoId: number; path: string };
export const placeOf = (e: PublicSourceEntry): Place => ({ runId: e.run.id, owner: e.subject.owner, ownerId: e.subject.ownerId, repo: e.subject.repo, repoId: e.subject.repoId, path: e.run.workflowPath });

export const SCOPES = ["run", "workflow", "repository", "organization"] as const;
export type Scope = (typeof SCOPES)[number];
const fingerprint = (scope: Scope, by: "id" | "name", v: string) => sha256Hex(`nablaz.public-source.removal/1:${scope}:${by}:${v}`);
/**
 * What a removal of `scope` keeps of a place. A name can change and an id cannot, but a request gives a name, and the id
 * is known only once GitHub has answered: so both are kept, each when known. A name that passes to another owner stays
 * removed with it: on the side of not listing.
 */
export function fingerprints(scope: Scope, p: Place): string[] {
  const full = `${p.owner}/${p.repo}`.toLowerCase();
  const id = (n: number, v = String(n)) => (n ? [fingerprint(scope, "id", v)] : []);
  if (scope === "run") return id(p.runId);
  if (scope === "workflow") return [fingerprint(scope, "name", `${full}:${p.path}`), ...id(p.repoId, `${p.repoId}:${p.path}`)];
  if (scope === "repository") return [fingerprint(scope, "name", full), ...id(p.repoId)];
  return [fingerprint(scope, "name", p.owner.toLowerCase()), ...id(p.ownerId)];
}

export const TOMBSTONES = "public.nablaz_public_source_tombstones";

export const PUBLIC_SOURCE_DDL = [
  `create table if not exists ${ENTRIES} (
  id text primary key check (id ~ '^gh-aw-run-[0-9]{1,20}$'),
  source text not null check (source = 'gh-aw'),
  owner text not null,
  owner_id bigint not null,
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

export type PutResult = "written" | "unchanged" | "removed";

/** Writes one entry (the ingester only). One inside a removed scope is refused; an existing id keeps its frozen body. */
export async function putEntry(x: Exec, e: PublicSourceEntry): Promise<PutResult> {
  if (await removedScope(x, placeOf(e))) return "removed";
  const body = jcs(e);
  const rows = await x(
    `insert into ${ENTRIES} (id, source, owner, owner_id, repo, repo_id, owner_type, run_id, occurred_at, read_at, body, body_sha256, actions, has_outcome)
     values ($1, 'gh-aw', $2, $3, $4, $5, 'Organization', $6, $7, $8, $9, $10, $11, true) on conflict (id) do nothing returning id`,
    [e.id, e.subject.owner, e.subject.ownerId, e.subject.repo, e.subject.repoId, e.run.id, e.occurredAt, e.readAt, body, sha256Hex(body), e.facts.actions.length],
  );
  return rows.length ? "written" : "unchanged";
}

const keep = async (x: Exec, keys: Iterable<string>) => {
  for (const k of new Set(keys)) await x(`insert into ${TOMBSTONES} (key) values ($1) on conflict (key) do nothing`, [k]);
};

/**
 * Deletes every entry inside a scope and answers where each sat. Inside: by the place's name, by its id, or by the id
 * that name's entries carry (an entry keeps the name its repository had when it was read).
 */
async function dropInside(x: Exec, scope: Scope, p: Place): Promise<Place[]> {
  const inOrg = `(lower(owner) = lower($1) or owner_id = $2 or owner_id in (select owner_id from ${ENTRIES} where lower(owner) = lower($1)))`;
  const named = "lower(owner) = lower($1) and lower(repo) = lower($2)";
  const inRepo = `((${named}) or repo_id = $3 or repo_id in (select repo_id from ${ENTRIES} where ${named}))`;
  const [where, params]: [string, unknown[]] =
    scope === "run"
      ? ["run_id = $1", [p.runId]]
      : scope === "workflow"
        ? [`${inRepo} and body::jsonb->'run'->>'workflowPath' = $4`, [p.owner, p.repo, p.repoId, p.path]]
        : scope === "repository"
          ? [inRepo, [p.owner, p.repo, p.repoId]]
          : [inOrg, [p.owner, p.ownerId]];
  const gone = await x(`delete from ${ENTRIES} where ${where} returning owner, owner_id, repo, repo_id`, params);
  return gone.map((g) => ({ ...p, owner: String(g.owner), ownerId: Number(g.owner_id), repo: String(g.repo), repoId: Number(g.repo_id) }));
}

/**
 * The removed scope a place is inside, or null. A match by name alone also keeps the id GitHub has given since (and the
 * other way round), and deletes what was stored under it before a rename, so the scope holds under either name.
 */
export async function removedScope(x: Exec, p: Place): Promise<Scope | null> {
  let found: Scope | null = null;
  for (const scope of SCOPES) {
    const keys = fingerprints(scope, p);
    if (!keys.length) continue;
    const hit = await x(`select key from ${TOMBSTONES} where key in (${keys.map((_, i) => `$${i + 1}`).join(", ")})`, keys);
    if (!hit.length) continue;
    if (hit.length < keys.length) await keep(x, [...keys, ...(await dropInside(x, scope, p)).flatMap((q) => fingerprints(scope, q))]);
    found ??= scope;
  }
  return found;
}

/** A removal as asked for. `id`: GitHub's own number for the repository or organization, when the operator has it. */
export type Removal =
  | { scope: "run"; run: string }
  | { scope: "workflow"; repository: string; path: string; id?: number }
  | { scope: "repository"; repository: string; id?: number }
  | { scope: "organization"; organization: string; id?: number };

const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const FULL = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/;
const PATH = /^\.github\/workflows\/[^/@\s]+$/;

/** The place a removal names, or a refusal: a mistyped request must not pass for one that was carried out. */
function placeAsked(r: Removal): Place {
  const none: Place = { runId: 0, owner: "", ownerId: 0, repo: "", repoId: 0, path: "" };
  if (r.scope === "run") {
    if (!ENTRY_ID.test(r.run)) throw new Error("not a public-source entry id (gh-aw-run-<run id>)");
    return { ...none, runId: Number(r.run.slice("gh-aw-run-".length)) };
  }
  if (r.id !== undefined && !(Number.isSafeInteger(r.id) && r.id > 0)) throw new Error("--id must be GitHub's number for it");
  if (r.scope === "organization") {
    if (!LOGIN.test(r.organization)) throw new Error("not a GitHub organization login");
    return { ...none, owner: r.organization, ownerId: r.id ?? 0 };
  }
  const m = FULL.exec(r.repository);
  if (!m) throw new Error("not a repository (owner/repo)");
  if (r.scope === "workflow" && !PATH.test(r.path)) throw new Error("not a workflow path (.github/workflows/<file>)");
  return { ...none, owner: m[1]!, repo: m[2]!, repoId: r.id ?? 0, path: r.scope === "workflow" ? r.path : "" };
}

/**
 * Removal on request: every entry inside the scope deleted and the scope's fingerprints kept, in one transaction.
 * Answers how many entries went; none is a removal too (nothing inside is listed from then on). None where some were
 * expected means the entries hold an earlier name: ask again with GitHub's id.
 */
export async function remove(x: Exec, r: Removal): Promise<{ scope: Scope; entriesRemoved: number }> {
  const p = placeAsked(r);
  await x("begin");
  try {
    const gone = await dropInside(x, r.scope, p);
    await keep(x, [p, ...gone].flatMap((q) => fingerprints(r.scope, q)));
    await x("commit");
    return { scope: r.scope, entriesRemoved: gone.length };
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
export async function knownWriters(x: Exec): Promise<Omit<Place, "runId">[]> {
  const rows = await x(`select owner, owner_id, repo, repo_id, body::jsonb->'run'->>'workflowPath' as path from ${ENTRIES} order by occurred_at, id`);
  // The newest name wins: a repository can be renamed, its id stays.
  const by = new Map(rows.map((r) => [`${String(r.repo_id)}:${String(r.path)}`, { owner: String(r.owner), ownerId: Number(r.owner_id), repo: String(r.repo), repoId: Number(r.repo_id), path: String(r.path) }]));
  return [...by.values()];
}
