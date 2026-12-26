// S252 A1 re-check, R6: the ERC-20s whose Transfer logs the DelegationManager assignment may read as exact.
//
// An exclusion that rests on an amount or an exact call, a "terms" assignment, and so hadTransfer, hold only for a
// Transfer of a token on this list, and only while the token runs the implementation listed for it. A token on the
// list has no fee, no transfer hooks, reverts on failure (never returns false), and emits exactly the amount
// requested. Any other token is read at most as "possible" and never rules a candidate out (src/delegation.ts
// transferMatch).
//
// Each entry names the exact code its token runs: a proxy's implementation, or the token's own code where it has no
// proxy. At the Transfer's block the indexer reads the implementation slot (a proxy), then that code, and compares
// keccak256 of it with the entry. A mismatch or an empty slot takes the token off the list for that Transfer. Those
// reads give the state at the END of the block, so (R13, #65 second re-check) a token is also off the list for the
// whole block when its proxy emitted its upgrade event in that block, in any transaction: a Transfer earlier in the
// block may have run other code. Code with no proxy cannot change.

import { getAddress, keccak256, stringToHex, toHex, type Address, type Hex } from "viem";
import { TRANSFER_TOPIC, type AssignEvidence, type ReceiptLogLike } from "./delegation";
import { Memo, blockKey, notChecked } from "./verified-root";

/** FiatTokenProxy (AdminUpgradeabilityProxy): keccak256("org.zeppelinos.proxy.implementation"). */
export const ZEPPELINOS_IMPLEMENTATION_SLOT: Hex = "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3";

/** ERC-1967: keccak256("eip1967.proxy.implementation") - 1 (TransparentUpgradeableProxy). */
export const ERC1967_SLOT: Hex = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

/** Polygon's UpgradableProxy (UChildERC20Proxy): keccak256("matic.network.proxy.implementation"). */
export const MATIC_PROXY_SLOT: Hex = "0xbaab7dbf64751104133af04abc7d9979f0fda3b059a322a8333f533d3f32bf7f";

/** R13: UpgradableProxy's ProxyUpdated(address _new, address _old), its only event for a change of implementation. */
export const PROXY_UPDATED_TOPIC: Hex = keccak256(stringToHex("ProxyUpdated(address,address)"));

/** R13: the proxy's Upgraded(address implementation) (AdminUpgradeabilityProxy / UpgradeabilityProxy). */
export const UPGRADED_TOPIC: Hex = keccak256(stringToHex("Upgraded(address)"));

