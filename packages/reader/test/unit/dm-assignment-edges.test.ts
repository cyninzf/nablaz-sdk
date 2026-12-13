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
  delegationHash,
  transferMatch,
  type Caveat,
  type Delegation,
  type ReceiptLogLike,
} from "../../src/delegation";
import redelegation from "../fixtures/s251-dm-redelegation-receipt.json" with { type: "json" };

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
const ERC20_PERIOD_TRANSFER: Address = "0x474e3Ae7E169e940607cC624Da8A15Eb120139aB";
const ERC20_STREAMING: Address = "0x56c97aE02f233B29fa03502Ecc0457266d9be00e";
const MULTI_TOKEN_PERIOD: Address = "0xFB2f1a9BD76d3701B730E5d69C3219D42D80eBb7";
export const ROUTER: Address = "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE";
const NATIVE: Address = "0x0000000000000000000000000000000000000000";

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
const u = (n: bigint) => numberToHex(n, { size: 32 });
export const periodTransfer = (token: Address, periodAmount: bigint) => cav(ERC20_PERIOD_TRANSFER, concat([token, u(periodAmount), u(86_400n), u(1n)]));
export const streaming = (token: Address, maxAmount: bigint) => cav(ERC20_STREAMING, concat([token, u(0n), u(maxAmount), u(1n), u(1n)]));
export const multiTokenPeriod = (entries: [Address, bigint][]) => cav(MULTI_TOKEN_PERIOD, concat(entries.flatMap(([t, a]) => [t, u(a), u(86_400n), u(1n)])));
/** One call that is not an ERC-20 transfer: a router call with arbitrary calldata. */
export const exactExecutionCall = (target: Address, callData: Hex) => cav(EXACT_EXECUTION, concat([target, u(0n), callData]));
export const exactExecutionBatchCalls = (xs: { target: Address; callData: Hex }[]) =>
  cav(EXACT_EXECUTION_BATCH, encodeAbiParameters(parseAbiParameters("(address target, uint256 value, bytes callData)[]"), [xs.map((x) => ({ target: x.target, value: 0n, callData: x.callData }))]));
