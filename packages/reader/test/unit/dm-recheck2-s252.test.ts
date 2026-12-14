// PR #65 second outside re-check at 39de61f (CTO rulings R12-R15; every change may only lower a result): the shape of
// each open item, through the real assignment (src/delegation.ts assignBatchTransfers). USDC stands for a token on the
// verified-standard list (STANDARD).

import { describe, expect, it } from "vitest";
import { pad, type Address, type Hex } from "viem";
import { AUTHORIZATION_USED_TOPIC } from "../../src/derive";
import * as D from "../../src/delegation";
import { type ReceiptLogLike } from "../../src/delegation";
import { POSSIBLY_MOVED, TRANSFER_NOT_ESTABLISHED, TRANSFER_NOT_THIS_REDEMPTION, paymentFacts, possiblePayment, redemptionFacts } from "../../src/api/read";
import { bannedHits } from "../../lib/wording";
import { A, C, DM, STANDARD, USDC, X, assigned, delegation, exactExecution, periodTransfer, rd, transfer } from "./dm-builders";

const topicOf = (a: Address) => pad(a.toLowerCase() as Hex, { size: 32 });
/** USDC's AuthorizationUsed(authorizer, nonce): an EIP-3009 transferWithAuthorization or receiveWithAuthorization. */
const authorizationUsed = (logIndex: number, token: Address, authorizer: Address): ReceiptLogLike => ({
  address: token,
  topics: [AUTHORIZATION_USED_TOPIC, topicOf(authorizer), `0x${"0".repeat(63)}1`],
  data: "0x",
  logIndex,
});

describe("R12 (EIP-3009): a Transfer derive.ts pairTransfer pairs with an AuthorizationUsed is never an exact transfer's terms", () => {
  // The root's signed authorization moved it (anyone may submit one), not the redemption's ExactExecution call, even
  // when that call names the same (token, to, amount).
  it("AuthorizationUsed(A) then Transfer A->X 100, redemption pinned to USDC.transfer(X, 100): possible @3, not terms", () => {
    const logs = [authorizationUsed(1, USDC, A), transfer(2, USDC, A, X, 100n), rd(3, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))];
    expect(assigned(logs, 3)).toEqual([[2, 3, "possible", [3]]]);
  });
  it("it still counts in the capacity check: beside an unpaired Transfer A->X 100, the one listed call cannot explain both: both ambiguous", () => {
    const logs = [
      authorizationUsed(1, USDC, A),
      transfer(2, USDC, A, X, 100n),
      transfer(3, USDC, A, X, 100n),
      rd(4, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)])),
    ];
    expect(assigned(logs, 4)).toEqual([
      [2, null, "ambiguous", [4]],
      [3, null, "ambiguous", [4]],
    ]);
  });
  it("control: an AuthorizationUsed of another authorizer pairs nothing of A's: terms @3", () => {
    const logs = [authorizationUsed(1, USDC, X), transfer(2, USDC, A, X, 100n), rd(3, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))];
    expect(assigned(logs, 3)).toEqual([[2, 3, "terms", [3]]]);
  });
});

describe("R14 (self-transfer): a Transfer with from == to keeps its row and never sets hadTransfer", () => {
  it("Transfer A->A 100, redemption pinned to USDC.transfer(A, 100): kept, possible @2, not terms", () => {
    const logs = [transfer(1, USDC, A, A, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, A, 100n)]))];
    expect(assigned(logs, 2)).toEqual([[1, 2, "possible", [2]]]);
  });
  it("control: Transfer A->X 100 under the same shape pinned to X: terms @2", () => {
    const logs = [transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))];
    expect(assigned(logs, 2)).toEqual([[1, 2, "terms", [2]]]);
  });
});

/** A token off the verified-standard list. */
const OFF: Address = "0x000000000000000000000000000000000000f004";
/** assignBatchTransfers with the tests' list: [Transfer log, assignment, why its exact match is unproven]. */
const basis = (logs: ReceiptLogLike[], at: number) =>
  D.assignBatchTransfers(logs, DM, at, undefined, undefined, { standard: STANDARD })
    .assignments.map((a) => [a.transfer.logIndex, a.assignment, (a as { unprovenBasis?: string | null }).unprovenBasis ?? null] as const);
const payment = (assignment: string, unprovenBasis: string | null, amount = 100n) => ({
  chainId: 42161, blockNumber: 1n, txHash: "0x01", logIndex: 1, reproduce: "", source: "delegation_manager", payer: A, payee: X, token: USDC, amount,
  permissionId: null, redemptionTx: "0x01", redemptionLogIndex: 2, assignment, candidateRedemptions: [2], unprovenBasis,
});
const redemption = (hadTransfer: boolean, possiblyMoved: boolean, windowTransfers: number, unflaggedTransfers = 0) => ({
  chainId: 42161, blockNumber: 1n, txHash: "0x01", logIndex: 2, reproduce: "", rootDelegator: A, redeemer: C, delegate: C, delegator: A,
  authority: D.ROOT_AUTHORITY, hop: "root", delegationHash: "0x02", enforcers: [], shape: "b", label: "(b)", hadTransfer, possiblyMoved, windowTransfers, unflaggedTransfers,
});
/** The redemption row src/external.ts writes for the redemption at `at`, from the real assignment. */
const rowFor = (logs: ReceiptLogLike[], at: number) => {
  const all = D.assignBatchTransfers(logs, DM, at, undefined, undefined, { standard: STANDARD }).assignments;
  const bySender = all.filter((a) => a.transfer.from.toLowerCase() === A.toLowerCase());
  const mine = bySender.filter((a) => a.redemptionLogIndex === at);
  const f = D.redemptionFlags(mine);
  return redemption(f.hadTransfer, f.possiblyMoved, bySender.length, mine.filter((a) => a.noMovementFlag).length);
};
const lineOf = (row: ReturnType<typeof redemption>) => (redemptionFacts([row] as any)[0]!.terms as { payment: string }).payment;
const permissionLine = (row: ReturnType<typeof payment>) => (paymentFacts([row] as any, new Map())[0]!.terms as { permission: string }).permission;