export type StandardToken = {
  chainId: number;
  token: Address;
  /** The token's own symbol() and decimals(). */
  symbol: string;
  decimals: number;
  /** The proxy's implementation slot; null for a token with no proxy, whose own code is compared. */
  implementationSlot: Hex | null;
  /** The event the proxy emits when its implementation changes; null for a token with no proxy. */
  upgradeTopic: Hex | null;
  /** The code compared, at the block it was read; informative. The code hash decides. */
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
// The other seven were read on 2026-12-26: the slot, keccak256(eth_getCode) of the code it names, and that code's
// published source (Sourcify). transfer and transferFrom in each require the balance (and the allowance), revert
// otherwise, move exactly the amount, emit Transfer(from, to, amount) and return true; a paused token, or a blocked or
// frozen account, reverts. test/fork/standard-tokens.fork.test.ts runs those transfers on every one of the seven.
// - Native USDC on Polygon and OP Mainnet is FiatTokenV2_2; on Linea it is FiatTokenV2_1, from another source tree.
// - USDT on Arbitrum One is ArbitrumExtensionV2 behind an ERC-1967 proxy; on Polygon it is UChildUSDT0 behind
//   Polygon's own proxy, with its own slot and upgrade event; on OP Mainnet it is the bridged USDT, with no proxy.
//   OP Mainnet's second USDT (0x01bFF417…) is not listed.
// - mUSD on Linea is MUSD behind an ERC-1967 proxy.
const FIAT_TOKEN_V2_2 =
  "Circle native USDC, FiatTokenV2_2 (fork-tested, nablaz-protocol #393 d6aef0df §6); no fee, no hooks, reverts on failure, emits exactly the amount requested";
const READ_HERE = "read 2026-12-26, test/fork/standard-tokens.fork.test.ts; no fee, no hooks, reverts on failure, emits exactly the amount requested";

export const STANDARD_TOKENS: readonly StandardToken[] = [
  {
    chainId: 42161,
    token: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    symbol: "USDC",
    decimals: 6,
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0x86E721b43d4ECFa71119Dd38c0f938A75Fdb57B3",
    implementationCodeHash: "0xda0578bf7fe0d04e320e166ab8f98061328fda8ae0a299882aeb38f1543c6a9d",
    source: FIAT_TOKEN_V2_2,
  },
  {
    chainId: 8453,
    token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    symbol: "USDC",
    decimals: 6,
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0x2Ce6311ddAE708829bc0784C967b7d77D19FD779",
    implementationCodeHash: "0x11b75a237997ab8328f65b2d5a55c10f0346d0a175741ed42ddf4f2c66b9e873",
    source: FIAT_TOKEN_V2_2,
  },
  {
    chainId: 137,
    token: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
    symbol: "USDC",
    decimals: 6,
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0x235AE97b28466Db30469b89A9fe4cFf0659f82Cb",
    implementationCodeHash: "0x39ec98a4509fb2d4380a9cd4623e7b20cf651cb58edb8d8332bfad9c3d698143",
    source: `Circle native USDC, FiatTokenV2_2 (${READ_HERE})`,
  },
  {
    chainId: 10,
    token: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85",
    symbol: "USDC",
    decimals: 6,
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0xdEd3b9a8DBeDC2F9CB725B55d0E686A81E6d06dC",
    implementationCodeHash: "0x24c6e8b8e0aaea31861e014c15e9da1564402d3512eb474d46def8e8bb2b2259",
    source: `Circle native USDC, FiatTokenV2_2 (${READ_HERE})`,
  },
  {
    chainId: 59144,
    token: "0x176211869cA2b568f2A7D4EE941E073a821EE1ff",
    symbol: "USDC",
    decimals: 6,
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0xab838fe7d492C621a5B1b23952Af99Cc37a2E0d3",
    implementationCodeHash: "0x19eb6091deb13c10e3b2ef54f19471ae3e6757e350bfe4e423b5e5208c6459e1",
    source: `Circle native USDC, FiatTokenV2_1 (${READ_HERE})`,
  },
  {
    chainId: 42161,
    token: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9",
    symbol: "USD₮0",
    decimals: 6,
    implementationSlot: ERC1967_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0x3263CD783823d04a6B9819517E0E6840d37cA3F4",
    implementationCodeHash: "0x1d4c20a1a19a0e182c0d2bffbe433a96bd70a1dbb383b7a2d293976df4042279",
    source: `Tether USDT, ArbitrumExtensionV2 (${READ_HERE})`,
  },
  {
    chainId: 137,
    token: "0xc2132D05D31c914a87C6611C10748AEb04B58e8F",
    symbol: "USDT0",
    decimals: 6,
    implementationSlot: MATIC_PROXY_SLOT,
    upgradeTopic: PROXY_UPDATED_TOPIC,
    implementation: "0x90040487A6C9F949C4F07CaDCFB0f3B8EEAb4229",
    implementationCodeHash: "0x6d850049a76c4c4f44783ddfe28b88984e7301767c363105afe4e18908b1d056",
    source: `Tether USDT, UChildUSDT0 (${READ_HERE})`,
  },
  {
    chainId: 10,
    token: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58",
    symbol: "USDT",
    decimals: 6,
    implementationSlot: null,
    upgradeTopic: null,
    implementation: "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58",
    implementationCodeHash: "0xb49036bd4151aceb1aeaf736cd44d43f820306b280c5e8a58e430083cc444151",
    source: `Tether USDT, bridged, no proxy (${READ_HERE})`,
  },
  {
    chainId: 59144,
    token: "0xacA92E438df0B2401fF60dA7E4337B687a2435DA",
    symbol: "mUSD",
    decimals: 6,
    implementationSlot: ERC1967_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0x58a3A9C561591bab0dd11110EcA755EA455f1841",
    implementationCodeHash: "0xff8c4bf6eed18c935f12e62effabe7f2dd66ef15a010d16dc9e4ae7a8f9c9086",
    source: `MetaMask USD, MUSD (${READ_HERE})`,
  },
];

const lc = (a: string) => a.toLowerCase();

/** The list entry for (chainId, token), if any. */
export const standardEntry = (chainId: number, token: Address, list: readonly StandardToken[] = STANDARD_TOKENS) => list.find((e) => e.chainId === chainId && lc(e.token) === lc(token));

/** The reads the check needs: viem's PublicClient, and Ponder's context.client, both have them. Ponder's client has
 *  no getLogs action; a raw eth_getLogs request passes through it to the RPC (uncached). */
export type CodeReader = {
  getStorageAt(a: { address: Address; slot: Hex; blockNumber: bigint }): Promise<Hex | undefined>;
  getCode(a: { address: Address; blockNumber: bigint }): Promise<Hex | undefined>;
  request(a: { method: "eth_getLogs"; params: [{ address: Address; fromBlock: Hex; toBlock: Hex; topics: Hex[] }] }): Promise<unknown>;
};

/**
 * R6: which of `tokens` are on the list at `blockNumber`: listed for this chain, and the code it runs at that block (the
 * implementation its proxy names, or its own) has the listed code hash. R13: and the proxy emitted no upgrade event
 * anywhere in that block.
 * Lowercased addresses. An empty slot, another code hash or an upgrade in the block leaves the token off; a failed
 * read throws.
 */
export async function standardTokensAt(client: CodeReader, chainId: number, tokens: readonly Address[], blockNumber: bigint, list: readonly StandardToken[] = STANDARD_TOKENS): Promise<Set<string>> {
  return (await standardTokensWithR13(client, chainId, tokens, blockNumber, list)).listed;
}

/** standardTokensAt's two answers (S254 relay 4, item 6): `listed` with R13, and `beforeR13`, R6 alone (the listed
 *  code hash at the block, the upgrade in the block not read against it). `listed` is a subset of `beforeR13`. */
export async function standardTokensWithR13(client: CodeReader, chainId: number, tokens: readonly Address[], blockNumber: bigint, list: readonly StandardToken[] = STANDARD_TOKENS): Promise<{ listed: Set<string>; beforeR13: Set<string> }> {
  const out = new Set<string>();
  const beforeR13 = new Set<string>();
  for (const token of new Set(tokens.map(lc))) {
    const e = standardEntry(chainId, token as Address, list);
    if (!e) continue;
    // A read error is thrown, not read as "off the list": the indexer retries it, so a stored row never depends on
    // a transient RPC failure.
    let impl = getAddress(token);
    if (e.implementationSlot !== null) {
      const slot = await client.getStorageAt({ address: impl, slot: e.implementationSlot, blockNumber });
      if (!slot || BigInt(slot) === 0n) continue;
      impl = getAddress(`0x${slot.slice(-40)}`);
    }
    const code = await client.getCode({ address: impl, blockNumber });
    if (!code || code === "0x" || keccak256(code) !== e.implementationCodeHash) continue;
    beforeR13.add(token);
    if (e.upgradeTopic === null) {
      out.add(token); // no proxy: the code cannot change
      continue;
    }
    const b = toHex(blockNumber);
    const upgrades = await client.request({ method: "eth_getLogs", params: [{ address: getAddress(token), fromBlock: b, toBlock: b, topics: [e.upgradeTopic] }] });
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
  // Below the block the chain is checked from, no redemption is read (verifyRoots), so no token is either.
  if (notChecked(chainId, block.number)) return Promise.resolve({ standard: () => false, txFrom: tx.from ?? null });
  return txEvidenceMemo.get(`${blockKey(chainId, block.number, block.hash)}:${lc(tx.hash)}`, () => assignmentEvidence(client, chainId, block.number, tx.from, logs));
}
