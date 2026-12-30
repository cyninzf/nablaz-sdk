// Everything that writes the Wikipedia entries (src/api/wikipedia-source.ts), used by the command only: the tables
// (migrations/s278-0001-wikipedia-source.sql, the same statements), one entry written or checked again, and removal.
//
// A removal covers one entry or one article. What is inside is deleted and never listed again: the removals table keeps
// fingerprints and a date, and every write looks there first, in the same statement. Only the command reads that table.

import { createHash } from "node:crypto";
import { APPROVAL_VERSION, ENTRIES, type Exec } from "../../src/api/wikipedia-source.ts";

export const REMOVALS = "public.nablaz_wikipedia_removals";

export const WIKIPEDIA_DDL = [
  `create table if not exists ${ENTRIES} (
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
  approval_version bigint not null check (approval_version = ${APPROVAL_VERSION}),
  latest boolean not null,
  checked_at timestamptz not null,
  constraint nablaz_wikipedia_entries_proven check (agent_sha1 = before_sha1 and undone_sha1 <> before_sha1)
)`,
  `create index if not exists nablaz_wikipedia_entries_time on ${ENTRIES} (undone_at desc, agent_version desc)`,
  `create index if not exists nablaz_wikipedia_entries_checked on ${ENTRIES} (checked_at)`,
  `create index if not exists nablaz_wikipedia_entries_article on ${ENTRIES} (article_id)`,
  `create table if not exists ${REMOVALS} (
  key text primary key check (key ~ '^[0-9a-f]{64}$'),
  removed_at timestamptz not null default now()
)`,
];
export async function createTables(x: Exec) {
  for (const s of WIKIPEDIA_DDL) await x(s);
}

export type Entry = {
  agentVersion: number; undoneVersion: number; beforeVersion: number;
  agentSha1: string; undoneSha1: string; beforeSha1: string;
  articleId: number; articleTitle: string;
  undoneAt: string; secondsAfter: number; latest: boolean; checkedAt: string;
};

const key = (scope: "entry" | "article", by: "id" | "title", v: string) => createHash("sha256").update(`nablaz.wikipedia.removal/1:${scope}:${by}:${v}`).digest("hex");
/** A title as Wikipedia writes it: spaces, not underscores, and a capital first letter. */
export const titleOf = (t: string) => {
  const s = t.replace(/[_\s]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const entryKey = (id: number) => key("entry", "id", String(id));
const articleKeys = (a: { id?: number; title?: string }) => [...(a.id ? [key("article", "id", String(a.id))] : []), ...(a.title ? [key("article", "title", titleOf(a.title))] : [])];
export const keysOf = (e: { agentVersion: number; articleId: number; articleTitle: string }) => [entryKey(e.agentVersion), ...articleKeys({ id: e.articleId, title: e.articleTitle })];

const list = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `$${i + from}`).join(", ");

/** Writes an entry. False when it is there already, or inside a removal. */
export async function putEntry(x: Exec, e: Entry): Promise<boolean> {
  const rows = await x(
    `insert into ${ENTRIES} (agent_version, undone_version, before_version, agent_sha1, undone_sha1, before_sha1, article_id, article_title, undone_at, seconds_after, approval_version, latest, checked_at)
     select $1::bigint, $2::bigint, $3::bigint, $4::text, $5::text, $6::text, $7::bigint, $8::text, $9::timestamptz, $10::integer, ${APPROVAL_VERSION}, $11::boolean, $12::timestamptz
     where not exists (select 1 from ${REMOVALS} where key in (${list(3, 13)}))
     on conflict (agent_version) do nothing returning agent_version`,
    [e.agentVersion, e.undoneVersion, e.beforeVersion, e.agentSha1, e.undoneSha1, e.beforeSha1, e.articleId, e.articleTitle, e.undoneAt, e.secondsAfter, e.latest, e.checkedAt, ...keysOf(e)],
  );
  return rows.length > 0;
}

/** The versions of `ids` the command need not read again: stored, or removed by their own number. */
export async function known(x: Exec, ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const stored = await x(`select agent_version from ${ENTRIES} where agent_version in (${list(ids.length)})`, ids);
  const keys = new Map(ids.map((id) => [entryKey(id), id]));
  const gone = await x(`select key from ${REMOVALS} where key in (${list(ids.length)})`, [...keys.keys()]);
  return new Set([...stored.map((r) => Number(r.agent_version)), ...gone.map((r) => keys.get(String(r.key))!)]);
}

/** An entry read again and unchanged: its article's title, whether the agent's version is the latest, and when. */
export async function markChecked(x: Exec, id: number, c: { title: string; latest: boolean; at: string }) {
  await x(`update ${ENTRIES} set article_title = $2, latest = $3, checked_at = $4 where agent_version = $1`, [id, c.title, c.latest, c.at]);
}

/** Keys kept and entries deleted in one statement: there is no moment with one and not the other. */
const drop = async (x: Exec, keys: string[], where: string, params: unknown[]) =>
  (
    await x(
      `with kept as (insert into ${REMOVALS} (key) values ${keys.map((_, i) => `($${i + 1 + params.length})`).join(", ")} on conflict (key) do nothing)
       delete from ${ENTRIES} where ${where} returning agent_version, article_id, article_title`,
      [...params, ...keys],
    )
  ).length;

export const dropEntry = (x: Exec, id: number) => drop(x, [entryKey(id)], "agent_version = $1", [id]);
export const dropArticle = (x: Exec, a: { id: number; title: string }) => drop(x, articleKeys(a), "article_id = $1", [a.id]);

/** Whether an entry read again now sits inside a removal (its article was renamed to a removed title). */
export async function insideRemoval(x: Exec, e: { agentVersion: number; articleId: number; articleTitle: string }): Promise<boolean> {
  return (await x(`select 1 from ${REMOVALS} where key in (${list(3)})`, keysOf(e))).length > 0;
}

export type Removal = { entry: string } | { article: string } | { articleId: string };
const NUMBER = /^[1-9][0-9]{0,14}$/;

/**
 * Removal on request. The entries table is locked first, so an entry being written at that moment is either deleted
 * here or refused by the kept key. Answers how many entries went; none is a removal too.
 */
export async function removeAsked(x: Exec, r: Removal): Promise<{ entriesRemoved: number }> {
  if ("entry" in r && !NUMBER.test(r.entry)) throw new Error("not an entry id (the agent's version number)");
  if ("articleId" in r && !NUMBER.test(r.articleId)) throw new Error("not an article id (Wikipedia's page number)");
  if ("article" in r && !titleOf(r.article)) throw new Error("no article title given");
  await x("begin");
  try {
    await x(`lock table ${ENTRIES} in share row exclusive mode`);
    let n = 0;
    if ("entry" in r) n = await dropEntry(x, Number(r.entry));
    else {
      const by: [string, unknown] = "article" in r ? ["article_title = $1", titleOf(r.article)] : ["article_id = $1", Number(r.articleId)];
      const inside = await x(`select distinct article_id, article_title from ${ENTRIES} where article_id in (select article_id from ${ENTRIES} where ${by[0]})`, [by[1]]);
      const keys = new Set([
        ...articleKeys("article" in r ? { title: r.article } : { id: Number(r.articleId) }),
        ...inside.flatMap((a) => articleKeys({ id: Number(a.article_id), title: String(a.article_title) })),
      ]);
      n = await drop(x, [...keys], `article_id in (select article_id from ${ENTRIES} where ${by[0]})`, [by[1]]);
    }
    await x("commit");
    return { entriesRemoved: n };
  } catch (e) {
    await x("rollback");
    throw e;
  }
}
