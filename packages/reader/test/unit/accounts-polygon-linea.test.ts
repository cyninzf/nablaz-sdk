// The verified-account rows of Polygon and Linea, and OP Mainnet's absence: each row's code hash is recomputed from
// Arbitrum One's recorded code, and whole redemptions run through the real handler (counted-match-harness.ts).

import { beforeAll, describe, expect, it, vi } from "vitest";
import { keccak256, type Address, type Hex } from "viem";
import { ponder } from "./handler-harness";
import { delegationHash } from "../../src/delegation";
import { STANDARD_TOKENS } from "../../src/standard-tokens";
import { VERIFIED_DELEGATORS } from "../../src/verified-delegators";
import { listedFor } from "../../src/verified-root";
import { A, C, DM, ROUTER, SWAP, X, delegation, exactExecutionBatchCalls, rd, transfer, transferCall } from "./dm-builders";
import { USDC_ON, named, namedLogs, redeem, runTx, type Call, type Tx } from "./counted-match-harness";
import { codeOn } from "./account-code";

vi.mock("ponder:registry", () => ({ ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema"));
beforeAll(async () => void (await import("../../src/external")));

const BLOCK_ON: Record<number, bigint> = { 137: 99_650_000n, 59144: 32_900_000n };

describe("the verified-account rows, by exact code", () => {
  it.each([8453, 137, 59144])("chain %i: three rows, each the code hash of Arbitrum One's code with this chain's id and signing domain", (chainId) => {
    const rows = listedFor(chainId);
    expect(rows.map((r) => [r.name, r.implementation, r.pointer])).toEqual(listedFor(42161).map((r) => [r.name, r.implementation, r.pointer]));
    for (const r of rows) expect(keccak256(codeOn(chainId, r.name, r.implementation)), r.name).toBe(r.codeHash);
  });

  it("no two chains share a code hash", () => {
    expect(new Set(VERIFIED_DELEGATORS.map((r) => r.codeHash)).size).toBe(VERIFIED_DELEGATORS.length);
  });
});

describe.each([137, 59144])("chain %i: a payment names its permission", (chainId) => {
  const usdc = USDC_ON[chainId]!;
  const fee: Call = { target: usdc, callData: transferCall(X, 5n) };
  const swap: Call = { target: ROUTER, callData: SWAP };
  const one = delegation(A, C, [exactExecutionBatchCalls([fee])]);
  const pay = (o: Partial<Tx> = {}) =>
    runTx({ chainId, block: BLOCK_ON[chainId]!, logs: [transfer(0, usdc, A, X, 5n), rd(1, A, C, one)], input: redeem([{ context: [one], calls: [fee] }]), ...o });

  it("one listed USDC transfer: named, with the redemption's terms read", async () => {
    const r = await pay();
    expect(named(r)).toEqual([[0, delegationHash(one), 1, "terms"]]);
    expect(r.redemptions.map((x) => [x.rootCheck, x.hadTransfer])).toEqual([[null, true]]);
  });

  it("[swap, fee]: the fee is named, the swap's transfer is not", async () => {
    const d = delegation(A, C, [exactExecutionBatchCalls([swap, fee])]);
    const r = await pay({ logs: [transfer(0, usdc, A, ROUTER, 1_000n), transfer(1, usdc, A, X, 5n), rd(2, A, C, d)], input: redeem([{ context: [d], calls: [swap, fee] }]) });
    expect(namedLogs(r)).toEqual([1]);
  });

  it("the call relayed through another contract: the mode is read from a trace", async () => {
    const seen: string[] = [];
    const input = redeem([{ context: [one], calls: [fee] }]);
    const r = await pay({ to: ROUTER, input: "0x12345678", trace: { to: ROUTER, input: "0x12345678", calls: [{ to: DM, input }] }, seen });
    expect(namedLogs(r)).toEqual([0]);
    expect(seen).toContain("debug_traceTransaction");
  });

  it("an account on other code, and a listed contract whose code is not the listed one, name nothing", async () => {
    const other: Hex = `0xef0100${"b0".repeat(20)}`;
    const elsewhere = await pay({ rootCode: other });
    const swapped = await pay({ accountCode: codeOn(42161, "HybridDeleGator", VERIFIED_DELEGATORS[1]!.implementation) });
    for (const r of [elsewhere, swapped]) expect(r.payments.map((p) => [p.permissionId, p.assignment, p.rootCheck])).toEqual([[null, "unverified-root", "unlisted-code"]]);
  });
});

describe("OP Mainnet is left out", () => {
  it("no account row and no token row", () => {
    expect(listedFor(10)).toEqual([]);
    expect(STANDARD_TOKENS.filter((t) => t.chainId === 10)).toEqual([]);
  });

  it("a redemption there is kept, names nothing, and no account or token is read", async () => {
    const usdc: Address = "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85";
    const fee: Call = { target: usdc, callData: transferCall(X, 5n) };
    const d = delegation(A, C, [exactExecutionBatchCalls([fee])]);
    const seen: string[] = [];
    const r = await runTx({ chainId: 10, seen, logs: [transfer(0, usdc, A, X, 5n), rd(1, A, C, d)], input: redeem([{ context: [d], calls: [fee] }]) });
    expect(r.payments.map((p) => [p.permissionId, p.assignment, p.rootCheck])).toEqual([[null, "unverified-root", "unlisted-code"]]);
    expect(seen).toEqual([]);
  });
});
