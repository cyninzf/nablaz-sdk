// S255 round 2: the real reader app (src/api/index.ts) under vitest, for GET /search through its own route and
// adapters beside GET /read for the same rows. Ponder's virtual modules are given by the test's vi.mock: ponder:schema
// is ponder.schema.ts; ponder:api is this file's ponderApi(), a PGlite database with Ponder's own DDL (search-db.ts)
// and a fake provider per chain that counts every call. Not a test file itself.

import type { Address, Hex } from "viem";
import { CHAINS } from "../../src/chains.ts";
import { openTestDb, type TestDb } from "./search-db.ts";

/** The fake provider's state: every getCode asked (chain-address-block), the code of each address, and switches. */
export const provider = {
  calls: [] as string[],
  codes: new Map<string, Hex>(),
  /** dependencies()'s mandate, for GET /read's read-block label. */
  mandate: null as Address | null,
  /** When set, getCode never answers (a blocked provider). */
  hang: false,
};

export const harness: { t: TestDb | null } = { t: null };

function fakeClient(name: string) {
  return {
    getCode: ({ address, blockNumber }: { address: Address; blockNumber?: bigint }): Promise<Hex | undefined> => {
      provider.calls.push(`${name}-${address.toLowerCase()}-${blockNumber}`);
      if (provider.hang) return new Promise(() => {});
      return Promise.resolve(provider.codes.get(address.toLowerCase()) ?? "0x");
    },
    readContract: async ({ functionName }: { functionName: string }) => {
      if (functionName === "dependencies" && provider.mandate) return [provider.mandate];
      throw new Error(`fake provider: ${functionName} is not answered`);
    },
    getBlock: async () => ({ number: 1n, timestamp: 1n }),
  };
}

/** ponder:api for src/api/index.ts: the test database and one fake client per chain name. */
export async function ponderApi() {
  harness.t = await openTestDb();
  return { db: harness.t.db, publicClients: Object.fromEntries(Object.values(CHAINS).map((c) => [c.name, fakeClient(c.name)])) };
}

/** Ponder's /status as the reader's fetch sees it: each chain at `block`. */
export function statusFetch(block: number) {
  const real = globalThis.fetch;
  return async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof url === "string" || url instanceof URL ? url : url.url);
    if (u.pathname !== "/status") return real(url, init);
    const body = Object.fromEntries(Object.values(CHAINS).map((c) => [c.name, { block: { number: block, timestamp: 1_800_000_000 } }]));
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
}
