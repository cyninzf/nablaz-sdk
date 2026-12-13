// S252 A1 re-check (outside review, Dec 12; CTO rulings R6-R10; R10 dropped on the R4 gate): the synthetic shapes of each finding, through the
// real assignment (src/delegation.ts assignBatchTransfers, transferMatch). USDC and DAI stand for tokens on the
// verified-standard list (STANDARD); FEE, FALSY and LOOK are off it.

import { describe, expect, it } from "vitest";
import { keccak256, pad, stringToHex, type Address, type Hex } from "viem";
import { TRANSFER_TOPIC, type ReceiptLogLike } from "../../src/delegation";
import {
  A,
  C,
  DAI,
  USDC,
  X,
  Y,
  assigned,
  delegation,
  exactCalldata,
  exactExecution,
  match,
  multiTokenPeriod,
  periodTransfer,
  rd,
  streaming,
  transfer,
  transferAmount,
} from "./dm-builders";

/** A fee-on-transfer token: transfer(to, 100) emits Transfer(to, 90). */
const FEE: Address = "0x000000000000000000000000000000000000f001";
/** A token whose transfer returns false instead of reverting. */
const FALSY: Address = "0x000000000000000000000000000000000000f002";
/** A lookalike: a contract with a transfer(address,uint256) that pulls the root's USDC by allowance. */
const LOOK: Address = "0x000000000000000000000000000000000000f003";
const ENTRY_POINT_V07: Address = "0x0000000071727De22E5E9d8BAf0edAc6f37da032";
const topicOf = (a: Address) => pad(a.toLowerCase() as Hex, { size: 32 });
const rawTransfer = (logIndex: number, token: Address, from: Address, to: Address, data: Hex): ReceiptLogLike => ({
  address: token,
  topics: [TRANSFER_TOPIC, topicOf(from), topicOf(to)],
  data,
  logIndex,
});
const userOp = (logIndex: number, sender: Address): ReceiptLogLike => ({
  address: ENTRY_POINT_V07,
  topics: [keccak256(stringToHex("UserOperationEvent(bytes32,address,address,uint256,bool,uint256,uint256)")), keccak256("0x01"), topicOf(sender), topicOf("0x0000000000000000000000000000000000000000")],
  data: "0x",
  logIndex,
});

describe("S252 R6 (High 1): a fee-on-transfer token shifts amounts; off the list it names and excludes nothing", () => {
  it("R1 exact transfer(X, 100), R2 exact transfer(X, 90) of FEE; logs 90 and 81: both ambiguous [3, 4] (was: 90 terms @4, a shift)", () => {
    const logs = [
      transfer(1, FEE, A, X, 90n),
      transfer(2, FEE, A, X, 81n),
      rd(3, A, C, delegation(A, C, [exactExecution(FEE, X, 100n)])),
      rd(4, A, C, delegation(A, C, [exactExecution(FEE, X, 90n)])),
    ];
    expect(assigned(logs, 3)).toEqual([
      [1, null, "ambiguous", [3, 4]],
      [2, null, "ambiguous", [3, 4]],
    ]);
  });
  it("control: the same shape in USDC (listed) keeps its reading: 90 terms @4, 81 ruled out by both", () => {
    const logs = [
      transfer(1, USDC, A, X, 90n),
      transfer(2, USDC, A, X, 81n),
      rd(3, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)])),
      rd(4, A, C, delegation(A, C, [exactExecution(USDC, X, 90n)])),
    ];
    expect(assigned(logs, 3)).toEqual([
      [1, 4, "terms", [4]],
      [2, null, "ambiguous", [3, 4]],
    ]);
  });
  it("transferMatch: an amount cap on FEE neither excludes nor names a FEE Transfer", () => {
    expect(match([transferAmount(FEE, 50n)], { token: FEE, to: X, amount: 100n })).toBe("possible");
    expect(match([exactExecution(FEE, X, 100n)], { token: FEE, to: X, amount: 100n })).toBe("possible");
  });
});

describe("S252 R6 (High 2): a token that returns false instead of reverting", () => {
  it("an earlier Transfer(X, 100) of FALSY, then the redemption's exact transfer(X, 100) that returned false: possible @2, not terms", () => {
    const logs = [transfer(1, FALSY, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(FALSY, X, 100n)]))];
    expect(assigned(logs, 2)).toEqual([[1, 2, "possible", [2]]]);
  });
});

describe("S252 R6 (High 3): a call to a contract off the list can move the root's listed tokens", () => {
  it("ExactExecution pinned to LOOK.transfer(X, 1.00); a 5.00 USDC Transfer from the root is not ruled out: ambiguous [2]", () => {
    // Not excluded: chain @2 stays its candidate. The capacity check (every credited Transfer counts; R10 dropped)
    // finds no listed call of @2's that explains it, so it is ambiguous, not credited.
    const logs = [transfer(1, USDC, A, X, 5_000_000n), rd(2, A, C, delegation(A, C, [exactExecution(LOOK, X, 1_000_000n)]))];
    expect(assigned(logs, 2)).toEqual([[1, null, "ambiguous", [2]]]);
  });
  it("a period cap on LOOK does not rule out a USDC Transfer; on DAI (listed) it still does", () => {
    expect(match([periodTransfer(LOOK, 50n)], { token: USDC, to: X, amount: 100n })).toBe("possible");
    expect(match([periodTransfer(DAI, 50n)], { token: USDC, to: X, amount: 100n })).toBe("excluded");
  });
  it("MultiTokenPeriod listing LOOK beside USDC: the redeemer may pick LOOK's entry, so no exclusion", () => {
    expect(match([multiTokenPeriod([[USDC, 50n], [LOOK, 50n]])], { token: USDC, to: X, amount: 100n })).toBe("possible");
    expect(match([multiTokenPeriod([[USDC, 50n], [DAI, 50n]])], { token: USDC, to: X, amount: 100n })).toBe("excluded");
  });
});

