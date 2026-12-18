// S256: the real reader app (src/api/index.ts) under vitest, for GET /read and the tx door at any size: Ponder's virtual
// modules are given by the test's vi.mock: ponder:schema is ponder.schema.ts; ponder:api is this file's ponderApi(), a
// PGlite database with Ponder's own DDL (search-db.ts) and a fake provider per chain: getCode from `provider.codes`, the
// account's dependencies() from `provider.mandate`, nothing else. The S255 search harness (#74) is the model. Not a
// test file itself.

import type { Address, Hex } from "viem";
import { CHAINS } from "../../src/chains.ts";
import { openTestDb, type TestDb } from "./search-db.ts";

export const harness: { t: TestDb | null; failStatement: RegExp | null; statements: string[] } = { t: null, failStatement: null, statements: [] };

/**
 * The fake provider's state: the code of each address, and dependencies()'s mandate. S257 P4: `answer`, when set, answers
 * any other read (undefined: not answered), and `blockTime` is getBlock's timestamp (1 when unset).
 */
export const provider = {
  codes: new Map<string, Hex>(),
  mandate: null as Address | null,
  answer: null as null | ((x: { functionName: string; address: Address; args?: readonly unknown[]; blockNumber?: bigint }) => unknown),
  blockTime: null as bigint | null,
};

async function readContract(name: string, x: { functionName: string; address: Address; args?: readonly unknown[]; blockNumber?: bigint }) {
  if (x.functionName === "dependencies" && provider.mandate) return [provider.mandate];
  const r = provider.answer?.(x);
  if (r !== undefined) return r;
  throw new Error(`fake provider ${name}: ${x.functionName} is not answered`);
}

function fakeClient(name: string) {
  return {
    getCode: async ({ address }: { address: Address }): Promise<Hex | undefined> => provider.codes.get(address.toLowerCase()) ?? "0x",
    readContract: async (x: { functionName: string; address: Address; args?: readonly unknown[]; blockNumber?: bigint }) => readContract(name, x),
    multicall: async ({ contracts, blockNumber }: { contracts: { functionName: string; address: Address; args?: readonly unknown[] }[]; blockNumber?: bigint }) =>
      Promise.all(
        contracts.map((c) =>
          readContract(name, { ...c, blockNumber }).then(
            (result) => ({ status: "success" as const, result }),
            (error) => ({ status: "failure" as const, error }),
          ),
        ),
      ),
    getBlock: async () => ({ number: 1n, timestamp: provider.blockTime ?? 1n }),
    getTransaction: async () => {
      throw new Error(`fake provider ${name}: getTransaction is not answered`);
    },
  };
}

/**
 * ponder:api for src/api/index.ts: the test database and a silent client per chain. Every raw statement run in a
 * transaction is recorded; one matching `failStatement` fails as Postgres does when statement_timeout stops it
 * (57014): PGlite does not enforce statement_timeout, so the stop is given, not waited for.
 */
export async function ponderApi() {
  harness.t = await openTestDb();
  const db = harness.t.db;
  const transaction = db.transaction.bind(db);
  db.transaction = (fn: (tx: any) => Promise<unknown>) =>
    transaction(async (tx: any) => {
      const execute = tx.execute.bind(tx);
      tx.execute = async (q: any) => {
        const text = String(q?.queryChunks?.map((c: any) => (typeof c === "string" ? c : (c?.value ?? []).join(""))).join("") ?? q);
        harness.statements.push(text);
        if (harness.failStatement?.test(text)) throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
        return execute(q);
      };
      return fn(tx);
    });
  return { db, publicClients: Object.fromEntries(Object.values(CHAINS).map((c) => [c.name, fakeClient(c.name)])) };
}

/** Ponder's /status as the reader's fetch sees it: each chain at `block`. */
export function statusFetch(block: number, timestamp = 1_800_000_000) {
  const real = globalThis.fetch;
  return async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof url === "string" || url instanceof URL ? url : url.url);
    if (u.pathname !== "/status") return real(url, init);
    const body = Object.fromEntries(Object.values(CHAINS).map((c) => [c.name, { block: { number: block, timestamp } }]));
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
}
