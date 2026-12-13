// PR #65 second outside re-check at 39de61f (CTO rulings R12-R15; every change may only lower a result): the shape of
// each open item, through the real assignment (src/delegation.ts assignBatchTransfers). USDC stands for a token on the
// verified-standard list (STANDARD).

import { describe, expect, it } from "vitest";
import { pad, type Address, type Hex } from "viem";
import { AUTHORIZATION_USED_TOPIC } from "../../src/derive";
import { type ReceiptLogLike } from "../../src/delegation";
import { A, C, USDC, X, assigned, delegation, exactExecution, rd, transfer } from "./dm-builders";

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