const SWAP: Hex = "0x4630a0d8000000000000000000000000000000000000000000000000000000000000002a";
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
    // R3 (S251 A1 exclusion rules): R2's cap (1,000) does not rule these out, so two chains are open: ambiguous.
    expect(assigned(two, 3)).toEqual([
      [1, null, "ambiguous", [3, 4]],
      [2, null, "ambiguous", [3, 4]],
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

  it("with R2 ruled out by its cap (50), the batch term explains two such Transfers by its terms, not three", () => {
    const twice = [
      { target: USDC, to: X, amount: 100n },
      { target: USDC, to: X, amount: 100n },
    ];
    const r2 = () => rd(4, A, C, delegation(A, C, [transferAmount(USDC, 50n)]));
    const two = [transfer(1, USDC, A, X, 100n), transfer(2, USDC, A, X, 100n), rd(3, A, C, delegation(A, C, [exactExecutionBatch(twice)])), r2()];
    expect(assigned(two, 3)).toEqual([
      [1, 3, "terms", [3]],
      [2, 3, "terms", [3]],
    ]);
    const three = [transfer(0, USDC, A, X, 100n), ...two.slice(0, 2), rd(3, A, C, delegation(A, C, [exactExecutionBatch(twice)])), r2()];
    expect(assigned(three, 3)).toEqual([
      [0, null, "ambiguous", [3]],
      [1, null, "ambiguous", [3]],
      [2, null, "ambiguous", [3]],
    ]);
  });

  it("control: R1's term fits Transfer 1 but R2 is open too (ambiguous); R1's term rules Transfer 2 out, so R2 alone is left, without a fit (possible)", () => {
    const logs = [
      transfer(1, USDC, A, X, 100n),
      transfer(2, USDC, A, Y, 50n),
      rd(3, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)])),
      rd(4, A, C, delegation(A, C, [transferAmount(USDC, 1_000n)])),
    ];
    expect(assigned(logs, 3)).toEqual([
      [1, null, "ambiguous", [3, 4]],
      [2, 4, "possible", [4]],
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

  it("AllowedTargets of exactly that token fixes it: identified; pinned to another token, or two targets: possible", () => {
    expect(transferMatch([allowedTargets([USDC]), exactCalldata(X, 100n)], usdc)).toBe("identified");
    expect(transferMatch([exactCalldata(X, 100n), allowedTargets([USDC])], usdc)).toBe("identified");
    // S252 (protocol-side table row 15; CTO): only an AllowedTargets of exactly the Transfer's token fixes the target.
    // Pinned to USDC, the call cannot be shown not to move DAI (a lookalike can): possible, no longer excluded.
    expect(transferMatch([allowedTargets([USDC]), exactCalldata(X, 100n)], dai)).toBe("possible");
    expect(transferMatch([allowedTargets([USDC, DAI]), exactCalldata(X, 100n)], usdc)).toBe("possible");
  });

  it("ExactCalldataBatch checks calldata only (its listed targets are not enforced): a Transfer of another token is possible", () => {
    expect(transferMatch([exactCalldataBatch([{ target: USDC, to: X, amount: 100n }])], dai)).toBe("possible");
  });

  it("S252: ExactCalldata alone rules nothing out, recipient or amount off included (its target is not fixed)", () => {
    expect(transferMatch([exactCalldata(X, 100n)], { token: USDC, to: Y, amount: 100n })).toBe("possible");
    expect(transferMatch([exactCalldata(X, 100n)], { token: USDC, to: X, amount: 99n })).toBe("possible");
  });

  it("S252: with an AllowedTargets of exactly the Transfer's token, recipient or amount off still rules it out", () => {
    expect(transferMatch([allowedTargets([USDC]), exactCalldata(X, 100n)], { token: USDC, to: Y, amount: 100n })).toBe("excluded");
    expect(transferMatch([allowedTargets([USDC]), exactCalldata(X, 100n)], { token: USDC, to: X, amount: 99n })).toBe("excluded");
  });

  it("in a batch: R1 ExactCalldata(X, 100) and R2 with no transfer term, one DAI Transfer to X of 100: ambiguous, R1 and R2 listed", () => {
    const logs = [transfer(1, DAI, A, X, 100n), rd(2, A, C, delegation(A, C, [exactCalldata(X, 100n)])), rd(3, A, C, delegation(A, C, [timestamp()]))];
    expect(assigned(logs, 2)).toEqual([[1, null, "ambiguous", [2, 3]]]);
  });
});

// DelegationManager v1.3.0 (vendor bfbdf979 src/DelegationManager.sol): a redeemed chain is passed leaf first
// (delegations_[0] is the redeemer's own delegation, the last is the root, authority ROOT_AUTHORITY). The execution
// runs from the ROOT delegator's account (`delegations_[length - 1].delegator).executeFromExecutor`, :252-253), and
// every link's caveats hook that one execution (beforeHook/afterHook loop over every delegation, :235-271). After all
// executions it emits one RedeemedDelegation per link, leaf first, each with topic1 = the root delegator, topic2 =
// msg.sender (the redeemer) and data = that link's delegation (:296-302). Base tx 0xc2f54ca5… (block 68,843,321,
// test/fixtures/s251-dm-redelegation-receipt.json) shows it: two three-link chains, RedeemedDelegation 51-53 and
// 54-56, leaf first, all with topic1 0x4a0C…3532, and the only Transfers from a delegator (40, 42) are 0x4a0C's.
describe("S251 A1 case 3: a redelegated chain pays from its root delegator and is judged on every link's caveats", () => {
  // Chain 1: A -> B (root link, a USDC cap), B -> C (leaf link, ExactExecution naming (USDC, X, 100)).
  // Chain 2: A -> C (root only, a USDC cap). Logs: Transfers, then chain 1 leaf first, then chain 2.
  const root1 = delegation(A, B, [transferAmount(USDC, 1_000n)]);
  const leaf1 = delegation(B, C, [exactExecution(USDC, X, 100n)], delegationHash(root1));
  const chain2 = delegation(A, C, [transferAmount(USDC, 1_000n)]);
  const logs = [
    transfer(1, USDC, A, X, 100n),
    transfer(2, USDC, A, Y, 50n),
    transfer(3, USDC, B, Z, 7n),
    rd(4, A, C, leaf1),
    rd(5, A, C, root1),
    rd(6, A, C, chain2),
  ];

  it("the leaf link's term fits Transfer 1, but chain 2 is open too (ambiguous); it rules Transfer 2 out of chain 1, leaving chain 2 without a fit (possible)", () => {
    expect(assigned(logs, 4)).toEqual([
      [1, null, "ambiguous", [5, 6]],
      [2, 6, "possible", [6]],
    ]);
  });

  it("with chain 2 ruled out by its cap (50), the leaf link's exact-call term identifies Transfer 1 for chain 1, stored against its root link (5)", () => {
    const capped = delegation(A, C, [transferAmount(USDC, 50n)]);
    const l = [transfer(1, USDC, A, X, 100n), rd(4, A, C, leaf1), rd(5, A, C, root1), rd(6, A, C, capped)];
    expect(assigned(l, 4)).toEqual([[1, 5, "terms", [5]]]);
  });

  it("an intermediate delegator (B) executes nothing: its Transfer is no redemption's payment, and no link but the root is a candidate", () => {
    const { assignments } = assignBatchTransfers(logs, DM, 4);
    expect(assignments.map((a) => a.transfer.from.toLowerCase())).not.toContain(B.toLowerCase());
    expect(assignments.flatMap((a) => [a.redemptionLogIndex, ...a.candidates])).not.toContain(4);
  });

  it("every handler of the batch computes the same assignment", () => {
    expect(assigned(logs, 5)).toEqual(assigned(logs, 4));
    expect(assigned(logs, 6)).toEqual(assigned(logs, 4));
  });

  it("Base 0xc2f54ca5…: only the root delegator's Transfers (40, 42) are payments, and only the root links (53, 56) are candidates", () => {
    const r = Object.values(redelegation.receipts)[0]! as unknown as { logs: ReceiptLogLike[] };
    for (const at of [51, 52, 53, 54, 55, 56]) {
      const { assignments } = assignBatchTransfers(r.logs, DM, at);
      expect(assignments.map((a) => [a.transfer.logIndex, a.transfer.from])).toEqual([
        [40, "0x4a0C5B7c1262d5D76B26235F7D96E86C24de3532"],
        [42, "0x4a0C5B7c1262d5D76B26235F7D96E86C24de3532"],
      ]);
      for (const a of assignments) for (const l of [a.redemptionLogIndex, ...a.candidates]) if (l !== null) expect([53, 56]).toContain(l);
    }
  });

  // S251 A1 exclusion rules on the same receipt. Chain 1 (root link 53) is ERC20PeriodTransfer USDC, 250,000 a period:
  // its one call is USDC.transfer of at most 250,000, so it cannot have made Transfer 42 (14,890,524): excluded (R2).
  // Chain 2 (root link 56) is AllowedTargets [LI.FI diamond], ValueLte 0 and an enforcer not in the table: a call to the
  // router can pull USDC by transferFrom, so nothing rules a Transfer out (R1), and nothing names one (no exact-call
  // term). Transfer 42: chain 2 alone is left, without a positive fit: "possible", no permission (R3). Transfer 40
  // (10,000 USDC to the redeemer) fits chain 1's cap and is not ruled out of chain 2: two chains open, ambiguous (R3).
  const base = () => Object.values(redelegation.receipts)[0]! as unknown as { logs: ReceiptLogLike[] };
  it("Base 0xc2f54ca5…: Transfer 42 is not credited to chain 1 (53): chain 1's period cap rules it out, chain 2 (56) is left without a fit: possible", () => {
    expect(assigned(base().logs, 51).find((a) => a[0] === 42)).toEqual([42, 56, "possible", [56]]);
  });
  it("Base 0xc2f54ca5…: Transfer 40 fits chain 1 and is not ruled out of chain 2: ambiguous, 53 and 56 listed", () => {
    expect(assigned(base().logs, 51).find((a) => a[0] === 40)).toEqual([40, null, "ambiguous", [53, 56]]);
  });
});

describe("S251 A1 exclusion rules R1: a call that is not an ERC-20 transfer on the token rules nothing out", () => {
  const usdc = { token: USDC, to: X, amount: 100n };
  it("AllowedTargets naming another target (a router) does not exclude a USDC Transfer", () => {
    expect(transferMatch([allowedTargets([ROUTER])], usdc)).toBe("possible");
  });
  it("an ExactExecution whose call is not an ERC-20 transfer does not exclude it", () => {
    expect(transferMatch([exactExecutionCall(ROUTER, SWAP)], usdc)).toBe("possible");
  });
  it("an exact-call batch with a router call among its transfers does not exclude a Transfer none of its transfers names", () => {
    expect(transferMatch([exactExecutionBatchCalls([{ target: USDC, callData: transferCall(Y, 5n) }, { target: ROUTER, callData: SWAP }])], usdc)).toBe("possible");
  });
  it("an exact-call term whose call IS an ERC-20 transfer still rules out what it does not name", () => {
    expect(transferMatch([exactExecution(USDC, Y, 100n)], usdc)).toBe("excluded");
    expect(transferMatch([exactExecutionBatchCalls([{ target: USDC, callData: transferCall(Y, 5n) }])], usdc)).toBe("excluded");
  });
});

describe("S251 A1 exclusion rules R2: a chain is excluded only when its caveats provably prevent the Transfer", () => {
  it("a period-transfer cap below the amount excludes; at the amount it does not", () => {
    expect(transferMatch([periodTransfer(USDC, 250n)], { token: USDC, to: X, amount: 251n })).toBe("excluded");
    expect(transferMatch([periodTransfer(USDC, 250n)], { token: USDC, to: X, amount: 250n })).toBe("possible");
  });
  it("ERC20TransferAmount and ERC20Streaming caps below the amount exclude", () => {
    expect(transferMatch([transferAmount(USDC, 99n)], { token: USDC, to: X, amount: 100n })).toBe("excluded");
    expect(transferMatch([streaming(USDC, 99n)], { token: USDC, to: X, amount: 100n })).toBe("excluded");
  });
  it("MultiTokenPeriod excludes another token or an amount above the token's cap, and nothing when it allows a native send", () => {
    expect(transferMatch([multiTokenPeriod([[USDC, 100n]])], { token: DAI, to: X, amount: 1n })).toBe("excluded");
    expect(transferMatch([multiTokenPeriod([[USDC, 100n]])], { token: USDC, to: X, amount: 101n })).toBe("excluded");
    expect(transferMatch([multiTokenPeriod([[USDC, 100n], [NATIVE, 1n]])], { token: DAI, to: X, amount: 1n })).toBe("possible");
  });
  it("a cap on any link of the chain excludes it (the leaf's cap, the root uncapped)", () => {
    const root = delegation(A, B, [timestamp()]);
    const leaf = delegation(B, C, [periodTransfer(USDC, 250n)], delegationHash(root));
    const other = delegation(A, C, [timestamp()]);
    const logs = [transfer(1, USDC, A, X, 1_000n), rd(2, A, C, leaf), rd(3, A, C, root), rd(4, A, C, other)];
    expect(assigned(logs, 2)).toEqual([[1, 4, "possible", [4]]]);
  });
});

describe("S251 A1 exclusion rules R3: terms only for the one open chain that positively fits", () => {
  it("two chains open: ambiguous, both listed, even when one of them names the Transfer", () => {
    const logs = [transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)])), rd(3, A, C, delegation(A, C, [allowedTargets([ROUTER])]))];
    expect(assigned(logs, 2)).toEqual([[1, null, "ambiguous", [2, 3]]]);
  });
  it("one chain open without a positive fit: possible (also the sender's only chain, formerly only-redemption)", () => {
    const capped = [transfer(1, USDC, A, X, 1_000n), rd(2, A, C, delegation(A, C, [periodTransfer(USDC, 250n)])), rd(3, A, C, delegation(A, C, [allowedTargets([ROUTER])]))];
    expect(assigned(capped, 2)).toEqual([[1, 3, "possible", [3]]]);
    const only = [transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [timestamp()]))];
    expect(assigned(only, 2)).toEqual([[1, 2, "possible", [2]]]);
  });
  it("one chain open that names the Transfer: terms", () => {
    const logs = [transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)])), rd(3, A, C, delegation(A, C, [periodTransfer(USDC, 50n)]))];
    expect(assigned(logs, 2)).toEqual([[1, 2, "terms", [2]]]);
  });
});

