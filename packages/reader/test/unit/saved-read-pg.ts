// The saved read's write connection under vitest: `pg` as src/api/saved-read-store.ts uses it, over a PGlite database.
// A transaction opened by it runs as `role.name` (the write role by default) with writes allowed; every other statement
// on that database runs as Ponder's read-only pool does once readOnly() is called. Not a test file itself.

import type { PGlite } from "@electric-sql/pglite";

// Named here, not imported: the store imports `pg`, which this file stands in for.
export const role = { name: "nablaz_saved_reads_writer" };
/** Connections opened, and the settings each pool was made with. */
export const opened: { pools: Record<string, unknown>[]; connects: number } = { pools: [], connects: 0 };

/** Set: the database does not answer, so no connection is given. */
export const down = { on: false };

/** Every statement the write connection sends, in order, while a test sets a list here. */
export const statements: { seen: string[] | null } = { seen: null };

export const readOnly = (pg: PGlite) => pg.exec("set default_transaction_read_only = on");
/** The operator's own session: writes allowed while `f` runs. */
export async function asOperator<T>(pg: PGlite, f: () => Promise<T>): Promise<T> {
  await pg.exec("set default_transaction_read_only = off");
  try {
    return await f();
  } finally {
    await readOnly(pg);
  }
}

export function fakePg(database: () => PGlite) {
  class Pool {
    constructor(o: Record<string, unknown>) {
      opened.pools.push(o);
    }
    on() {
      return this;
    }
    async connect() {
      if (down.on) throw Object.assign(new Error("connect ECONNREFUSED db.internal"), { code: "ECONNREFUSED" });
      opened.connects++;
      let end: (how: "commit" | "rollback") => void = () => {};
      let done: Promise<unknown> = Promise.resolve();
      let tx: any = null;
      return {
        query: async (sql: string, values: unknown[] = []) => {
          statements.seen?.push(sql);
          if (sql === "begin read write") {
            await new Promise<void>((ready, failed) => {
              done = database()
                .transaction(async (t) => {
                  await t.exec(`set transaction read write; set local role "${role.name}"`);
                  tx = t;
                  const how = new Promise<"commit" | "rollback">((r) => (end = r));
                  ready();
                  if ((await how) === "rollback") await t.rollback();
                })
                .catch(failed);
            });
            return { rows: [] };
          }
          if (sql === "commit" || sql === "rollback") {
            end(sql);
            await done;
            return { rows: [] };
          }
          // Outside a transaction: one read, as the write role.
          if (tx === null)
            return database().transaction(async (t) => {
              await t.exec(`set local role "${role.name}"`);
              return { rows: (await t.query(sql, values)).rows };
            });
          return { rows: (await tx.query(sql, values)).rows };
        },
        release: () => {},
      };
    }
  }
  return { default: { Pool } };
}
