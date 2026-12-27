// S252 R6: the verified-standard token list (src/standard-tokens.ts) and its check at a Transfer's block: listed for
// the chain, and the proxy's implementation at that block has the listed code hash. The reads are the ones recorded in
// test/fixtures/s252-token-evidence.json (Arbitrum One and Base USDC at the fixture blocks). Each token's transfers are
// run against its real code in test/fork/standard-tokens.fork.test.ts.

import { describe, expect, it } from "vitest";
import { getAddress, keccak256, pad, stringToHex, type Address, type Hex } from "viem";
import { ERC1967_SLOT, MATIC_PROXY_SLOT, PROXY_UPDATED_TOPIC, STANDARD_TOKENS, UPGRADE_LIST, ZEPPELINOS_IMPLEMENTATION_SLOT, assignmentEvidence, assignmentEvidenceForTx, listedUpgrade, standardTokensAt, standardTokensWithR13 } from "../../src/standard-tokens";
import { NOT_CHECKED_BEFORE, resetR11 } from "../../src/verified-root";
import ev from "../fixtures/s252-token-evidence.json" with { type: "json" };

const ARB_USDC: Address = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const BASE_USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const LINEA_USDC: Address = "0x176211869cA2b568f2A7D4EE941E073a821EE1ff";
const ARB_BLOCK = 532475454n;
/** A block after the upgrade list's last one: the block's logs are asked for. The recorded reads answer at any block. */
const AFTER_LIST = 10n ** 12n;
const recorded = ev as { storage: Record<string, Hex>; code: Record<string, Hex> };

/** R13: the proxy's Upgraded(address) logs in one block; none recorded at the fixture blocks (read 2026-12-13). */
const UPGRADED: Hex = keccak256(stringToHex("Upgraded(address)"));
const upgradedLog = (token: Address) => ({ address: token.toLowerCase(), topics: [UPGRADED], data: pad("0x00000000000000000000000000000000000000aa", { size: 32 }), logIndex: "0x3" });

/** The recorded reads for `chainId`; `code` can be swapped to stand for another implementation, `logs` gives the
 *  block's eth_getLogs answer (none by default). */
const reader = (chainId: number, code?: (impl: string) => Hex | undefined, logs: (q: any) => unknown[] = () => []) => ({
  request: async (a: { method: string; params: any[] }) => {
    if (a.method !== "eth_getLogs") throw new Error(a.method);
    return logs(a.params[0]);
  },
  getStorageAt: async (a: { address: Address; slot: Hex; blockNumber: bigint }) =>
    Object.entries(recorded.storage).find(([k]) => k.startsWith(`${chainId}:${a.address.toLowerCase()}:`) && k.endsWith(a.slot))?.[1],
  getCode: async (a: { address: Address }) => (code ? code(a.address.toLowerCase()) : recorded.code[`${chainId}:${a.address.toLowerCase()}`]),
});

