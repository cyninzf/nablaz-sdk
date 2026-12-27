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
// block may have run other code. Code with no proxy cannot change. The blocks with an upgrade event are listed up to one
// fixed block per chain (src/token-upgrades.ts); after it the block's logs are asked for.

import { getAddress, keccak256, stringToHex, toHex, type Address, type Hex } from "viem";
import { TRANSFER_TOPIC, type AssignEvidence, type ReceiptLogLike } from "./delegation";
import { TOKEN_UPGRADES, UPGRADES_THROUGH, type TokenUpgrades } from "./token-upgrades";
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
// The others were read on 2026-12-26: the slot if there is a proxy, keccak256(eth_getCode) of the code that runs, and that
// code's published source (Sourcify). transfer and transferFrom in each require the balance (and the allowance), revert
// otherwise, move exactly the amount, emit Transfer(from, to, amount) and return true; a paused token, or a blocked or
// frozen account, reverts. test/fork/standard-tokens.fork.test.ts runs those transfers on every one of them.
// - Native USDC on Polygon is FiatTokenV2_2; on Linea it is FiatTokenV2_1, from another source tree.
// - USDT on Arbitrum One is ArbitrumExtensionV2 behind an ERC-1967 proxy; on Polygon it is UChildUSDT0 behind
//   Polygon's own proxy, with its own slot and upgrade event.
// - mUSD on Linea is MUSD behind an ERC-1967 proxy.
// - USDC.e on Arbitrum One and Polygon is bridged USDC; its own symbol() is "USDC" too, so tell the two by address.
// - DAI on Arbitrum One, USDT on Base, and WETH on Base, Polygon and Linea have no proxy: their code cannot change.
// - ARB runs this code from block 447,212,499; at an earlier block it ran other code and is off the list. ARB and LINEA
//   also count votes on a transfer, in their own storage: no call to another contract.
// - WETH moves by transfer like the rest. Its deposit and withdrawal are not payments: on Arbitrum One and Polygon they
//   emit a Transfer from or to the zero address, which src/delegation.ts leaves out (R18); on Base and Linea, none.
// OP Mainnet has no token here: no account code is listed there (src/verified-delegators.ts), so none could name a
// payment, and none is read.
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
  {
    chainId: 42161,
    token: "0x912CE59144191C1204E64559FE8253a0e49E6548",
    symbol: "ARB",
    decimals: 18,
    implementationSlot: ERC1967_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0xd47D14a315394ddf063174f2286Ab4Eb7C507fa0",
    implementationCodeHash: "0x4ed0051dbe33461d7a75e3a6454026e3af9d2b25ba2811aa0b3eeaa1b73491d1",
    source: `Arbitrum, L2ArbitrumToken (${READ_HERE})`,
  },
  {
    chainId: 42161,
    token: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
    symbol: "DAI",
    decimals: 18,
    implementationSlot: null,
    upgradeTopic: null,
    implementation: "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1",
    implementationCodeHash: "0xc98b96ae5d7eb1927fcc867d2d558f5e12503149075bebcc338316c7a5f0fe35",
    source: `Dai Stablecoin, Dai (${READ_HERE})`,
  },
  {
    chainId: 42161,
    token: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
    symbol: "WETH",
    decimals: 18,
    implementationSlot: ERC1967_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0x8b194bEae1d3e0788A1a35173978001ACDFba668",
    implementationCodeHash: "0x0d1c20f9ed551efe8f402bc9aa1a9b5058f925ec615284c5b4a7a4623c3b2dcd",
    source: `Wrapped Ether, aeWETH (${READ_HERE})`,
  },
  {
    chainId: 42161,
    token: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8",
    symbol: "USDC",
    decimals: 6,
    implementationSlot: ERC1967_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0x1eFB3f88Bc88f03FD1804A5C53b7141bbEf5dED8",
    implementationCodeHash: "0x391447ee520d8187660b4014cb7236ad755e0a1274cb8312d94b497dcf360744",
    source: `bridged USDC.e, ArbFiatToken (${READ_HERE})`,
  },
  {
    chainId: 8453,
    token: "0x4200000000000000000000000000000000000006",
    symbol: "WETH",
    decimals: 18,
    implementationSlot: null,
    upgradeTopic: null,
    implementation: "0x4200000000000000000000000000000000000006",
    implementationCodeHash: "0x8a3a1f6a9f9dce633117adee5b458245835a8645a8c8726a26382a4622508b1c",
    source: `Wrapped Ether, WETH9 (${READ_HERE})`,
  },
  {
    chainId: 8453,
    token: "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf",
    symbol: "cbBTC",
    decimals: 8,
    implementationSlot: ZEPPELINOS_IMPLEMENTATION_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0x7458bfDC30034EB860B265E6068121D18Fa5Aa72",
    implementationCodeHash: "0xe0aec0f6e7056bff3d64782ea95ddf88ec9beb40b65b0c854a698b248a6ca547",
    source: `Coinbase Wrapped BTC, FiatTokenV2_1 (${READ_HERE})`,
  },
  {
    chainId: 8453,
    token: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
    symbol: "USDT",
    decimals: 6,
    implementationSlot: null,
    upgradeTopic: null,
    implementation: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2",
    implementationCodeHash: "0x478746a8e4b17181c4efbeb2069d86f22ec395788099ed65c9442ca44df265bc",
    source: `bridged Tether USD, USDT (${READ_HERE})`,
  },
  {
    chainId: 137,
    token: "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174",
    symbol: "USDC",
    decimals: 6,
    implementationSlot: MATIC_PROXY_SLOT,
    upgradeTopic: PROXY_UPDATED_TOPIC,
    implementation: "0xDD9185DB084f5C4fFf3b4f70E7bA62123b812226",
    implementationCodeHash: "0x6c32454db1ae150566833039d7172656e03f7fc718e96d2a4c4fd842f700e3c8",
    source: `bridged USDC.e, UChildAdministrableERC20 (${READ_HERE})`,
  },
  {
    chainId: 137,
    token: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619",
    symbol: "WETH",
    decimals: 18,
    implementationSlot: null,
    upgradeTopic: null,
    implementation: "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619",
    implementationCodeHash: "0x06025eef5a4b1b3cb0031bce61d6a571f478e213d24984621eafcb59b8d71473",
    source: `Wrapped Ether, MaticWETH (${READ_HERE})`,
  },
  {
    chainId: 59144,
    token: "0xA219439258ca9da29E9Cc4cE5596924745e12B93",
    symbol: "USDT",
    decimals: 6,
    implementationSlot: ERC1967_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0xc0583e2F5930EDE5Fab9D57bAC4169878730B010",
    implementationCodeHash: "0x7a22db9479469fd0d062bcdfe04ff19b9188644683333d84170965460ac8f388",
    source: `bridged Tether USD, CustomBridgedToken (${READ_HERE})`,
  },
  {
    chainId: 59144,
    token: "0x1789e0043623282D5DCc7F213d703C6D8BAfBB04",
    symbol: "LINEA",
    decimals: 18,
    implementationSlot: ERC1967_SLOT,
    upgradeTopic: UPGRADED_TOPIC,
    implementation: "0xe03F157dE67AC4b2A9a949D64d2A3C64Ffa1BC55",
    implementationCodeHash: "0x7e31afe911495ddd0711bbc3ca849d8226f4a16dec2e9805f35ed46eb6cbfef7",
    source: `Linea, L2LineaToken (${READ_HERE})`,
  },
  {
    chainId: 59144,
    token: "0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f",
    symbol: "WETH",
    decimals: 18,
    implementationSlot: null,
    upgradeTopic: null,
    implementation: "0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f",
    implementationCodeHash: "0xa670ec6c272ddec6d328d6f3d5cad65a841a6ab45e8e5cf825150eb458be4f1f",
    source: `Wrapped Ether, WETH9 (${READ_HERE})`,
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

/** R13's list of upgrade blocks, and the last block it covers per chain (src/token-upgrades.ts). */
export type UpgradeList = { through: Readonly<Record<number, number>>; tokens: readonly TokenUpgrades[] };
export const UPGRADE_LIST: UpgradeList = { through: UPGRADES_THROUGH, tokens: TOKEN_UPGRADES };

/** Whether the token's proxy emitted its upgrade event in `blockNumber`, by the list; undefined where the list does not
 *  cover the block: a token that is not in it, a block before the token's first or after the chain's last. */
export function listedUpgrade(chainId: number, token: string, blockNumber: bigint, list: UpgradeList = UPGRADE_LIST): boolean | undefined {
  const t = list.tokens.find((x) => x.chainId === chainId && lc(x.token) === lc(token));
  const through = list.through[chainId];
  if (!t || through === undefined || blockNumber < BigInt(t.from) || blockNumber > BigInt(through)) return undefined;
  return t.upgrades.some(([b]) => BigInt(b) === blockNumber);
}

/**
 * R6: which of `tokens` are on the list at `blockNumber`: listed for this chain, and the code it runs at that block (the
 * implementation its proxy names, or its own) has the listed code hash. R13: and the proxy emitted no upgrade event
 * anywhere in that block: read from `upgrades` where that list covers the block, else asked with one eth_getLogs.
 * Lowercased addresses. An empty slot, another code hash or an upgrade in the block leaves the token off; a failed
 * read throws.
 */
export async function standardTokensAt(client: CodeReader, chainId: number, tokens: readonly Address[], blockNumber: bigint, list: readonly StandardToken[] = STANDARD_TOKENS, upgrades: UpgradeList = UPGRADE_LIST): Promise<Set<string>> {
  return (await standardTokensWithR13(client, chainId, tokens, blockNumber, list, upgrades)).listed;
}

/** standardTokensAt's two answers (S254 relay 4, item 6): `listed` with R13, and `beforeR13`, R6 alone (the listed
 *  code hash at the block, the upgrade in the block not read against it). `listed` is a subset of `beforeR13`. */
export async function standardTokensWithR13(client: CodeReader, chainId: number, tokens: readonly Address[], blockNumber: bigint, list: readonly StandardToken[] = STANDARD_TOKENS, upgrades: UpgradeList = UPGRADE_LIST): Promise<{ listed: Set<string>; beforeR13: Set<string> }> {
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
    const known = listedUpgrade(chainId, token, blockNumber, upgrades);
    if (known !== undefined) {
      if (!known) out.add(token);
      continue;
    }
    const b = toHex(blockNumber);
    const events = await client.request({ method: "eth_getLogs", params: [{ address: getAddress(token), fromBlock: b, toBlock: b, topics: [e.upgradeTopic] }] });
    if (!Array.isArray(events)) throw new Error(`eth_getLogs for ${token} at ${blockNumber}: not a list`);
    if (events.length === 0) out.add(token);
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
