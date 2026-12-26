// A whole redemption transaction for the counted-match tests: the redeemDelegations calldata, its receipt (logs, status,
// logsBloom) and the chain reads the RedeemedDelegation handler makes, run through the real handler (src/external.ts)
// over an in-memory table store. The account passes the verified-account rule by default: its code is the listed
// EIP-7702 designator, with the listed implementations' recorded code; USDC runs its recorded implementation. Not a
// test file itself.

import { concat, encodeAbiParameters, encodeFunctionData, hexToBytes, keccak256, numberToHex, parseAbi, parseAbiParameters, toHex, type Address, type Hex } from "viem";
import { REDEEMED_DELEGATION_TOPIC, decodeRedeemedDelegation, type Delegation, type ReceiptLogLike } from "../../src/delegation";
import { resetR11 } from "../../src/verified-root";
import * as schema from "../../ponder.schema";
import { handlers, memoryDb } from "./handler-harness";
import { C, DM, USDC } from "./dm-builders";
import tokenEvidence from "../fixtures/s252-token-evidence.json" with { type: "json" };
import otherUsdc from "../fixtures/polygon-linea-usdc.json" with { type: "json" };
import { arbitrumCode, codeOn } from "./account-code";
import { VERIFIED_DELEGATORS } from "../../src/verified-delegators";

export const ARB = 42161;
export const BLOCK = 560_000_000n;
export const TX: Hex = `0x${"c0".repeat(32)}`;
export const DESIGNATOR: Hex = "0xef010063c0c19a282a1b52b07dd5a65b58948a07dae32b";
export const MODE = { single: `0x${"00".repeat(32)}` as Hex, batch: `0x01${"00".repeat(31)}` as Hex, batchTry: `0x0101${"00".repeat(30)}` as Hex };

export type Call = { target: Address; value?: bigint; callData: Hex };
export type Batch = { context: Delegation[] | "empty"; mode?: Hex; calls: Call[] | Hex };

const REDEEM = parseAbi(["function redeemDelegations(bytes[] permissionContexts, bytes32[] modes, bytes[] executionCallDatas)"]);
const CONTEXT = parseAbiParameters("(address delegate, address delegator, bytes32 authority, (address enforcer, bytes terms, bytes args)[] caveats, uint256 salt, bytes signature)[]");
const EXECUTIONS = parseAbiParameters("(address target, uint256 value, bytes callData)[]");

export const batchData = (calls: Call[]): Hex => encodeAbiParameters(EXECUTIONS, [calls.map((c) => ({ target: c.target, value: c.value ?? 0n, callData: c.callData }))]);
export const singleData = (c: Call): Hex => concat([c.target, numberToHex(c.value ?? 0n, { size: 32 }), c.callData]);

/** redeemDelegations calldata: each batch's context leaf first, its mode, its call list. */
export function redeem(batches: Batch[]): Hex {
  return encodeFunctionData({
    abi: REDEEM,
    functionName: "redeemDelegations",
    args: [
      batches.map((b) => (b.context === "empty" ? "0x" : encodeAbiParameters(CONTEXT, [b.context as never]))),
      batches.map((b) => b.mode ?? MODE.batch),
      batches.map((b) => (typeof b.calls === "string" ? b.calls : (b.mode ?? MODE.batch).slice(2, 4) === "00" ? singleData(b.calls[0]!) : batchData(b.calls))),
    ],
  });
}

/** The receipt's 2,048-bit log bloom: three bits for each log's address and each of its topics. */
export function bloomOf(logs: readonly ReceiptLogLike[]): Hex {
  const out = new Uint8Array(256);
  for (const l of logs)
    for (const item of [l.address, ...l.topics]) {
      const h = hexToBytes(keccak256(item.toLowerCase() as Hex));
      for (const i of [0, 2, 4]) {
        const bit = ((h[i]! << 8) | h[i + 1]!) & 2047;
        out[255 - (bit >> 3)]! |= 1 << (bit & 7);
      }
    }
  return toHex(out);
}