describe("S252 R7 (High 3, second half): the root's own empty-context call emits no RedeemedDelegation", () => {
  const logs = () => [transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))];
  it("the tx sent by the root: every Transfer from it is ambiguous (was terms @2)", () => {
    expect(assigned(logs(), 2, A)).toEqual([[1, null, "ambiguous", [2]]]);
  });
  it("a UserOperationEvent with sender == root in the receipt: ambiguous", () => {
    expect(assigned([userOp(0, A), ...logs()], 2)).toEqual([[1, null, "ambiguous", [2]]]);
  });
  it("control: sent by someone else, no UserOperation of the root: terms @2", () => {
    expect(assigned([userOp(0, Y), ...logs()], 2, C)).toEqual([[1, 2, "terms", [2]]]);
  });
});

describe("S252 R8 (Medium 1): a stateful enforcer repeated on one link shares one state", () => {
  it("two ERC20PeriodTransfer caveats on one link (50 and 500): a 100 Transfer is not ruled out by the 50: possible @2", () => {
    const logs = [transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [periodTransfer(USDC, 50n), periodTransfer(USDC, 500n)]))];
    expect(assigned(logs, 2)).toEqual([[1, 2, "possible", [2]]]);
  });
  it("two ERC20Streaming caveats on one link: no amount exclusion; a token mismatch still excludes", () => {
    expect(match([streaming(USDC, 50n), streaming(USDC, 500n)], { token: USDC, to: X, amount: 100n })).toBe("possible");
    expect(match([streaming(DAI, 50n), streaming(DAI, 500n)], { token: USDC, to: X, amount: 100n })).toBe("excluded");
  });
  it("two MultiTokenPeriod caveats with USDC at one index: no amount exclusion; at different indexes it holds", () => {
    expect(match([multiTokenPeriod([[USDC, 50n]]), multiTokenPeriod([[USDC, 50n]])], { token: USDC, to: X, amount: 100n })).toBe("possible");
    expect(match([multiTokenPeriod([[USDC, 50n]]), multiTokenPeriod([[DAI, 10n], [USDC, 20n]])], { token: USDC, to: X, amount: 100n })).toBe("excluded");
  });
  it("control: the same two period caps on two links of one chain are two states: the 50 rules out 100", () => {
    const root = delegation(A, C, [periodTransfer(USDC, 50n)]);
    const leaf = delegation(C, Y, [periodTransfer(USDC, 500n)], "0x00000000000000000000000000000000000000000000000000000000000000aa");
    const logs = [transfer(1, USDC, A, X, 100n), rd(2, A, Y, leaf), rd(3, A, Y, root)];
    expect(assigned(logs, 3)).toEqual([[1, null, "ambiguous", [3]]]);
  });
});

describe("S252 R9 (Medium 2): a Transfer log needs a 32-byte amount; a zero amount is never terms", () => {
  const chain = () => rd(3, A, C, delegation(A, C, [exactExecution(USDC, X, 0n)]));
  it("empty data and one-byte data are not payment facts", () => {
    expect(assigned([rawTransfer(1, USDC, A, X, "0x"), rawTransfer(2, USDC, A, X, "0x01"), chain()], 3)).toEqual([]);
  });
  it("a 32-byte zero amount stays as evidence, possible @3, never terms", () => {
    expect(assigned([transfer(1, USDC, A, X, 0n), chain()], 3)).toEqual([[1, 3, "possible", [3]]]);
  });
});

describe("S252 A1 Low, deferred (R10 dropped): the capacity check still counts every credited Transfer", () => {
  // R10 (check "terms" only) raised results in R4 (ambiguous -> possible, and -> terms beside a possible sibling), so
  // it is dropped. A fix must never raise a result to terms.
  it("the unpinned ExactCalldata sole candidate: R1 ExactCalldata(Y, 5), R2 a USDC period cap of 50, Transfer 100: ambiguous [2], as at 3bd9e7d", () => {
    const logs = [transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactCalldata(Y, 5n)])), rd(3, A, C, delegation(A, C, [periodTransfer(USDC, 50n)]))];
    expect(assigned(logs, 2)).toEqual([[1, null, "ambiguous", [2]]]);
  });
  it("a terms Transfer beside a possible one on a one-call ExactExecution chain is not raised to terms", () => {
    // Chain @3 pins one transfer(X, 100) of USDC; Transfers @1 (USDC 100 to X, named: terms alone) and @2 (FEE 7 to Y:
    // off the list, never excluded, possible) are both credited to it. Two Transfers for one listed call: neither is
    // known to be its own. R10 checked @1 alone and raised it to terms.
    const logs = [transfer(1, USDC, A, X, 100n), transfer(2, FEE, A, Y, 7n), rd(3, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))];
    expect(assigned(logs, 3)).toEqual([[1, null, "ambiguous", [3]], [2, null, "ambiguous", [3]]]);
  });
});