// S252, against the protocol-side table (nablaz-protocol #393 at daa29837,
// docs/recon/permission-sources-what-they-establish.md §1.4; MetaMask Delegation Framework v1.3.0 bfbdf979).
describe("S252 R2 against the protocol-side table: ExactCalldata and ExactCalldataBatch prove nothing on their own", () => {
  it("the fork's lookalike: transfer(payee, 1.00) bytes under ExactCalldata; a 5.00 Transfer to the payee is possible, not excluded", () => {
    expect(transferMatch([exactCalldata(X, 1_000_000n)], { token: USDC, to: X, amount: 5_000_000n })).toBe("possible");
  });
  it("ExactCalldataBatch whose every calldata is a transfer naming something else: possible, not excluded (row 14: targets never compared)", () => {
    expect(transferMatch([exactCalldataBatch([{ target: USDC, to: Y, amount: 5n }])], { token: USDC, to: X, amount: 100n })).toBe("possible");
  });
  it("in a batch: R1 ExactCalldata(Y, 5), R2 a USDC period cap of 50, Transfer 100 USDC to X: R1 is no longer ruled out, but not credited", () => {
    // R1 stays a candidate (its bytes may have gone to a lookalike). The case 1 capacity check, which can only lower an
    // assignment, still finds no listed transfer of R1's that explains it, so it is ambiguous with R1 alone listed.
    const logs = [transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactCalldata(Y, 5n)])), rd(3, A, C, delegation(A, C, [periodTransfer(USDC, 50n)]))];
    expect(assigned(logs, 2)).toEqual([[1, null, "ambiguous", [2]]]);
  });
  it("MultiTokenPeriod bounds by the sum of the token's entries (table row 21): 120 under 100 + 50 is possible, 151 is excluded", () => {
    expect(transferMatch([multiTokenPeriod([[USDC, 100n], [USDC, 50n]])], { token: USDC, to: X, amount: 120n })).toBe("possible");
    expect(transferMatch([multiTokenPeriod([[USDC, 100n], [USDC, 50n]])], { token: USDC, to: X, amount: 151n })).toBe("excluded");
  });
});

