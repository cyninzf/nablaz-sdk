// The command. Nothing starts it by itself.
//
//   node --experimental-strip-types scripts/wikipedia-source/wikipedia-source.ts once
//   ... remove entry <the agent's version number>
//   ... remove article <title>        ... remove article --id <Wikipedia's page number>
//
// The database: NABLAZ_WIKIPEDIA_DATABASE_URL (a Postgres that already has migrations/s278-0001-wikipedia-source.sql;
// this never makes the tables there), or --db <folder>: a local PGlite, tables made. The connection must be a session of
// its own, not a transaction pooler's: the lock is held on it. `once` runs only with NABLAZ_WIKIPEDIA_SOURCE=on; a
// removal runs either way. SIGINT and SIGTERM stop it after what it is writing. Prints counts, never an answer of
// Wikipedia's; an error prints its code only.

import { wikipediaSourceEnabled, type Exec } from "../../src/api/wikipedia-source.ts";
import { once } from "./run.ts";
import { createTables, removeAsked, type Removal } from "./store.ts";
import { sleep } from "./wikipedia.ts";

/** Words of this file's own, safe to print. */
class Refused extends Error {}
const USAGE = "commands: once | remove entry <id> | remove article <title> | remove article --id <number>; database: NABLAZ_WIKIPEDIA_DATABASE_URL or --db <folder>";

async function open(dir: string | undefined): Promise<{ x: Exec; close: () => Promise<void> }> {
  if (dir) {
    const { PGlite } = await import("@electric-sql/pglite");
    const pg = new PGlite(dir);
    const x: Exec = async (t, p) => (await pg.query(t, p as any[])).rows as Record<string, unknown>[];
    await createTables(x);
    return { x, close: () => pg.close() };
  }
  const url = process.env.NABLAZ_WIKIPEDIA_DATABASE_URL;
  if (!url) throw new Refused(USAGE);
  // @ts-expect-error: pg ships no types (as src/api/saved-read-store.ts); what is used of it is typed here.
  const { default: pg } = (await import("pg")) as { default: { Client: new (o: object) => { on(e: "error", f: () => void): void; connect(): Promise<void>; query(t: string, p?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; end(): Promise<void> } } };
  const c = new pg.Client({ connectionString: url, application_name: "nablaz-wikipedia-source", statement_timeout: 10_000, lock_timeout: 5_000, connectionTimeoutMillis: 10_000 });
  // A lost connection fails the next statement; without a listener it would end the process with its message printed.
  c.on("error", () => {});
  await c.connect();
  return { x: async (t, p) => (await c.query(t, p)).rows, close: () => c.end() };
}

async function main() {
  const argv = process.argv.slice(2);
  const at = argv.indexOf("--db");
  const dir = at >= 0 ? argv.splice(at, 2)[1] : undefined;
  if (at >= 0 && !dir) throw new Refused(USAGE);
  const [cmd, scope, ...rest] = argv;
  let asked: Removal | null = null;
  if (cmd === "remove" && scope === "entry" && rest.length === 1) asked = { entry: rest[0]! };
  else if (cmd === "remove" && scope === "article" && rest[0] === "--id" && rest.length === 2) asked = { articleId: rest[1]! };
  else if (cmd === "remove" && scope === "article" && rest.length && rest[0] !== "--id") asked = { article: rest.join(" ") };
  else if (cmd !== "once" || scope !== undefined) throw new Refused(USAGE);
  if (!asked && !wikipediaSourceEnabled()) throw new Refused("NABLAZ_WIKIPEDIA_SOURCE is not on: nothing was asked and nothing was written");

  const stop = new AbortController();
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => stop.abort());
  const { x, close } = await open(dir);
  try {
    console.log(JSON.stringify(asked ? await removeAsked(x, asked) : await once(x, { fetch, now: Date.now, sleep, signal: stop.signal }), null, 1));
  } finally {
    await close();
  }
}

main().catch((e: unknown) => {
  const own = e instanceof Refused || (e instanceof Error && /^(not an |no article)/.test(e.message));
  console.error(own ? (e as Error).message : `failed: ${String((e as { code?: unknown })?.code ?? "no code").slice(0, 20)}`);
  process.exitCode = 1;
});