export type Tx = {
  logs: ReceiptLogLike[];
  input: Hex;
  to?: Address;
  from?: Address;
  chainId?: number;
  block?: bigint;
  /** Fields of the receipt to replace: status, logsBloom (undefined: the RPC gave none). */
  receipt?: Record<string, unknown>;
  /** A root's code; the listed designator when unset. */
  rootCode?: Hex;
  /** Another code for every listed account implementation. */
  accountCode?: Hex;
  /** Another code for USDC's implementation: a changed token. */
  usdcCode?: Hex;
  /** USDC's Upgraded logs in the block. */
  upgrades?: unknown[];
  /** The callTracer answer. */
  trace?: unknown;
  /** Every chain read made, by method. */
  seen?: string[];
};

const tokens = tokenEvidence as { storage: Record<string, Hex>; code: Record<string, Hex> };
const others = otherUsdc as { storage: Record<string, Hex>; code: Record<string, Hex> };
/** Native USDC by chain; the tests' USDC is Arbitrum One's. */
export const USDC_ON: Record<number, Address> = { [ARB]: USDC, 137: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", 59144: "0x176211869cA2b568f2A7D4EE941E073a821EE1ff" };
const IMPLEMENTATIONS = new Map(VERIFIED_DELEGATORS.map((v) => [v.implementation.toLowerCase(), v]));

export async function runTx(o: Tx) {
  resetR11();
  const chainId = o.chainId ?? ARB;
  const block = o.block ?? BLOCK;
  const blockHash = keccak256(toHex(block));
  const usdc = (USDC_ON[chainId] ?? USDC).toLowerCase();
  const usdcSlot = others.storage[`${chainId}:${usdc}`] ?? Object.entries(tokens.storage).find(([k]) => k.startsWith(`${ARB}:${USDC.toLowerCase()}:`))![1];
  const usdcImpl = `0x${usdcSlot.slice(-40)}`.toLowerCase();
  const client = {
    getTransactionReceipt: async () => ({ status: "success", logsBloom: bloomOf(o.logs), from: o.from ?? C, to: o.to ?? DM, logs: o.logs, ...o.receipt }),
    getStorageAt: async (a: { address: Address }) => (o.seen?.push(`getStorageAt ${a.address.toLowerCase()}`), a.address.toLowerCase() === usdc ? usdcSlot : undefined),
    getCode: async (a: { address: Address; blockNumber?: bigint }) => {
      const at = a.address.toLowerCase();
      o.seen?.push(`getCode ${at}`);
      if (at === usdcImpl) return o.usdcCode ?? others.code[`${chainId}:${usdcImpl}`] ?? tokens.code[`${ARB}:${usdcImpl}`];
      const v = IMPLEMENTATIONS.get(at);
      if (v) return o.accountCode ?? (chainId === ARB ? arbitrumCode(at) : codeOn(chainId, v.name, v.implementation));
      return o.rootCode ?? DESIGNATOR;
    },
    request: async (a: { method: string; params: unknown[] }) => {
      o.seen?.push(a.method);
      if (a.method === "eth_getLogs") return o.upgrades ?? [];
      if (a.method === "eth_getBlockByNumber") return { number: toHex(block), hash: blockHash, transactions: [{ hash: TX, type: "0x2" }] };
      if (a.method === "debug_traceTransaction" && o.trace) return o.trace;
      throw new Error(`unexpected ${a.method}`);
    },
  };
  const { db, rows } = memoryDb();
  const run = handlers.get("DelegationManager:RedeemedDelegation")!;
  for (const l of o.logs.filter((x) => x.topics[0] === REDEEMED_DELEGATION_TOPIC))
    await run({
      event: {
        args: decodeRedeemedDelegation(l),
        log: l,
        block: { number: block, hash: blockHash, timestamp: 1_790_000_000n },
        transaction: { hash: TX, from: o.from ?? C, to: o.to ?? DM, input: o.input },
      },
      context: { chain: { id: chainId }, client, db },
    });
  return { payments: rows(schema.externalPayments), redemptions: rows(schema.externalRedemptions), permissions: rows(schema.externalPermissions) };
}

/** [log index, permission id, redemption log, assignment] of every stored payment, by log. */
export const named = (r: { payments: Record<string, any>[] }) =>
  r.payments.map((p) => [p.logIndex, p.permissionId, p.redemptionLogIndex, p.assignment]).sort((a, b) => a[0] - b[0]);
/** The log indexes of the payments that name a permission. */
export const namedLogs = (r: { payments: Record<string, any>[] }) => r.payments.filter((p) => p.permissionId !== null).map((p) => p.logIndex).sort((a, b) => a - b);
