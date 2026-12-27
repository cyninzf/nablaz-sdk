// A Transfer to the zero address is tokens destroyed, not a payment: WETH on Arbitrum One and Polygon emits one for a
// withdrawal, and one from the zero address for a deposit. WETH on Base and Linea emits its own Deposit and Withdrawal
// events and no Transfer. test/fork/standard-tokens.fork.test.ts runs both on every listed WETH's real code.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { keccak256, pad, stringToHex, zeroAddress, type Address, type Hex } from "viem";
import { ponder } from "./handler-harness";
import { wholeTxEvidence } from "../../src/counted-match";
import { REDEEMED_DELEGATION_TOPIC, assignBatchTransfers, redemptionFlags, type Caveat, type ReceiptLogLike } from "../../src/delegation";
import { NO_TRANSFER, redemptionFacts } from "../../src/api/read";
import { A, C, DM, X, delegation, exactExecution, exactExecutionBatchCalls, periodTransfer, rd, transfer, transferCall } from "./dm-builders";
import { redeem, runTx } from "./counted-match-harness";
import real from "../fixtures/weth-withdrawal.json" with { type: "json" };

vi.mock("ponder:registry", () => ({ ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema"));
beforeAll(async () => void (await import("../../src/external")));

const WETH: Address = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";
const listed = { standard: () => true };
const withdrawal = (logIndex: number, amount = 7n) => transfer(logIndex, WETH, A, zeroAddress, amount);
const deposit = (logIndex: number, amount = 7n) => transfer(logIndex, WETH, zeroAddress, A, amount);
const WITHDRAW: Hex = `0x2e1a7d4d${"0".repeat(63)}7`;

/** A's redemption by C under `caveats`, with `before` ahead of its event: each payment read, by log. */
function read(caveats: Caveat[], before: ReceiptLogLike[]) {
  const at = before.length;
  const { assignments } = assignBatchTransfers([...before, rd(at, A, C, delegation(A, C, caveats))], DM, at, undefined, undefined, listed);
  return { payments: assignments.map((a) => [a.transfer.logIndex, a.assignment]), flags: redemptionFlags(assignments) };
}

describe("a deposit or a withdrawal is never a payment", () => {
  it.each([
    ["no caveat", []],
    ["a period cap on WETH", [periodTransfer(WETH, 100n)]],
    ["terms that name a transfer of it to the zero address", [exactExecution(WETH, zeroAddress, 7n)]],
  ] as [string, Caveat[]][])("%s: neither is read as one, and neither says tokens may have moved", (_, caveats) => {
    for (const logs of [[withdrawal(0)], [deposit(0)], [deposit(0), withdrawal(1)]])
      expect(read(caveats, logs)).toEqual({ payments: [], flags: { hadTransfer: false, possiblyMoved: false } });
  });

  it("the payment beside them is still read", () => {
    expect(read([], [deposit(0), withdrawal(1), transfer(2, WETH, A, X, 5n)])).toEqual({ payments: [[2, "possible"]], flags: { hadTransfer: false, possiblyMoved: true } });
  });

  it("it only lowers: the withdrawal still counts against what the terms list, so the payment beside it is not named by them alone", () => {
    const terms = [exactExecutionBatchCalls([{ target: WETH, callData: WITHDRAW }, { target: WETH, callData: transferCall(X, 5n) }])];
    const pay = transfer(1, WETH, A, X, 5n);
    expect(read(terms, [transfer(0, WETH, X, A, 1n), pay]).payments).toEqual([[1, "terms"]]);
    expect(read(terms, [withdrawal(0), pay]).payments).toEqual([[1, "ambiguous"]]);
  });

  it("the events WETH emits with no Transfer (Base, Linea) are not read", () => {
    const own = (logIndex: number, event: string): ReceiptLogLike => ({ address: WETH, topics: [keccak256(stringToHex(event)), pad(A, { size: 32 })], data: pad("0x07", { size: 32 }), logIndex });
    expect(read([], [own(0, "Deposit(address,uint256)"), own(1, "Withdrawal(address,uint256)")]).payments).toEqual([]);
  });

  it("the handler stores no payment for a withdrawal, and the redemption says it made none", async () => {
    const calls = [{ target: WETH, callData: WITHDRAW }];
    const d = delegation(A, C, [exactExecutionBatchCalls(calls)]);
    const r = await runTx({ logs: [withdrawal(0), rd(1, A, C, d)], input: redeem([{ context: [d], calls }]) });
    expect(r.payments).toEqual([]);
    expect(r.redemptions.map((x) => [x.hadTransfer, x.possiblyMoved, x.windowTransfers, x.unflaggedTransfers])).toEqual([[false, false, 0, 0]]);
    expect((redemptionFacts(r.redemptions)[0]!.terms as { payment: string }).payment).toBe(NO_TRANSFER);
    expect(NO_TRANSFER).toMatch(/to the zero address/);
  });

  it("a real one (Arbitrum One, 0x90ca5ac7…): WETH withdrawn, then ARB paid: only the ARB is a payment, and it names its permission", () => {
    const logs = real.logs as ReceiptLogLike[];
    const at = logs.find((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC)!.logIndex;
    const whole = wholeTxEvidence({ to: real.to as Address, input: real.input as Hex, status: "success", logsBloom: real.logsBloom as Hex }, logs, DM);
    const { assignments } = assignBatchTransfers(logs, DM, at, undefined, undefined, { ...listed, txFrom: real.from as Address, whole });
    expect(assignments.map((a) => [a.transfer.token, a.transfer.to, a.assignment])).toEqual([["0x912CE59144191C1204E64559FE8253a0e49E6548", "0xe3478b0BB1A5084567C319096437924948Be1964", "terms"]]);
  });
});