describe("S252 R6: the verified-standard list", () => {
  it("nineteen tokens, each by its exact code", () => {
    expect(STANDARD_TOKENS.map((e) => [e.chainId, e.symbol, e.token, e.implementationSlot, e.implementation, e.implementationCodeHash, e.decimals])).toEqual([
      [42161, "USDC", ARB_USDC, ZEPPELINOS_IMPLEMENTATION_SLOT, "0x86E721b43d4ECFa71119Dd38c0f938A75Fdb57B3", "0xda0578bf7fe0d04e320e166ab8f98061328fda8ae0a299882aeb38f1543c6a9d", 6],
      [8453, "USDC", BASE_USDC, ZEPPELINOS_IMPLEMENTATION_SLOT, "0x2Ce6311ddAE708829bc0784C967b7d77D19FD779", "0x11b75a237997ab8328f65b2d5a55c10f0346d0a175741ed42ddf4f2c66b9e873", 6],
      [137, "USDC", "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", ZEPPELINOS_IMPLEMENTATION_SLOT, "0x235AE97b28466Db30469b89A9fe4cFf0659f82Cb", "0x39ec98a4509fb2d4380a9cd4623e7b20cf651cb58edb8d8332bfad9c3d698143", 6],
      [59144, "USDC", LINEA_USDC, ZEPPELINOS_IMPLEMENTATION_SLOT, "0xab838fe7d492C621a5B1b23952Af99Cc37a2E0d3", "0x19eb6091deb13c10e3b2ef54f19471ae3e6757e350bfe4e423b5e5208c6459e1", 6],
      [42161, "USD₮0", "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", ERC1967_SLOT, "0x3263CD783823d04a6B9819517E0E6840d37cA3F4", "0x1d4c20a1a19a0e182c0d2bffbe433a96bd70a1dbb383b7a2d293976df4042279", 6],
      [137, "USDT0", "0xc2132D05D31c914a87C6611C10748AEb04B58e8F", MATIC_PROXY_SLOT, "0x90040487A6C9F949C4F07CaDCFB0f3B8EEAb4229", "0x6d850049a76c4c4f44783ddfe28b88984e7301767c363105afe4e18908b1d056", 6],
      [59144, "mUSD", "0xacA92E438df0B2401fF60dA7E4337B687a2435DA", ERC1967_SLOT, "0x58a3A9C561591bab0dd11110EcA755EA455f1841", "0xff8c4bf6eed18c935f12e62effabe7f2dd66ef15a010d16dc9e4ae7a8f9c9086", 6],
      [42161, "ARB", "0x912CE59144191C1204E64559FE8253a0e49E6548", ERC1967_SLOT, "0xd47D14a315394ddf063174f2286Ab4Eb7C507fa0", "0x4ed0051dbe33461d7a75e3a6454026e3af9d2b25ba2811aa0b3eeaa1b73491d1", 18],
      [42161, "DAI", "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", null, "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1", "0xc98b96ae5d7eb1927fcc867d2d558f5e12503149075bebcc338316c7a5f0fe35", 18],
      [42161, "WETH", "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1", ERC1967_SLOT, "0x8b194bEae1d3e0788A1a35173978001ACDFba668", "0x0d1c20f9ed551efe8f402bc9aa1a9b5058f925ec615284c5b4a7a4623c3b2dcd", 18],
      [42161, "USDC", "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", ERC1967_SLOT, "0x1eFB3f88Bc88f03FD1804A5C53b7141bbEf5dED8", "0x391447ee520d8187660b4014cb7236ad755e0a1274cb8312d94b497dcf360744", 6],
      [8453, "WETH", "0x4200000000000000000000000000000000000006", null, "0x4200000000000000000000000000000000000006", "0x8a3a1f6a9f9dce633117adee5b458245835a8645a8c8726a26382a4622508b1c", 18],
      [8453, "cbBTC", "0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", ZEPPELINOS_IMPLEMENTATION_SLOT, "0x7458bfDC30034EB860B265E6068121D18Fa5Aa72", "0xe0aec0f6e7056bff3d64782ea95ddf88ec9beb40b65b0c854a698b248a6ca547", 8],
      [8453, "USDT", "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", null, "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", "0x478746a8e4b17181c4efbeb2069d86f22ec395788099ed65c9442ca44df265bc", 6],
      [137, "USDC", "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174", MATIC_PROXY_SLOT, "0xDD9185DB084f5C4fFf3b4f70E7bA62123b812226", "0x6c32454db1ae150566833039d7172656e03f7fc718e96d2a4c4fd842f700e3c8", 6],
      [137, "WETH", "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", null, "0x7ceB23fD6bC0adD59E62ac25578270cFf1b9f619", "0x06025eef5a4b1b3cb0031bce61d6a571f478e213d24984621eafcb59b8d71473", 18],
      [59144, "USDT", "0xA219439258ca9da29E9Cc4cE5596924745e12B93", ERC1967_SLOT, "0xc0583e2F5930EDE5Fab9D57bAC4169878730B010", "0x7a22db9479469fd0d062bcdfe04ff19b9188644683333d84170965460ac8f388", 6],
      [59144, "LINEA", "0x1789e0043623282D5DCc7F213d703C6D8BAfBB04", ERC1967_SLOT, "0xe03F157dE67AC4b2A9a949D64d2A3C64Ffa1BC55", "0x7e31afe911495ddd0711bbc3ca849d8226f4a16dec2e9805f35ed46eb6cbfef7", 18],
      [59144, "WETH", "0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f", null, "0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f", "0xa670ec6c272ddec6d328d6f3d5cad65a841a6ab45e8e5cf825150eb458be4f1f", 18],
    ]);
    for (const e of STANDARD_TOKENS) {
      expect(e.source).toMatch(/no fee, no hooks, reverts on failure, emits exactly the amount requested/);
      for (const a of [e.token, e.implementation]) expect(getAddress(a)).toBe(a);
      // The event a proxy's upgrade emits: Polygon's own proxy has another one; a token with no proxy has none.
      expect(e.upgradeTopic).toBe(e.implementationSlot === null ? null : e.implementationSlot === MATIC_PROXY_SLOT ? PROXY_UPDATED_TOPIC : UPGRADED);
    }
    expect(MATIC_PROXY_SLOT).toBe(keccak256(stringToHex("matic.network.proxy.implementation")));
    expect(PROXY_UPDATED_TOPIC).toBe(keccak256(stringToHex("ProxyUpdated(address,address)")));
    expect(new Set(STANDARD_TOKENS.map((e) => `${e.chainId}:${e.token.toLowerCase()}`)).size).toBe(STANDARD_TOKENS.length);
  });

  // The ways an entry names its code, on made-up entries (the listed codes themselves are the fork tests').
  const CODE: Hex = "0x60016002";
  const TOKEN: Address = "0x00000000000000000000000000000000000000f1";
  const IMPL: Address = "0x00000000000000000000000000000000000000F2";
  const entry = (o: object) => [{ chainId: 10, token: TOKEN, symbol: "T", decimals: 6, implementationSlot: ERC1967_SLOT, upgradeTopic: UPGRADED, implementation: IMPL, implementationCodeHash: keccak256(CODE), source: "", ...o }] as never;
  const made = (codes: Record<string, Hex>, slot: Hex | undefined, logs: unknown[], seen: string[]) => ({
    getStorageAt: async (a: { slot: Hex }) => (seen.push(`slot ${a.slot}`), slot),
    getCode: async (a: { address: Address }) => (seen.push(`code ${a.address.toLowerCase()}`), codes[a.address.toLowerCase()]),
    request: async (a: { params: any[] }) => (seen.push(`logs ${a.params[0].topics[0]}`), logs),
  });

  it("a token with no proxy is read by its own code, once: no slot, no upgrade event", async () => {
    const seen: string[] = [];
    const list = entry({ implementationSlot: null, upgradeTopic: null, implementation: TOKEN });
    expect(await standardTokensAt(made({ [TOKEN]: CODE }, undefined, [], seen), 10, [TOKEN], 5n, list)).toEqual(new Set([TOKEN]));
    expect(seen).toEqual([`code ${TOKEN}`]);
    expect(await standardTokensAt(made({ [TOKEN]: "0x6003" }, undefined, [], []), 10, [TOKEN], 5n, list)).toEqual(new Set());
    expect(await standardTokensAt(made({}, undefined, [], []), 10, [TOKEN], 5n, list)).toEqual(new Set());
  });

  it("another proxy's slot and upgrade event are the ones read, and an upgrade in the block takes the token off", async () => {
    const seen: string[] = [];
    const list = entry({ implementationSlot: MATIC_PROXY_SLOT, upgradeTopic: PROXY_UPDATED_TOPIC });
    const slot = pad(IMPL, { size: 32 });
    expect(await standardTokensAt(made({ [IMPL.toLowerCase()]: CODE }, slot, [], seen), 10, [TOKEN], 5n, list)).toEqual(new Set([TOKEN]));
    expect(seen).toEqual([`slot ${MATIC_PROXY_SLOT}`, `code ${IMPL.toLowerCase()}`, `logs ${PROXY_UPDATED_TOPIC}`]);
    expect(await standardTokensWithR13(made({ [IMPL.toLowerCase()]: CODE }, slot, [{}], []), 10, [TOKEN], 5n, list)).toEqual({ listed: new Set(), beforeR13: new Set([TOKEN]) });
  });

  it("Polygon before block 94537903: nothing is read, and no token is on the list; from it, the token is read", async () => {
    expect(NOT_CHECKED_BEFORE).toEqual({ 137: 94_537_903 });
    const POLYGON_USDC: Address = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359";
    const logs = [{ address: POLYGON_USDC, topics: [keccak256(stringToHex("Transfer(address,address,uint256)"))], data: "0x" as Hex, logIndex: 0 }];
    const seen: string[] = [];
    const at = (n: bigint) => (resetR11(), assignmentEvidenceForTx(made({}, undefined, [], seen) as never, 137, { number: n, hash: pad("0x01", { size: 32 }) }, { hash: pad("0x02", { size: 32 }), from: null }, logs));
    const e = await at(94_537_902n);
    expect([e.standard!(POLYGON_USDC), seen]).toEqual([false, []]);
    await at(94_537_903n);
    expect(seen).toEqual([`slot ${ZEPPELINOS_IMPLEMENTATION_SLOT}`]);
  });

  it("Arbitrum USDC at a fixture block runs the listed implementation: on the list", async () => {
    expect(await standardTokensAt(reader(42161), 42161, [ARB_USDC], ARB_BLOCK)).toEqual(new Set([ARB_USDC.toLowerCase()]));
  });

  it("the same proxy pointing at other code (an upgrade) is off the list for that Transfer", async () => {
    expect(await standardTokensAt(reader(42161, () => "0x6080604052"), 42161, [ARB_USDC], ARB_BLOCK)).toEqual(new Set());
  });

  it("R13: an Upgraded event of the proxy anywhere in the block (any tx) takes it off the list, though the end-of-block code is the listed one", async () => {
    const seen: any[] = [];
    const r = reader(42161, undefined, (q) => (seen.push(q), [upgradedLog(ARB_USDC)]));
    expect(await standardTokensAt(r, 42161, [ARB_USDC], AFTER_LIST)).toEqual(new Set());
    expect(seen).toEqual([{ address: ARB_USDC, fromBlock: `0x${AFTER_LIST.toString(16)}`, toBlock: `0x${AFTER_LIST.toString(16)}`, topics: [UPGRADED] }]);
  });

  // S254 relay 4, item 6: the list before R13 is kept beside it, so R13 can only lower an assignment.
  it("R13 keeps the list before it: an upgrade in the block takes USDC off `listed` but not off `beforeR13`; other code takes it off both", async () => {
    expect(await standardTokensWithR13(reader(42161, undefined, () => [upgradedLog(ARB_USDC)]), 42161, [ARB_USDC], AFTER_LIST)).toEqual({ listed: new Set(), beforeR13: new Set([ARB_USDC.toLowerCase()]) });
    expect(await standardTokensWithR13(reader(42161, () => "0x6000"), 42161, [ARB_USDC], AFTER_LIST)).toEqual({ listed: new Set(), beforeR13: new Set() });
    const e = await assignmentEvidence(reader(42161, undefined, () => [upgradedLog(ARB_USDC)]), 42161, AFTER_LIST, null, [{ address: ARB_USDC, topics: [keccak256(stringToHex("Transfer(address,address,uint256)"))], data: "0x", logIndex: 0 }]);
    expect([e.standard!(ARB_USDC), e.standardBeforeR13!(ARB_USDC)]).toEqual([false, true]);
  });

  it("R13: the end-of-block check stays: no Upgraded in the block but other code at its end is still off the list", async () => {
    expect(await standardTokensAt(reader(42161, () => "0x6080604052"), 42161, [ARB_USDC], ARB_BLOCK)).toEqual(new Set());
  });

  it("an empty implementation slot is off the list", async () => {
    const r = { ...reader(42161), getStorageAt: async () => `0x${"0".repeat(64)}` as Hex };
    expect(await standardTokensAt(r, 42161, [ARB_USDC], ARB_BLOCK)).toEqual(new Set());
  });

  it("a listed address on another chain, an unlisted token, and OP Mainnet's USDC and USDT: off the list, and nothing is read for them", async () => {
    const none = { getStorageAt: async () => { throw new Error("read"); }, getCode: async () => { throw new Error("read"); }, request: async () => { throw new Error("read"); } };
    expect(await standardTokensAt(none, 8453, [ARB_USDC], 1n)).toEqual(new Set());
    expect(await standardTokensAt(none, 42161, ["0x2f2a2543B76A4166549F7aaB2e75Bef0aefC5B0f"], 1n)).toEqual(new Set());
    expect(await standardTokensAt(none, 10, ["0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", "0x94b008aA00579c1307B0EF2c499aD98a8ce58e58", "0x01bFF41798a0BcF287b996046Ca68b395DbC1071"], 1n)).toEqual(new Set());
  });

  it("a failed read is thrown, never read as off the list (a stored row never rests on a transient RPC failure)", async () => {
    const failing = { ...reader(42161), getCode: async () => { throw new Error("rpc down"); } };
    await expect(standardTokensAt(failing, 42161, [ARB_USDC], ARB_BLOCK)).rejects.toThrow("rpc down");
  });

  // The upgrade list (src/token-upgrades.ts): through its last block no log is asked for.
  const LISTED_IMPL: Address = "0x00000000000000000000000000000000000000F2";
  const OLD_IMPL: Address = "0x00000000000000000000000000000000000000f3";
  const history = { through: { 10: 100 }, tokens: [{ chainId: 10, token: TOKEN, from: 10, first: OLD_IMPL, upgrades: [[20, LISTED_IMPL], [40, OLD_IMPL], [60, LISTED_IMPL]] as const }] };
  /** The chain that history describes: the slot at the end of a block, each code, and the block's upgrade event. */
  const chainOf = (h: typeof history, seen: string[]) => {
    const e = h.tokens[0]!;
    return {
      getStorageAt: async (a: { blockNumber: bigint }) => pad((e.upgrades.filter(([b]) => BigInt(b) <= a.blockNumber).at(-1)?.[1] ?? e.first) as Hex, { size: 32 }),
      getCode: async (a: { address: Address }) => (a.address.toLowerCase() === LISTED_IMPL.toLowerCase() ? CODE : "0x6003") as Hex,
      request: async (a: { params: any[] }) => (seen.push("logs " + BigInt(a.params[0].fromBlock)), e.upgrades.filter(([b]) => BigInt(b) === BigInt(a.params[0].fromBlock))),
    };
  };
  const without = { through: {}, tokens: [] };

  it("the upgrade list: a Transfer in an upgrade block is off; one block before and after it is judged by its code, as without the list; no log is asked for", async () => {
    const seen: string[] = [];
    const at = async (n: number, list = history) => {
      const r = await standardTokensWithR13(chainOf(history, seen), 10, [TOKEN], BigInt(n), entry({}), list);
      return [r.beforeR13.has(TOKEN), r.listed.has(TOKEN)];
    };
    expect(await at(19)).toEqual([false, false]); // other code
    expect(await at(20)).toEqual([true, false]); // the listed code at the block's end, but upgraded in it
    expect(await at(21)).toEqual([true, true]);
    expect(await at(39)).toEqual([true, true]);
    expect(await at(40)).toEqual([false, false]);
    expect(await at(41)).toEqual([false, false]);
    expect(await at(60)).toEqual([true, false]);
    expect(seen).toEqual([]);
    // Every covered block has the one-block check's answer.
    for (let n = 10; n <= 100; n++) expect(await at(n), String(n)).toEqual(await at(n, without as never));
    expect(seen.length).toBeGreaterThan(0);
  });

  it("the upgrade list ends at its last block and starts at its first; outside them, and for a proxy not in it, the block's logs are asked for", async () => {
    const ask = async (n: number, list: unknown, token = TOKEN) => {
      const seen: string[] = [];
      await standardTokensWithR13(chainOf(history, seen), 10, [token], BigInt(n), entry({ implementationCodeHash: keccak256(n < 20 ? "0x6003" : CODE) }), list as never);
      return seen;
    };
    expect(await ask(100, history)).toEqual([]);
    expect(await ask(101, history)).toEqual(["logs 101"]);
    expect(await ask(10, history)).toEqual([]);
    expect(await ask(9, history)).toEqual(["logs 9"]);
    expect(await ask(100, { ...history, tokens: [] })).toEqual(["logs 100"]);
    expect(await ask(100, { ...history, through: {} })).toEqual(["logs 100"]);
    expect(await ask(100, { ...history, through: { 42161: 100 } })).toEqual(["logs 100"]);
  });

  it("the list in the code: listed proxies only, blocks in order inside its range, checksummed; at each upgrade block the token is off, with no request", async () => {
    const { through, tokens } = UPGRADE_LIST;
    expect(tokens.length).toBeGreaterThan(0);
    for (const t of tokens) {
      const e = STANDARD_TOKENS.find((x) => x.chainId === t.chainId && x.token === t.token)!;
      expect(e.upgradeTopic, t.token).not.toBeNull();
      const blocks = t.upgrades.map(([b]) => b);
      expect(blocks).toEqual([...new Set(blocks)].sort((a, b) => a - b));
      for (const b of blocks) expect(b >= t.from && b <= through[t.chainId]!, t.token + " " + b).toBe(true);
      for (const a of [t.first, ...t.upgrades.map(([, i]) => i)]) expect(getAddress(a)).toBe(a);
      // What runs at the last block is the code this repository lists.
      expect(t.upgrades.at(-1)?.[1] ?? t.first).toBe(e.implementation);
      for (const b of blocks) {
        expect(listedUpgrade(t.chainId, t.token.toLowerCase(), BigInt(b))).toBe(true);
        expect(listedUpgrade(t.chainId, t.token, BigInt(b + 1))).toBe(blocks.includes(b + 1));
      }
      expect(listedUpgrade(t.chainId, t.token, BigInt(through[t.chainId]! + 1))).toBeUndefined();
    }
    expect(new Set(tokens.map((t) => t.chainId + t.token)).size).toBe(tokens.length);
  });
});
