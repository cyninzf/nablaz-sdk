// One test for each token code src/standard-tokens.ts lists beside native USDC on Arbitrum One and Base: on a fork of
// its chain at a fixed block, the list's own check passes, a transfer moves exactly the amount asked, emits exactly one
// Transfer log with it and returns true, and a transfer or a transferFrom that cannot be met reverts and leaves no log.
// For each WETH also: a real deposit and a real withdrawal, read by the reader's own rules, are no payment.
//
// Off unless READER_FORK_TOKENS=on: it needs the RPC variables of Polygon and Linea (src/chains.ts), which the CI fork
// job does not set, and it reads four chains. Once on it does not skip: a variable that is not set fails.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPublicClient, encodeFunctionData, getAddress, http, numberToHex, pad, parseAbi, zeroAddress, type Address, type Hex } from "viem";
import { CHAINS } from "../../src/chains";
import { TRANSFER_TOPIC, assignBatchTransfers, erc20TransfersFrom, redemptionFlags, type ReceiptLogLike } from "../../src/delegation";
import { STANDARD_TOKENS, standardTokensAt } from "../../src/standard-tokens";
import { DM, delegation, exactExecution, rd } from "../unit/dm-builders";
import { startAnvil, type Anvil } from "./harness";

const ON = process.env.READER_FORK_TOKENS === "on";
/** The last block of 2026-12-25 UTC on each chain. */
const FORK_BLOCK: Record<number, number> = { 42161: 536_721_831, 8453: 75_264_121, 137: 99_691_778, 59144: 32_994_337 };
/** Native USDC on Arbitrum One and Base has its fork tests in nablaz-protocol. */
const ELSEWHERE = ["0xaf88d065e77c8cC2239327C5EDb3A432268e5831", "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"];
const TOKENS = STANDARD_TOKENS.filter((e) => !ELSEWHERE.includes(e.token));

const ERC20 = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address,uint256) returns (bool)",
  "function transferFrom(address,address,uint256) returns (bool)",
  "function approve(address,uint256) returns (bool)",
]);
const WETH = parseAbi(["function deposit() payable", "function deposit(address user, bytes depositData)", "function withdraw(uint256 amount)"]);
const HOLDER = getAddress("0x00000000000000000000000000000000a11ce001");
const PAYEE = getAddress("0x00000000000000000000000000000000a11ce002");
const SPENDER = getAddress("0x00000000000000000000000000000000a11ce003");
const TRUE: Hex = numberToHex(1n, { size: 32 });
const HAS = 1_000_000n;
const PAID = 123_457n;

it("the seventeen token codes this file runs", () => {
  expect(TOKENS.map((e) => `${e.chainId} ${e.symbol} ${e.token.slice(0, 6)}`)).toEqual([
    "137 USDC 0x3c49", "59144 USDC 0x1762", "42161 USD₮0 0xFd08", "137 USDT0 0xc213", "59144 mUSD 0xacA9",
    "42161 ARB 0x912C", "42161 DAI 0xDA10", "42161 WETH 0x82aF", "42161 USDC 0xFF97",
    "8453 WETH 0x4200", "8453 cbBTC 0xcbB7", "8453 USDT 0xfde4",
    "137 USDC 0x2791", "137 WETH 0x7ceB",
    "59144 USDT 0xA219", "59144 LINEA 0x1789", "59144 WETH 0xe5D7",
  ]);
});

