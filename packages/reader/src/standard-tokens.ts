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
// empty slot takes the token off the list for that Transfer.

import { getAddress, keccak256, type Address, type Hex } from "viem";
import { TRANSFER_TOPIC, type AssignEvidence, type ReceiptLogLike } from "./delegation";

/** FiatTokenProxy (AdminUpgradeabilityProxy): keccak256("org.zeppelinos.proxy.implementation"). */
export const ZEPPELINOS_IMPLEMENTATION_SLOT: Hex = "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3";

export type StandardToken = {
  chainId: number;
  token: Address;
  implementationSlot: Hex;
  /** The implementation read on 2026-12-13; informative. The code hash decides. */
  implementation: Address;
  implementationCodeHash: Hex;
  source: string;
};

// Native USDC, FiatTokenV2_2 (circlefin/stablecoin-evm). Sourcify-verified source of each implementation, read
// 2026-12-13: transfer and transferFrom require the balance (and allowance), revert otherwise, move exactly `value`,
// emit Transfer(from, to, value) and return true (FiatTokenV1.sol transfer :285-295, transferFrom :257-277,
// _transfer :303-318); FiatTokenV2_2 overrides only _setBalance/_balanceOf (blacklist bit). No fee, no hook. Pause and
// blacklist revert. Code hash: eth_getProof codeHash, and on Arbitrum and Base keccak256(eth_getCode) as well.
// Left out: Linea (59144) USDC 0x176211869cA2b568f2A7D4EE941E073a821EE1ff, implementation
// 0xab838fe7d492c621a5b1b23952af99cc37a2e0d3 is FiatTokenV2_1 built from another source tree (Sourcify path
// contracts/FiatTokenV2_1.sol), not Circle's V2_2 build the other four run; it is not verified here as such.
const FIAT_TOKEN_V2_2 =
  "Circle native USDC, FiatTokenV2_2 (Sourcify-verified); no fee, no hooks, reverts on failure, emits exactly the amount requested";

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
  {
    chainId: 137,
    token: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    implementation: "0x235Ae97b28466Db30469b89A9fe4cFf0659f82Cb",
    implementationCodeHash: "0x39ec98a4509fb2d4380a9cd4623e7b20cf651cb58edb8d8332bfad9c3d698143",
    source: FIAT_TOKEN_V2_2,
  },
  {
    chainId: 10,
    token: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    implementation: "0xDed3b9a8DBeDC2F9CB725B55d0E686A81E6d06dC",
    implementationCodeHash: "0x24c6e8b8e0aaea31861e014c15e9da1564402d3512eb474d46def8e8bb2b2259",
    source: FIAT_TOKEN_V2_2,
  },
];

const lc = (a: string) => a.toLowerCase();

/** The list entry for (chainId, token), if any. */
export const standardEntry = (chainId: number, token: Address) => STANDARD_TOKENS.find((e) => e.chainId === chainId && lc(e.token) === lc(token));

/** The reads the check needs: viem's PublicClient, and Ponder's context.client, both have them. */
export type CodeReader = {
  getStorageAt(a: { address: Address; slot: Hex; blockNumber: bigint }): Promise<Hex | undefined>;
  getCode(a: { address: Address; blockNumber: bigint }): Promise<Hex | undefined>;
};

/**
 * R6: which of `tokens` are on the list at `blockNumber`: listed for this chain, and the implementation the proxy
 * names at that block has the listed code hash. Lowercased addresses. An empty slot or another code hash leaves the
 * token off; a failed read throws.
 */
export async function standardTokensAt(client: CodeReader, chainId: number, tokens: readonly Address[], blockNumber: bigint): Promise<Set<string>> {
  const out = new Set<string>();
  for (const token of new Set(tokens.map(lc))) {
    const e = standardEntry(chainId, token as Address);
    if (!e) continue;
    // A read error is thrown, not read as "off the list": the indexer retries it, so a stored row never depends on
    // a transient RPC failure.
    const slot = await client.getStorageAt({ address: getAddress(token), slot: e.implementationSlot, blockNumber });
    if (!slot || BigInt(slot) === 0n) continue;
    const impl = getAddress(`0x${slot.slice(-40)}`);
    const code = await client.getCode({ address: impl, blockNumber });
    if (code && code !== "0x" && keccak256(code) === e.implementationCodeHash) out.add(token);
  }
  return out;
}

/**
 * The evidence assignBatchTransfers takes beyond the receipt's logs (S252 R6, R7): the listed tokens among the
 * receipt's Transfer emitters that run their listed implementation at `blockNumber`, and the tx's sender. The
 * indexer and the fork tests both build it here.
 */
export async function assignmentEvidence(client: CodeReader, chainId: number, blockNumber: bigint, txFrom: Address | null | undefined, logs: readonly ReceiptLogLike[]): Promise<AssignEvidence> {
  const emitters = logs.filter((l) => l.topics[0] === TRANSFER_TOPIC).map((l) => l.address as Address);
  const listed = await standardTokensAt(client, chainId, emitters, blockNumber);
  return { standard: (token: Address) => listed.has(lc(token)), txFrom: txFrom ?? null };
}
