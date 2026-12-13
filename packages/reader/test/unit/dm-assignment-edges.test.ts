// S251 A1 edge cases: which redemption of a DelegationManager batch made each Transfer (src/delegation.ts
// assignBatchTransfers, transferMatch). Receipts here are built from the real event and caveat encodings, with the
// enforcer addresses of the pinned table (src/generated/enforcers.json).

import { describe, expect, it } from "vitest";
import { concat, encodeAbiParameters, getAbiItem, numberToHex, pad, parseAbiParameters, type Address, type Hex } from "viem";
import {
  DelegationManagerAbi,
  REDEEMED_DELEGATION_TOPIC,
  ROOT_AUTHORITY,
  TRANSFER_TOPIC,
  assignBatchTransfers,
  transferMatch,
  type Caveat,
  type Delegation,
  type ReceiptLogLike,
} from "../../src/delegation";

export const DM: Address = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3";
export const USDC: Address = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
export const DAI: Address = "0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1";
export const A: Address = "0x00000000000000000000000000000000000000a1";
export const B: Address = "0x00000000000000000000000000000000000000b2";
export const C: Address = "0x00000000000000000000000000000000000000c3";
export const X: Address = "0x0000000000000000000000000000000000000e01";
export const Y: Address = "0x0000000000000000000000000000000000000e02";
export const Z: Address = "0x0000000000000000000000000000000000000e03";

const EXACT_EXECUTION: Address = "0x146713078D39eCC1F5338309c28405ccf85Abfbb";
const EXACT_EXECUTION_BATCH: Address = "0x1e141e455d08721Dd5BCDA1BaA6Ea5633Afd5017";
const EXACT_CALLDATA: Address = "0x99F2e9bF15ce5eC84685604836F71aB835DBBdED";
const EXACT_CALLDATA_BATCH: Address = "0x982FD5C86BBF425d7d1451f974192d4525113DfD";
const ERC20_TRANSFER_AMOUNT: Address = "0xf100b0819427117EcF76Ed94B358B1A5b5C6D2Fc";
const ALLOWED_TARGETS: Address = "0x7F20f61b1f09b08D970938F6fa563634d65c4EeB";
const TIMESTAMP: Address = "0x1046bb45C8d673d4ea75321280DB34899413c069";

const RD_DATA = getAbiItem({ abi: DelegationManagerAbi, name: "RedeemedDelegation" }).inputs.filter((i) => !("indexed" in i && i.indexed));
const topicOf = (a: Address) => pad(a.toLowerCase() as Hex, { size: 32 });
const cav = (enforcer: Address, terms: Hex): Caveat => ({ enforcer, terms, args: "0x" });

/** ERC-20 transfer(to, amount) calldata. */
export const transferCall = (to: Address, amount: bigint) => concat(["0xa9059cbb", encodeAbiParameters(parseAbiParameters("address, uint256"), [to, amount])]);
const executions = (xs: { target: Address; to: Address; amount: bigint }[]) =>
  encodeAbiParameters(parseAbiParameters("(address target, uint256 value, bytes callData)[]"), [xs.map((x) => ({ target: x.target, value: 0n, callData: transferCall(x.to, x.amount) }))]);

export const exactExecution = (token: Address, to: Address, amount: bigint) => cav(EXACT_EXECUTION, concat([token, numberToHex(0n, { size: 32 }), transferCall(to, amount)]));
export const exactExecutionBatch = (xs: { target: Address; to: Address; amount: bigint }[]) => cav(EXACT_EXECUTION_BATCH, executions(xs));
export const exactCalldata = (to: Address, amount: bigint) => cav(EXACT_CALLDATA, transferCall(to, amount));
export const exactCalldataBatch = (xs: { target: Address; to: Address; amount: bigint }[]) => cav(EXACT_CALLDATA_BATCH, executions(xs));
export const transferAmount = (token: Address, max: bigint) => cav(ERC20_TRANSFER_AMOUNT, concat([token, numberToHex(max, { size: 32 })]));
export const allowedTargets = (targets: Address[]) => cav(ALLOWED_TARGETS, concat(targets));
export const timestamp = () => cav(TIMESTAMP, concat([numberToHex(0n, { size: 16 }), numberToHex(2n ** 100n, { size: 16 })]));

let salt = 1n;
export const delegation = (delegator: Address, delegate: Address, caveats: Caveat[], authority: Hex = ROOT_AUTHORITY): Delegation => ({
  delegate,
  delegator,
  authority,
  caveats,
  salt: salt++,
  signature: "0x",
});

/** A RedeemedDelegation log as DelegationManager emits it: topic1 the chain's root delegator, topic2 the redeemer. */
export const rd = (logIndex: number, root: Address, redeemer: Address, d: Delegation): ReceiptLogLike => ({
  address: DM,
  topics: [REDEEMED_DELEGATION_TOPIC, topicOf(root), topicOf(redeemer)],
  data: encodeAbiParameters(RD_DATA, [d]),
  logIndex,
});
export const transfer = (logIndex: number, token: Address, from: Address, to: Address, amount: bigint): ReceiptLogLike => ({
  address: token,
  topics: [TRANSFER_TOPIC, topicOf(from), topicOf(to)],
  data: numberToHex(amount, { size: 32 }),
  logIndex,
});

/** [Transfer log, redemption log stored against, assignment, candidates], by Transfer log. */
export const assigned = (logs: ReceiptLogLike[], at: number) =>
  assignBatchTransfers(logs, DM, at)
    .assignments.map((a) => [a.transfer.logIndex, a.redemptionLogIndex, a.assignment, a.candidates] as const)
    .sort((p, q) => p[0] - q[0]);