for (const chainId of [...new Set(TOKENS.map((e) => e.chainId))])
  describe.skipIf(!ON)(`listed tokens on ${CHAINS[chainId]!.name}, forked at ${FORK_BLOCK[chainId]}`, () => {
    let anvil: Anvil;
    let c: ReturnType<typeof createPublicClient>;
    const raw = (method: string, params: unknown[]) => c.request({ method, params } as never) as Promise<any>;
    beforeAll(async () => {
      anvil = await startAnvil(FORK_BLOCK[chainId]!, process.env[CHAINS[chainId]!.rpcEnv]);
      c = createPublicClient({ transport: http(anvil.url, { timeout: 120_000, retryCount: 0 }) });
      for (const a of [HOLDER, SPENDER]) {
        await raw("anvil_setBalance", [a, numberToHex(10n ** 18n)]);
        await raw("anvil_impersonateAccount", [a]);
      }
    });
    afterAll(async () => void (await anvil?.stop()));

    for (const e of TOKENS.filter((x) => x.chainId === chainId))
      it(`${e.symbol} ${e.token.slice(0, 6)} (${e.implementationCodeHash.slice(0, 10)}…): exactly the amount, or a revert`, async () => {
        expect([...(await standardTokensAt(c as never, chainId, [e.token], BigInt(FORK_BLOCK[chainId]!)))]).toEqual([e.token.toLowerCase()]);
        const read = <N extends "symbol" | "decimals">(functionName: N) => c.readContract({ address: e.token, abi: ERC20, functionName });
        expect([await read("symbol"), await read("decimals")]).toEqual([e.symbol, e.decimals]);

        const balance = (a: Address) => c.readContract({ address: e.token, abi: ERC20, functionName: "balanceOf", args: [a] });
        await raw("anvil_dealERC20", [HOLDER, e.token, numberToHex(HAS)]);
        expect([await balance(HOLDER), await balance(PAYEE)]).toEqual([HAS, 0n]);

        /** The call's return data, or "reverted"; then the same call mined: its status and every log the token emitted. */
        const run = async (from: Address, data: Hex) => {
          const returned = await raw("eth_call", [{ from, to: e.token, data }, "latest"]).catch(() => "reverted" as const);
          const hash = (await raw("eth_sendTransaction", [{ from, to: e.token, data, gas: "0x7a120" }])) as Hex;
          const r = await c.waitForTransactionReceipt({ hash, pollingInterval: 200 });
          const logs: ReceiptLogLike[] = r.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data, logIndex: l.logIndex }));
          return { returned, status: r.status, moved: erc20TransfersFrom(logs, [HOLDER]), transferLogs: logs.filter((l) => l.topics[0] === TRANSFER_TOPIC).length };
        };
        const transfer = (amount: bigint) => encodeFunctionData({ abi: ERC20, functionName: "transfer", args: [PAYEE, amount] });
        const pull = (amount: bigint) => encodeFunctionData({ abi: ERC20, functionName: "transferFrom", args: [HOLDER, PAYEE, amount] });

        // Exactly the amount: one Transfer log with it, true returned, and both balances moved by it (no fee).
        const paid = await run(HOLDER, transfer(PAID));
        expect(paid).toMatchObject({ returned: TRUE, status: "success", transferLogs: 1 });
        expect(paid.moved.map((t) => [t.token, t.from, t.to, t.amount])).toEqual([[e.token, HOLDER, PAYEE, PAID]]);
        expect([await balance(HOLDER), await balance(PAYEE)]).toEqual([HAS - PAID, PAID]);

        // More than the balance: a revert, never false; no log and nothing moved.
        expect(await run(HOLDER, transfer(HAS))).toMatchObject({ returned: "reverted", status: "reverted", transferLogs: 0 });

        // transferFrom: within the allowance exactly the amount, above it a revert.
        await run(HOLDER, encodeFunctionData({ abi: ERC20, functionName: "approve", args: [SPENDER, 10n] }));
        const pulled = await run(SPENDER, pull(10n));
        expect(pulled).toMatchObject({ returned: TRUE, status: "success", transferLogs: 1 });
        expect(pulled.moved.map((t) => [t.to, t.amount])).toEqual([[PAYEE, 10n]]);
        expect(await run(SPENDER, pull(1n))).toMatchObject({ returned: "reverted", status: "reverted", transferLogs: 0 });
        expect([await balance(HOLDER), await balance(PAYEE)]).toEqual([HAS - PAID - 10n, PAID + 10n]);
      });

    for (const e of TOKENS.filter((x) => x.chainId === chainId && x.symbol === "WETH"))
      it("WETH: a real deposit and a real withdrawal are no payment", async () => {
        const send = async (from: Address, data: Hex, value = 0n) => {
          const hash = (await raw("eth_sendTransaction", [{ from, to: e.token, data, value: numberToHex(value), gas: "0x7a120" }])) as Hex;
          const r = await c.waitForTransactionReceipt({ hash, pollingInterval: 200 });
          expect(r.status).toBe("success");
          return r.logs.map((l): ReceiptLogLike => ({ address: l.address, topics: l.topics as Hex[], data: l.data, logIndex: 0 }));
        };
        const balance = () => c.readContract({ address: e.token, abi: ERC20, functionName: "balanceOf", args: [HOLDER] });
        await raw("anvil_setBalance", [HOLDER, numberToHex(10n ** 18n)]);
        const before = await balance();
        // Polygon's WETH is deposited by its bridge, for the user; the others by the user, for ETH.
        let deposited: ReceiptLogLike[];
        if (chainId === 137) {
          const bridge = getAddress("0xA6FA4fB5f76172d178d61B04b0ecd319C5d1C0aa");
          await raw("anvil_setBalance", [bridge, numberToHex(10n ** 18n)]);
          await raw("anvil_impersonateAccount", [bridge]);
          deposited = await send(bridge, encodeFunctionData({ abi: WETH, functionName: "deposit", args: [HOLDER, pad(numberToHex(7n), { size: 32 })] }));
        } else deposited = await send(HOLDER, encodeFunctionData({ abi: WETH, functionName: "deposit", args: [] }), 7n);
        expect(await balance()).toBe(before + 7n);
        const withdrawn = await send(HOLDER, encodeFunctionData({ abi: WETH, functionName: "withdraw", args: [7n] }));
        expect(await balance()).toBe(before);

        // Arbitrum One and Polygon emit a Transfer from, and to, the zero address; Base and Linea emit none.
        const mints = chainId === 42161 || chainId === 137;
        const parties = (logs: ReceiptLogLike[]) => logs.filter((l) => l.topics[0] === TRANSFER_TOPIC).map((l) => [getAddress(`0x${l.topics[1]!.slice(26)}`), getAddress(`0x${l.topics[2]!.slice(26)}`)]);
        expect([parties(deposited), parties(withdrawn)]).toEqual(mints ? [[[zeroAddress, HOLDER]], [[HOLDER, zeroAddress]]] : [[], []]);

        // Both inside one redemption of the holder's, with no terms and with terms that name the withdrawal: no payment.
        for (const caveats of [[], [exactExecution(e.token, zeroAddress, 7n)]]) {
          const logs = [...deposited, ...withdrawn].map((l, logIndex) => ({ ...l, logIndex }));
          const { assignments } = assignBatchTransfers([...logs, rd(logs.length, HOLDER, SPENDER, delegation(HOLDER, SPENDER, caveats))], DM, logs.length, undefined, undefined, { standard: () => true });
          expect([assignments, redemptionFlags(assignments)]).toEqual([[], { hadTransfer: false, possiblyMoved: false }]);
        }
      });
  });
