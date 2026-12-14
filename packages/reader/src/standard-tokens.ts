// S252 A1 re-check, R6: the ERC-20s whose Transfer logs the DelegationManager assignment may read as exact.
//
// An exclusion that rests on an amount or an exact call, a "terms" assignment, and so hadTransfer, hold only for a
// Transfer of a token on this list, and only while the token runs the implementation listed for it. A token on the
// list has no fee, no transfer hooks, reverts on failure (never returns false), and emits exactly the amount
// requested. Any other token is read at most as "possible" and never rules a candidate out (src/delegation.ts
// transferMatch).
//
// Each entry is a proxy and its implementation's code hash. At the Transfer's block the indexer reads the
// implementation slot, then that address's code, and compares keccak256 of the code with the entry. A mismatch, an
// empty slot takes the token off the list for that Transfer. Those reads give the state at the END of the block, so
// (R13, #65 second re-check) a token is also off the list for the whole block when its proxy emitted Upgraded in that
// block, in any transaction: a Transfer earlier in the block may have run other code.

import { getAddress, keccak256, stringToHex, toHex, type Address, type Hex } from "viem";
import { TRANSFER_TOPIC, type AssignEvidence, type ReceiptLogLike } from "./delegation";
import { Memo, blockKey } from "./verified-root";

/** FiatTokenProxy (AdminUpgradeabilityProxy): keccak256("org.zeppelinos.proxy.implementation"). */
export const ZEPPELINOS_IMPLEMENTATION_SLOT: Hex = "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3";

/** R13: the proxy's Upgraded(address implementation) (AdminUpgradeabilityProxy / UpgradeabilityProxy). */
export const UPGRADED_TOPIC: Hex = keccak256(stringToHex("Upgraded(address)"));

export type StandardToken = {
  chainId: number;
  token: Address;
  implementationSlot: Hex;
  /** The implementation at the protocol side's pin block; informative. The code hash decides. */
  implementation: Address;
  implementationCodeHash: Hex;
  source: string;
};

// Native USDC, FiatTokenV2_2 (circlefin/stablecoin-evm), as fork-tested by the protocol side: nablaz-protocol #393 at
// d6aef0df8f7af10b2891ed171ff4c28efd652c3c, docs/recon/permission-sources-what-they-establish.md §6 (Arbitrum One at
// block 532,800,000, Base at 69,700,000). transfer and transferFrom require the balance (and allowance), revert
// otherwise, move exactly `value`, emit Transfer(from, to, value) and return true; no fee, no hook. The implementation
// and code hash of each entry were re-read here at those blocks (implementation slot, keccak256(eth_getCode) and
// eth_getProof codeHash) and agree.
// One admin key per chain can upgrade USDC with no delay: the proxy's Upgraded(address) event is when an entry stops
// holding, and the code-hash check at each Transfer's block takes the token off the list from then on.
// Left out until the protocol side's fork tests pass: Polygon (137) and OP Mainnet (10), source-verified only (their
// implementations, read here, agree with the protocol side's addresses); Linea (59144), FiatTokenV2_1 from another
// source tree.
const FIAT_TOKEN_V2_2 =
  "Circle native USDC, FiatTokenV2_2 (fork-tested, nablaz-protocol #393 d6aef0df §6); no fee, no hooks, reverts on failure, emits exactly the amount requested";

export const STANDARD_TOKENS: readonly StandardToken[] = [
  {
    chainId: 42161,
    token: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    implementation: "0x86E721b43d4ECFa71119Dd38c0f938A75Fdb57B3",
    implementationCodeHash: "0xda0578bf7fe0d04e320e166ab8f98061328fda8ae0a299882aeb38f1543c6a9d",
    source: FIAT_TOKEN_V2_2,
  },
  {
    chainId: 8453,
    token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    implementation: "0x2Ce6311ddAE708829bc0784C967b7d77D19FD779",
    implementationCodeHash: "0x11b75a237997ab8328f65b2d5a55c10f0346d0a175741ed42ddf4f2c66b9e873",
    source: FIAT_TOKEN_V2_2,
  },
];

const lc = (a: string) => a.toLowerCase();

/** The list entry for (chainId, token), if any. */
export const standardEntry = (chainId: number, token: Address) => STANDARD_TOKENS.find((e) => e.chainId === chainId && lc(e.token) === lc(token));

/** The reads the check needs: viem's PublicClient, and Ponder's context.client, both have them. Ponder's client has
 *  no getLogs action; a raw eth_getLogs request passes through it to the RPC (uncached). */