describe("S252 batch window: when the logs cannot place a Transfer in one call, nothing is credited", () => {
  const R2: Address = "0x00000000000000000000000000000000000000d4";
  const L: Address = "0x00000000000000000000000000000000000000e5";
  it("a nested redemption that splits the events into two runs: every Transfer ambiguous, the sender's chains in the tx listed, none dropped", () => {
    // Outer: L redeems R's delegation; R's execution sends T1, then calls the DM to redeem R2's delegation (inner:
    // T2 from R2, its event at 3), then sends T4; the outer event comes last, at 5 (table §1.4 B, nestedRedeem_interleaves).
    const logs = [
      transfer(1, USDC, A, X, 100n),
      transfer(2, USDC, R2, Y, 3n),
      rd(3, R2, A, delegation(R2, A, [exactExecution(USDC, Y, 3n)])),
      transfer(4, USDC, A, Z, 7n),
      rd(5, A, L, delegation(A, L, [timestamp()])),
    ];
    for (const at of [3, 5])
      expect(assigned(logs, at)).toEqual([
        [1, null, "ambiguous", [5]],
        [2, null, "ambiguous", [3]],
        [4, null, "ambiguous", [5]],
      ]);
  });
  it("the fork's exact shape (inner events adjacent to the outer's) is one run: read as one call, each chain judged on its own caveats", () => {
    const logs = [transfer(1, USDC, R2, Y, 3n), rd(2, R2, A, delegation(R2, A, [])), rd(3, A, L, delegation(A, L, []))];
    expect(assigned(logs, 2)).toEqual([[1, 2, "possible", [2]]]);
  });
  it("a run whose redeemer is the root delegator: a self-authorized batch in the same call runs on the root unhooked, so ambiguous, never terms", () => {
    const logs = [transfer(1, USDC, A, X, 100n), rd(2, A, A, delegation(A, A, [exactExecution(USDC, X, 100n)]))];
    expect(assigned(logs, 2)).toEqual([[1, null, "ambiguous", [2]]]);
  });
});
