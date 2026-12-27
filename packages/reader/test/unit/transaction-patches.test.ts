// The two patches that make a failed batch transaction say what failed (patches/drizzle-orm@0.41.0.patch,
// patches/ponder@0.18.6.patch). Run against the installed, patched packages Ponder itself loads, with a fake pg client:
// no database. Reverting either patch fails this file.

import { realpathSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

const ponderDir = realpathSync(fileURLToPath(new URL("../../node_modules/ponder", import.meta.url)));
const sibling = dirname(ponderDir); // the .pnpm store directory Ponder resolves drizzle-orm and pg from
const load = (p: string) => import(pathToFileURL(p).href);

/** A pg.Pool whose one client fails where told. */
async function fakePool(fail: { begin?: string; statement?: string; rollback?: string }) {
  const pg = (await load(sibling + "/pg/lib/index.js")).default ?? (await load(sibling + "/pg/lib/index.js"));
  const released: unknown[] = [];
  const sent: string[] = [];
  const client = {
    processID: 4242,
    query: async (q: string | { text: string }) => {
      const text = typeof q === "string" ? q : q.text;
      sent.push(text);
      if (/^begin/i.test(text) && fail.begin) throw new Error(fail.begin);
      if (/^rollback/i.test(text) && fail.rollback) throw new Error(fail.rollback);
      if (/^select 1/i.test(text) && fail.statement) throw new Error(fail.statement);
      return { rows: [], rowCount: 0, fields: [], command: "SELECT" };
    },
    release: (e?: unknown) => void released.push(e),
  };
  class Pool extends pg.Pool {
    async connect() {
      return client as never;
    }
  }
  return { pool: new Pool(), released, sent };
}

async function drizzleOf(pool: unknown) {
  const { drizzle } = await load(sibling + "/drizzle-orm/node-postgres/index.js");
  const { sql } = await load(sibling + "/drizzle-orm/index.js");
  return { db: drizzle(pool), sql };
}

describe("drizzle-orm transaction(): the slot and the first error (patches/drizzle-orm@0.41.0.patch)", () => {
  it("BEGIN fails: the connection is released with the error (destroyed, never back in the pool), and the BEGIN error carries the PID", async () => {
    const { pool, released } = await fakePool({ begin: "Client has encountered a connection error and is not queryable" });
    const { db } = await drizzleOf(pool);
    const e = await db.transaction(async () => "never").catch((x: unknown) => x);
    expect((e as Error).message).toBe("Client has encountered a connection error and is not queryable");
    expect((e as { nablazPid?: number }).nablazPid).toBe(4242);
    expect(released).toHaveLength(1);
    expect(released[0]).toBe(e); // unpatched: the client is never released, and the pool loses the slot
  });

  it("a statement fails and so does ROLLBACK: the FIRST error is thrown, the rollback's rides along, the client is destroyed", async () => {
    const { pool, released, sent } = await fakePool({ statement: "terminating connection due to administrator command", rollback: "Client has encountered a connection error and is not queryable" });
    const { db, sql } = await drizzleOf(pool);
    const e = await db.transaction(async (tx: { execute: (q: unknown) => Promise<unknown> }) => tx.execute(sql.raw("select 1"))).catch((x: unknown) => x);
    expect((e as Error).message).toBe("terminating connection due to administrator command"); // unpatched: the rollback's
    expect(((e as { nablazRollbackError?: Error }).nablazRollbackError as Error).message).toBe("Client has encountered a connection error and is not queryable");
    expect((e as { nablazPid?: number }).nablazPid).toBe(4242);
    expect(sent.map((s) => s.split(" ")[0]!.toLowerCase())).toEqual(["begin", "select", "rollback"]);
    expect(released).toHaveLength(1);
    expect(released[0]).toBeInstanceOf(Error);
  });

  it("a statement fails, ROLLBACK succeeds: the client goes back to the pool (release with no error), as before", async () => {
    const { pool, released } = await fakePool({ statement: "boom" });
    const { db, sql } = await drizzleOf(pool);
    await expect(db.transaction(async (tx: { execute: (q: unknown) => Promise<unknown> }) => tx.execute(sql.raw("select 1")))).rejects.toThrow("boom");
    expect(released).toEqual([undefined]);
  });

  it("committed: released with no error", async () => {
    const { pool, released, sent } = await fakePool({});
    const { db } = await drizzleOf(pool);
    expect(await db.transaction(async () => 7)).toBe(7);
    expect(sent.map((s) => s.toLowerCase())).toEqual(["begin", "commit"]);
    expect(released).toEqual([undefined]);
  });
});

describe("Ponder's queryBuilder: one line per failed transaction attempt (patches/ponder@0.18.6.patch)", () => {
  const FAILED = Symbol.for("nablaz.ponder.failedEvent");
  const BATCH = Symbol.for("nablaz.ponder.batch");
  afterEach(() => {
    (globalThis as Record<symbol, unknown>)[FAILED] = undefined;
    (globalThis as Record<symbol, unknown>)[BATCH] = undefined;
  });

  async function qbWith(fail: { statement?: string; rollback?: string }) {
    const { pool } = await fakePool(fail);
    const { db } = await drizzleOf(pool);
    const { createQB } = await load(ponderDir + "/dist/esm/database/queryBuilder.js");
    const { NonRetryableUserError } = await load(ponderDir + "/dist/esm/internal/errors.js");
    const warn = vi.fn();
    const logger = { trace() {}, debug() {}, info() {}, warn, error() {}, child: () => logger };
    const metric = { observe() {}, inc() {} };
    const common = { logger, shutdown: { isKilled: false }, metrics: new Proxy({}, { get: () => metric }) };
    return { qb: createQB(db, { common, isAdmin: false }), warn, NonRetryableUserError };
  }

  it("a handler error: the line names the event, chain, block, tx and log index, the PID and the first error", async () => {
    const { qb, warn, NonRetryableUserError } = await qbWith({});
    const handlerError = new NonRetryableUserError("receipt read failed");
    (globalThis as Record<symbol, unknown>)[BATCH] = "8453:[47434700,47434760]:12";
    await expect(
      qb.transaction(async () => {
        (globalThis as Record<symbol, unknown>)[FAILED] = { error: handlerError, firstError: new Error("HTTP request failed. Status: 429"), event: "DelegationManager:RedeemedDelegation", chain: "base", block: "47434730", tx: "0xf6f508dd6a712427ca013536f2f6999806e4f6a9c243444f83f4675f8e094313", logIndex: 368 };
        throw handlerError;
      }),
    ).rejects.toBe(handlerError);
    const line = warn.mock.calls.map((c) => c[0]).find((x) => x.msg === "NablaZ transaction failed");
    expect(line).toEqual({
      msg: "NablaZ transaction failed",
      attempt: "1/10",
      pid: 4242,
      first_error: JSON.stringify("HTTP request failed. Status: 429"),
      rollback_error: "none",
      event: "DelegationManager:RedeemedDelegation",
      chain: "base",
      block: "47434730",
      tx: "0xf6f508dd6a712427ca013536f2f6999806e4f6a9c243444f83f4675f8e094313",
      log_index: 368,
      batch: "8453:[47434700,47434760]:12",
    });
    expect((globalThis as Record<symbol, unknown>)[FAILED]).toBeUndefined(); // the slot is used once
  });

  it("the connection dies inside a handler: Ponder wraps that error as one never to retry, but ROLLBACK failed too, so the batch is tried again and the process goes on", async () => {
    const { qb, warn } = await qbWith({ rollback: "Client has encountered a connection error and is not queryable" });
    const { IndexingFunctionError } = await load(ponderDir + "/dist/esm/internal/errors.js");
    let attempts = 0;
    const result = await qb.transaction(async () => {
      if (++attempts === 1) throw new IndexingFunctionError("Client has encountered a connection error and is not queryable");
      return "indexed";
    });
    expect(result).toBe("indexed");
    expect(attempts).toBe(2);
    expect(warn.mock.calls.filter((c) => c[0].msg === "NablaZ transaction failed")).toHaveLength(1);
  });

  it("a connection error outside any handler (the flush, the commit): no event, the batch, both errors", async () => {
    const { qb, warn, NonRetryableUserError } = await qbWith({ rollback: "Client has encountered a connection error and is not queryable" });
    (globalThis as Record<symbol, unknown>)[BATCH] = "8453:[47432230,47437230]:690";
    const flushError = new NonRetryableUserError("Connection terminated unexpectedly");
    let attempts = 0;
    expect(await qb.transaction(async () => { if (++attempts === 1) throw flushError; return "written"; })).toBe("written"); // tried again
    expect(attempts).toBe(2);
    const line = warn.mock.calls.map((c) => c[0]).find((x) => x.msg === "NablaZ transaction failed");
    expect(line).toMatchObject({ attempt: "1/10", pid: 4242, first_error: JSON.stringify("Connection terminated unexpectedly"), rollback_error: JSON.stringify("Client has encountered a connection error and is not queryable"), event: "none", chain: "none", block: "none", tx: "none", log_index: "none", batch: "8453:[47432230,47437230]:690" });
  });
});