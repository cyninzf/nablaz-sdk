// Carries saved copies (public.nablaz_saved_reads) from one database to another: what is needed before the database they
// were saved in is removed. Each copy arrives as it was, its bytes, its time and its caller's hash; its address is the
// SHA-256 of its bytes, so it opens under the same one. Nothing is changed or removed on either side. It may be run while
// both are in use and as often as wanted: a run adds what the new database does not have yet.
//
//   NABLAZ_SAVED_READ_FROM_URL=… NABLAZ_SAVED_READ_TO_URL=… node --experimental-strip-types scripts/carry-saved-reads.ts
//
// Both are connection strings of the narrow role (migrations/s261-0001-saved-reads.sql, run on both), which is enough.
// Prints counts only. Every copy is checked against its address on both sides; one that differs stops the run (exit 1).

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

export type Db = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };
const TABLE = "public.nablaz_saved_reads";
const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

/** Every id in the table, each checked against its bytes. One body at a time in memory. */
async function checkedIds(db: Db, name: string, page: number): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let last = ""; ; ) {
    const { rows } = await db.query(`select id from ${TABLE} where id > $1 order by id limit $2`, [last, page]);
    if (!rows.length) return ids;
    for (const r of rows) {
      const id = String(r.id);
      const [row] = (await db.query(`select body from ${TABLE} where id = $1`, [id])).rows;
      if (sha256(String(row?.body)) !== id) throw new Error(`the ${name} database: the bytes of ${id} are not its address's; nothing was carried after it was found`);
      ids.add(id);
    }
    last = String(rows.at(-1)!.id);
  }
}

export async function carrySavedReads(from: Db, to: Db, { page = 1000 } = {}): Promise<{ from: number; carried: number; there: number; to: number }> {
  const source = await checkedIds(from, "old", page);
  const target = await checkedIds(to, "new", page);
  let carried = 0;
  for (const id of source) {
    if (target.has(id)) continue;
    // The time as text, so no digit of it is lost on the way.
    const [r] = (await from.query(`select body, caller, created_at::text as at from ${TABLE} where id = $1`, [id])).rows;
    await to.query(`insert into ${TABLE} (id, body, caller, created_at) values ($1, $2, $3, $4::timestamptz) on conflict (id) do nothing`, [id, r!.body, r!.caller, r!.at]);
    const [back] = (await to.query(`select body from ${TABLE} where id = $1`, [id])).rows;
    if (back?.body !== r!.body) throw new Error(`the new database: ${id} did not arrive as it was`);
    carried++;
  }
  const [n] = (await to.query(`select count(*)::int as n from ${TABLE}`)).rows;
  return { from: source.size, carried, there: source.size - carried, to: Number(n!.n) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [a, b] = [process.env.NABLAZ_SAVED_READ_FROM_URL, process.env.NABLAZ_SAVED_READ_TO_URL];
  if (!a || !b || a === b) {
    console.error("set NABLAZ_SAVED_READ_FROM_URL and NABLAZ_SAVED_READ_TO_URL, two different databases");
    process.exit(2);
  }
  // @ts-expect-error: pg ships no types; Db is the part used here.
  const { default: pg } = await import("pg");
  const [from, to] = [a, b].map((connectionString) => new pg.Client({ connectionString, connectionTimeoutMillis: 10_000, application_name: "nablaz-saved-read-carry" }));
  try {
    await from.connect();
    await to.connect();
    console.log(JSON.stringify(await carrySavedReads(from, to)));
  } catch (e) {
    // A driver's message can name the database's address: its code only. An error of this file has none.
    const code = (e as { code?: unknown }).code;
    console.error(code ? `the database answered with an error (${String(code)})` : (e as Error).message);
    process.exitCode = 1;
  } finally {
    await Promise.allSettled([from.end(), to.end()]);
  }
}