describe("R15 (wording and zero): an exact match on an unverified token or a zero amount is unproven attribution, not terms that do not name it", () => {
  it("the assignment says why an exact match is unproven: an unlisted token, a zero amount (R9), an EIP-3009 pairing (R12), a self-transfer (R14)", () => {
    expect(basis([transfer(1, OFF, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(OFF, X, 100n)]))], 2)).toEqual([[1, "possible", "unverified-token"]]);
    expect(basis([transfer(1, USDC, A, X, 0n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 0n)]))], 2)).toEqual([[1, "possible", "zero-amount"]]);
    expect(basis([authorizationUsed(0, USDC, A), transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))], 2)).toEqual([[1, "possible", "eip3009"]]);
    expect(basis([transfer(1, USDC, A, A, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, A, 100n)]))], 2)).toEqual([[1, "possible", "self-transfer"]]);
  });
  it("control: terms that do not name the Transfer (a period cap only) leave no basis; terms leave none", () => {
    expect(basis([transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [periodTransfer(USDC, 500n)]))], 2)).toEqual([[1, "possible", null]]);
    expect(basis([transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))], 2)).toEqual([[1, "terms", null]]);
  });
  it("the payment's permission line says attribution is unproven, and never that the terms do not name it", () => {
    for (const b of ["unverified-token", "zero-amount", "eip3009", "self-transfer"]) {
      const line = permissionLine(payment("possible", b, b === "zero-amount" ? 0n : 100n));
      expect(line).toMatch(/attribution is unproven/);
      expect(line).not.toMatch(/do not name/);
      expect(bannedHits(line)).toEqual([]);
    }
    expect(permissionLine(payment("possible", null))).toBe(possiblePayment(2));
    expect(possiblePayment(2)).toMatch(/do not name it/);
  });
  it("the redemption line for a possible Transfer never says its terms do not name it", () => {
    expect(POSSIBLY_MOVED).not.toMatch(/do not name/);
    expect(POSSIBLY_MOVED).toMatch(/unproven/);
  });
  it("a zero amount never sets possiblyMoved; a non-zero possible still does; terms set hadTransfer", () => {
    const one = (logs: ReceiptLogLike[]) => D.redemptionFlags(D.assignBatchTransfers(logs, DM, 2, undefined, undefined, { standard: STANDARD }).assignments.filter((a) => a.redemptionLogIndex === 2));
    expect(one([transfer(1, USDC, A, X, 0n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 0n)]))])).toEqual({ hadTransfer: false, possiblyMoved: false });
    expect(one([transfer(1, OFF, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(OFF, X, 100n)]))])).toEqual({ hadTransfer: false, possiblyMoved: true });
    expect(one([transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))])).toEqual({ hadTransfer: true, possiblyMoved: false });
  });
  // S254 relay 5, item 5.
  it("R12 and R14 rows (Transfers in the window, neither flag) read exactly 'do not establish that this redemption moved tokens'; never TRANSFER_NOT_THIS_REDEMPTION", () => {
    expect(TRANSFER_NOT_ESTABLISHED).toBe("the delegator's ERC-20 Transfers in this redemption's executions do not establish that this redemption moved tokens; see the delegation_payment facts in this tx");
    const r12 = rowFor([authorizationUsed(0, USDC, A), transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)]))], 2);
    const r14 = rowFor([transfer(1, USDC, A, A, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, A, 100n)]))], 2);
    for (const [why, row] of [["R12", r12], ["R14", r14]] as const) {
      expect([row.hadTransfer, row.possiblyMoved, row.windowTransfers, row.unflaggedTransfers], why).toEqual([false, false, 1, 1]);
      expect(lineOf(row), why).toBe(TRANSFER_NOT_ESTABLISHED);
    }
    // The rows the old sentence describes keep it: a zero amount stored against this redemption, and a Transfer
    // assigned to another redemption of the batch.
    const zero = rowFor([transfer(1, USDC, A, X, 0n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 0n)]))], 2);
    expect(lineOf(zero)).toBe(TRANSFER_NOT_THIS_REDEMPTION);
    const other = rowFor([transfer(1, USDC, A, X, 100n), rd(2, A, C, delegation(A, C, [exactExecution(USDC, X, 100n)])), rd(3, A, C, delegation(A, C, [exactExecution(USDC, C, 5n)]))], 3);
    expect([other.windowTransfers, other.unflaggedTransfers]).toEqual([1, 0]);
    expect(lineOf(other)).toBe(TRANSFER_NOT_THIS_REDEMPTION);
    expect(bannedHits(TRANSFER_NOT_ESTABLISHED + TRANSFER_NOT_THIS_REDEMPTION)).toEqual([]);
  });

  it("a redemption whose only Transfer is a zero-amount one stored against it does not say it went to another redemption", () => {
    const line = (redemptionFacts([redemption(false, false, 1)] as any)[0]!.terms as { payment: string }).payment;
    expect(line).toBe(TRANSFER_NOT_THIS_REDEMPTION);
    expect(line).toMatch(/zero amount/);
  });
});
