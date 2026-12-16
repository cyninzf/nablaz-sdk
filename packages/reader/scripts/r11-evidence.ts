// R11 (S253): record the chain reads the verified-account rule makes for recorded receipts, so the unit tests replay
// them with no RPC. For each tx: its `to` and `input`, and every read verifyRoots makes (eth_getCode, eth_getStorageAt,
// eth_getLogs, eth_getBlockByNumber trimmed to its number and hash and each tx's hash, type and authorization list,
// debug_traceTransaction), keyed by
// replayKey. Prints nothing but counts; never an RPC URL.
//
// Usage, from packages/reader, with the Arbitrum One and Base RPC variables set (src/chains.ts CHAINS[<id>].rpcEnv):
//   node --experimental-strip-types scripts/r11-evidence.ts <out.json> <receipts.json>...

import { readFileSync, writeFileSync } from "node:fs";
import { createPublicClient, http, type Address, type Hex } from "viem";
import type { ReceiptLogLike } from "../src/delegation.ts";
import { DELEGATION_MANAGER } from "../src/verified-delegators.ts";
import { resetR11, verifyRoots, type RootReader } from "../src/verified-root.ts";
import { CHAINS } from "../src/chains.ts";

// The two chains R11 is measured on, their RPC variable names from the canonical module (scripts/check-env-names.sh).
const RPC: Record<number, string> = Object.fromEntries([42161, 8453].map((id) => [id, Object.values(CHAINS).find((c) => c.chainId === id)!.rpcEnv]));

/** The key a recorded read is stored and replayed under. */
export function replayKey(kind: string, a: Record<string, unknown>): string {
  return `${kind}:${JSON.stringify(a, (_, v) => (typeof v === "bigint" ? v.toString() : typeof v === "string" ? v.toLowerCase() : v))}`;
}

/** A RootReader that records every read into `out`. */
export function recording(chainId: number, out: Record<string, unknown>): RootReader {
  const url = process.env[RPC[chainId]!];
  if (!url) throw new Error(`${RPC[chainId]} is not set`);
  const c = createPublicClient({ transport: http(url, { retryCount: 3 }) });
  return {
    getCode: async (a) => {
      const v = await c.getCode(a);
      out[replayKey("getCode", { chainId, address: a.address, blockNumber: a.blockNumber ?? "latest" })] = v ?? "0x";
      return v;
    },
    getStorageAt: async (a) => {
      const v = await c.getStorageAt(a);
      out[replayKey("getStorageAt", { chainId, ...a })] = v ?? null;
      return v;
    },
    request: async (a) => {
      let v = (await c.request(a as never)) as any;
      if (a.method === "eth_getBlockByNumber" && v) v = { number: v.number, hash: v.hash, transactions: v.transactions.map((t: any) => ({ hash: t.hash, type: t.type, ...(t.authorizationList ? { authorizationList: t.authorizationList } : {}) })) };
      out[replayKey("request", { chainId, ...a })] = v;
      return v;
    },
  };
}

/** A RootReader that answers only from a recording; a read not recorded throws. */
export function replaying(chainId: number, rec: Record<string, unknown>): RootReader {
  const get = (k: string) => {
    if (!(k in rec)) throw new Error(`not recorded: ${k}`);
    return rec[k] as any;
  };
  return {
    getCode: async (a) => {
      const v = get(replayKey("getCode", { chainId, address: a.address, blockNumber: a.blockNumber ?? "latest" }));
      return v === "0x" ? undefined : v;
    },
    getStorageAt: async (a) => get(replayKey("getStorageAt", { chainId, ...a })) ?? undefined,
    request: async (a) => get(replayKey("request", { chainId, ...a })),
  };
}

type Fx = { chainId: number; blockNumber: string | number; logs: ReceiptLogLike[] };

if (import.meta.url === `file://${process.argv[1]}`) {
  const [outPath, ...inputs] = process.argv.slice(2);
  const reads: Record<string, unknown> = {};
  const txs: Record<string, { to: Address | null; input: Hex; blockHash: Hex }> = {};
  for (const p of inputs) {
    const receipts = (JSON.parse(readFileSync(p!, "utf8")) as { receipts: Record<string, Fx> }).receipts;
    for (const [hash, r] of Object.entries(receipts)) {
      resetR11(); // every read of every tx is recorded, none served from another tx's cache
      const client = recording(r.chainId, reads);
      const tx = await createPublicClient({ transport: http(process.env[RPC[r.chainId]!]) }).getTransaction({ hash: hash as Hex });
      txs[hash] = { to: tx.to ?? null, input: tx.input, blockHash: tx.blockHash! };
      const v = await verifyRoots(client, { chainId: r.chainId, manager: DELEGATION_MANAGER, blockNumber: BigInt(r.blockNumber), blockHash: tx.blockHash!, tx: { hash: hash as Hex, to: tx.to, input: tx.input }, logs: r.logs });
      console.log(hash.slice(0, 10), r.chainId, [...v.entries()].map(([k, x]) => `${k.slice(0, 10)}=${x.pass ? "pass" : x.reason}`).join(" "));
    }
  }
  writeFileSync(outPath!, JSON.stringify({ note: "R11 (S253) reads recorded by scripts/r11-evidence.ts", recorded: new Date().toISOString(), txs, reads }, null, 1) + "\n");
  console.log("reads", Object.keys(reads).length, "txs", Object.keys(txs).length);
}