export type CodeReader = {
  getStorageAt(a: { address: Address; slot: Hex; blockNumber: bigint }): Promise<Hex | undefined>;
  getCode(a: { address: Address; blockNumber: bigint }): Promise<Hex | undefined>;
  request(a: { method: "eth_getLogs"; params: [{ address: Address; fromBlock: Hex; toBlock: Hex; topics: Hex[] }] }): Promise<unknown>;
};

/**
 * R6: which of `tokens` are on the list at `blockNumber`: listed for this chain, and the implementation the proxy
 * names at that block has the listed code hash. R13: and the proxy emitted no Upgraded event anywhere in that block.
 * Lowercased addresses. An empty slot, another code hash or an upgrade in the block leaves the token off; a failed
 * read throws.
 */
export async function standardTokensAt(client: CodeReader, chainId: number, tokens: readonly Address[], blockNumber: bigint): Promise<Set<string>> {
  return (await standardTokensWithR13(client, chainId, tokens, blockNumber)).listed;
}

/** standardTokensAt's two answers (S254 relay 4, item 6): `listed` with R13, and `beforeR13`, R6 alone (the listed
 *  code hash at the block, the upgrade in the block not read against it). `listed` is a subset of `beforeR13`. */
export async function standardTokensWithR13(client: CodeReader, chainId: number, tokens: readonly Address[], blockNumber: bigint): Promise<{ listed: Set<string>; beforeR13: Set<string> }> {
  const out = new Set<string>();
  const beforeR13 = new Set<string>();
  for (const token of new Set(tokens.map(lc))) {
    const e = standardEntry(chainId, token as Address);
    if (!e) continue;
    // A read error is thrown, not read as "off the list": the indexer retries it, so a stored row never depends on
    // a transient RPC failure.
    const slot = await client.getStorageAt({ address: getAddress(token), slot: e.implementationSlot, blockNumber });
    if (!slot || BigInt(slot) === 0n) continue;
    const impl = getAddress(`0x${slot.slice(-40)}`);
    const code = await client.getCode({ address: impl, blockNumber });
    if (!code || code === "0x" || keccak256(code) !== e.implementationCodeHash) continue;
    beforeR13.add(token);
    const b = toHex(blockNumber);
    const upgrades = await client.request({ method: "eth_getLogs", params: [{ address: getAddress(token), fromBlock: b, toBlock: b, topics: [UPGRADED_TOPIC] }] });
    if (!Array.isArray(upgrades)) throw new Error(`eth_getLogs for ${token} at ${blockNumber}: not a list`);
    if (upgrades.length === 0) out.add(token);
  }
  return { listed: out, beforeR13 };
}

/**
 * The evidence assignBatchTransfers takes beyond the receipt's logs (S252 R6, R7): the listed tokens among the
 * receipt's Transfer emitters that run their listed implementation at `blockNumber`, and the tx's sender. The
 * indexer and the fork tests both build it here.
 */
export async function assignmentEvidence(client: CodeReader, chainId: number, blockNumber: bigint, txFrom: Address | null | undefined, logs: readonly ReceiptLogLike[]): Promise<AssignEvidence> {
  const emitters = logs.filter((l) => l.topics[0] === TRANSFER_TOPIC).map((l) => l.address as Address);
  const { listed, beforeR13 } = await standardTokensWithR13(client, chainId, emitters, blockNumber);
  return { standard: (token: Address) => listed.has(lc(token)), standardBeforeR13: (token: Address) => beforeR13.has(lc(token)), txFrom: txFrom ?? null };
}

/** S254 relay 5, item 3: one token evidence per (chain, block, block hash, tx), shared by every handler of the tx as
 *  R11's results are (src/verified-root.ts verifyRoots). Two handlers that read R6/R13 apart could get different
 *  answers (an upgrade log seen by one and not the other) and assign the same Transfers differently. A failed read
 *  is not cached: it is thrown and the indexer retries it. */
const txEvidenceMemo = new Memo<AssignEvidence>("tx-token-evidence");

export function assignmentEvidenceForTx(client: CodeReader, chainId: number, block: { number: bigint; hash: Hex }, tx: { hash: Hex; from: Address | null | undefined }, logs: readonly ReceiptLogLike[]): Promise<AssignEvidence> {
  return txEvidenceMemo.get(`${blockKey(chainId, block.number, block.hash)}:${lc(tx.hash)}`, () => assignmentEvidence(client, chainId, block.number, tx.from, logs));
}
