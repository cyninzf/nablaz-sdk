// S252 R6: the verified-standard token list (src/standard-tokens.ts) and its check at a Transfer's block: listed for
// the chain, and the proxy's implementation at that block has the listed code hash. The reads are the ones recorded in
// test/fixtures/s252-token-evidence.json (Arbitrum One and Base USDC at the fixture blocks).

import { describe, expect, it } from "vitest";
import { keccak256, pad, stringToHex, type Address, type Hex } from "viem";
import { STANDARD_TOKENS, ZEPPELINOS_IMPLEMENTATION_SLOT, assignmentEvidence, standardTokensAt, standardTokensWithR13 } from "../../src/standard-tokens";
import ev from "../fixtures/s252-token-evidence.json" with { type: "json" };

const ARB_USDC: Address = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const BASE_USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const LINEA_USDC: Address = "0x176211869cA2b568f2A7D4EE941E073a821EE1ff";
const ARB_BLOCK = 532475454n;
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
  it("native USDC on Arbitrum One and Base only (fork-tested, nablaz-protocol #393 d6aef0df §6); Polygon, OP Mainnet and Linea left out", () => {
    expect(STANDARD_TOKENS.map((e) => [e.chainId, e.token, e.implementationSlot, e.implementation, e.implementationCodeHash])).toEqual([
      [42161, ARB_USDC, ZEPPELINOS_IMPLEMENTATION_SLOT, "0x86E721b43d4ECFa71119Dd38c0f938A75Fdb57B3", "0xda0578bf7fe0d04e320e166ab8f98061328fda8ae0a299882aeb38f1543c6a9d"],
      [8453, BASE_USDC, ZEPPELINOS_IMPLEMENTATION_SLOT, "0x2Ce6311ddAE708829bc0784C967b7d77D19FD779", "0x11b75a237997ab8328f65b2d5a55c10f0346d0a175741ed42ddf4f2c66b9e873"],
    ]);
    expect(STANDARD_TOKENS.some((e) => [137, 10].includes(e.chainId))).toBe(false);
    for (const e of STANDARD_TOKENS) expect(e.source).toMatch(/no fee, no hooks, reverts on failure, emits exactly the amount requested/);
    expect(STANDARD_TOKENS.some((e) => e.chainId === 59144 || e.token.toLowerCase() === LINEA_USDC.toLowerCase())).toBe(false);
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
    expect(await standardTokensAt(r, 42161, [ARB_USDC], ARB_BLOCK)).toEqual(new Set());
    expect(seen).toEqual([{ address: ARB_USDC, fromBlock: `0x${ARB_BLOCK.toString(16)}`, toBlock: `0x${ARB_BLOCK.toString(16)}`, topics: [UPGRADED] }]);
  });

  // S254 relay 4, item 6: the list before R13 is kept beside it, so R13 can only lower an assignment.
  it("R13 keeps the list before it: an upgrade in the block takes USDC off `listed` but not off `beforeR13`; other code takes it off both", async () => {
    expect(await standardTokensWithR13(reader(42161, undefined, () => [upgradedLog(ARB_USDC)]), 42161, [ARB_USDC], ARB_BLOCK)).toEqual({ listed: new Set(), beforeR13: new Set([ARB_USDC.toLowerCase()]) });
    expect(await standardTokensWithR13(reader(42161, () => "0x6000"), 42161, [ARB_USDC], ARB_BLOCK)).toEqual({ listed: new Set(), beforeR13: new Set() });
    const e = await assignmentEvidence(reader(42161, undefined, () => [upgradedLog(ARB_USDC)]), 42161, ARB_BLOCK, null, [{ address: ARB_USDC, topics: [keccak256(stringToHex("Transfer(address,address,uint256)"))], data: "0x", logIndex: 0 }]);
    expect([e.standard!(ARB_USDC), e.standardBeforeR13!(ARB_USDC)]).toEqual([false, true]);
  });

  it("R13: the end-of-block check stays: no Upgraded in the block but other code at its end is still off the list", async () => {
    expect(await standardTokensAt(reader(42161, () => "0x6080604052"), 42161, [ARB_USDC], ARB_BLOCK)).toEqual(new Set());
  });

  it("an empty implementation slot is off the list", async () => {
    const r = { ...reader(42161), getStorageAt: async () => `0x${"0".repeat(64)}` as Hex };
    expect(await standardTokensAt(r, 42161, [ARB_USDC], ARB_BLOCK)).toEqual(new Set());
  });

  it("a listed address on another chain, an unlisted token, and Linea's USDC: off the list, and nothing is read for them", async () => {
    const none = { getStorageAt: async () => { throw new Error("read"); }, getCode: async () => { throw new Error("read"); }, request: async () => { throw new Error("read"); } };
    expect(await standardTokensAt(none, 8453, [ARB_USDC], 1n)).toEqual(new Set());
    expect(await standardTokensAt(none, 42161, ["0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1"], 1n)).toEqual(new Set());
    expect(await standardTokensAt(none, 59144, [LINEA_USDC], 1n)).toEqual(new Set());
  });

  it("a failed read is thrown, never read as off the list (a stored row never rests on a transient RPC failure)", async () => {
    const failing = { ...reader(42161), getCode: async () => { throw new Error("rpc down"); } };
    await expect(standardTokensAt(failing, 42161, [ARB_USDC], ARB_BLOCK)).rejects.toThrow("rpc down");
  });
});