describe("S251 A1 case 1: an exact-call term explains at most as many Transfers as it lists", () => {
  it("R1 names (USDC, X, 100) by ExactExecution, R2 (same delegator) has only a cap; two Transfers fit R1: both ambiguous, R1 and R2 listed", () => {
    const logs = [
      transfer(1, USDC, A, X, 100n),
      transfer(2, USDC, A, X, 100n),
      rd(3, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)])),
      rd(4, A, C, delegation(A, C, [transferAmount(USDC, 1_000n)])),
    ];
    expect(assigned(logs, 3)).toEqual([
      [1, null, "ambiguous", [3, 4]],
      [2, null, "ambiguous", [3, 4]],
    ]);
  });

  it("the same with ExactCalldata pinned to USDC by AllowedTargets", () => {
    const logs = [
      transfer(1, USDC, A, X, 100n),
      transfer(2, USDC, A, X, 100n),
      rd(3, A, C, delegation(A, C, [allowedTargets([USDC]), exactCalldata(X, 100n)])),
      rd(4, A, C, delegation(A, C, [transferAmount(USDC, 1_000n)])),
    ];
    expect(assigned(logs, 3)).toEqual([
      [1, null, "ambiguous", [3, 4]],
      [2, null, "ambiguous", [3, 4]],
    ]);
  });

  it("R1 alone with a single-call term and two fitting Transfers: neither is credited to R1 by its terms", () => {
    const logs = [transfer(1, USDC, A, X, 100n), transfer(2, USDC, A, X, 100n), rd(3, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))];
    expect(assigned(logs, 3)).toEqual([
      [1, null, "ambiguous", [3]],
      [2, null, "ambiguous", [3]],
    ]);
  });

  it("a batch term listing (USDC, X, 100) twice explains two such Transfers, not three", () => {
    const twice = [
      { target: USDC, to: X, amount: 100n },
      { target: USDC, to: X, amount: 100n },
    ];
    const two = [transfer(1, USDC, A, X, 100n), transfer(2, USDC, A, X, 100n), rd(3, A, C, delegation(A, C, [exactExecutionBatch(twice)])), rd(4, A, C, delegation(A, C, [transferAmount(USDC, 1_000n)]))];
    expect(assigned(two, 3)).toEqual([
      [1, 3, "terms", [3, 4]],
      [2, 3, "terms", [3, 4]],
    ]);
    const three = [
      transfer(0, USDC, A, X, 100n),
      transfer(1, USDC, A, X, 100n),
      transfer(2, USDC, A, X, 100n),
      rd(3, A, C, delegation(A, C, [exactExecutionBatch(twice)])),
      rd(4, A, C, delegation(A, C, [transferAmount(USDC, 1_000n)])),
    ];
    expect(assigned(three, 3)).toEqual([
      [0, null, "ambiguous", [3, 4]],
      [1, null, "ambiguous", [3, 4]],
      [2, null, "ambiguous", [3, 4]],
    ]);
  });

  it("control: one fitting Transfer goes to R1, the other (ruled out by R1's term) to R2", () => {
    const logs = [
      transfer(1, USDC, A, X, 100n),
      transfer(2, USDC, A, Y, 50n),
      rd(3, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)])),
      rd(4, A, C, delegation(A, C, [transferAmount(USDC, 1_000n)])),
    ];
    expect(assigned(logs, 3)).toEqual([
      [1, 3, "terms", [3, 4]],
      [2, 4, "terms", [4]],
    ]);
  });
});

describe("S251 A1 case 2: a term with no call target never identifies a Transfer on recipient and amount alone", () => {
  const usdc = { token: USDC, to: X, amount: 100n };
  const dai = { token: DAI, to: X, amount: 100n };

  it("ExactCalldata transfer(X, 100): a Transfer of another token is possible, not identified", () => {
    expect(transferMatch([exactCalldata(X, 100n)], dai)).toBe("possible");
  });

  it("ExactCalldata alone does not fix the token either way: a USDC Transfer is possible too", () => {
    expect(transferMatch([exactCalldata(X, 100n)], usdc)).toBe("possible");
  });

  it("AllowedTargets of exactly that token fixes it: identified; of another token: excluded; of two targets: possible", () => {
    expect(transferMatch([allowedTargets([USDC]), exactCalldata(X, 100n)], usdc)).toBe("identified");
    expect(transferMatch([exactCalldata(X, 100n), allowedTargets([USDC])], usdc)).toBe("identified");
    expect(transferMatch([allowedTargets([USDC]), exactCalldata(X, 100n)], dai)).toBe("excluded");
    expect(transferMatch([allowedTargets([USDC, DAI]), exactCalldata(X, 100n)], usdc)).toBe("possible");
  });

  it("ExactCalldataBatch checks calldata only (its listed targets are not enforced): a Transfer of another token is possible", () => {
    expect(transferMatch([exactCalldataBatch([{ target: USDC, to: X, amount: 100n }])], dai)).toBe("possible");
  });

  it("recipient or amount off still rules it out", () => {
    expect(transferMatch([exactCalldata(X, 100n)], { token: USDC, to: Y, amount: 100n })).toBe("excluded");
    expect(transferMatch([exactCalldata(X, 100n)], { token: USDC, to: X, amount: 99n })).toBe("excluded");
  });

  it("in a batch: R1 ExactCalldata(X, 100) and R2 with no transfer term, one DAI Transfer to X of 100: ambiguous, R1 and R2 listed", () => {
    const logs = [transfer(1, DAI, A, X, 100n), rd(2, A, C, delegation(A, C, [exactCalldata(X, 100n)])), rd(3, A, C, delegation(A, C, [timestamp()]))];
    expect(assigned(logs, 2)).toEqual([[1, null, "ambiguous", [2, 3]]]);
  });
});
