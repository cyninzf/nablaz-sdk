// S251: a DelegationManager redemption's Transfers are the ones inside its own batch's executions. Real Arbitrum One
// receipts (test/fixtures/s251-dm-redemption-receipts.json): each batch's executions log before that batch's
// RedeemedDelegation events, so a Transfer belongs to the redemption whose batch follows it.
import type { Address } from "viem";
import { describe, expect, it } from "vitest";
import { REDEEMED_DELEGATION_TOPIC, decodeRedeemedDelegation, redemptionTransfersFrom, redemptionWindow, type ReceiptLogLike } from "../../src/delegation";
import fx from "../fixtures/s251-dm-redemption-receipts.json" with { type: "json" };

const DM = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3" as Address;
const receipt = (h: string) => (fx.receipts as Record<string, { logs: ReceiptLogLike[] }>)[h]!.logs;
/** For each RedeemedDelegation in the tx: its log index and the log indexes of the Transfers assigned to its hop. */
function assigned(h: string) {
  const logs = receipt(h);
  return logs
    .filter((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC)
    .map((l) => {
      const r = decodeRedeemedDelegation(l);
      return [l.logIndex, redemptionTransfersFrom(logs, DM, l.logIndex, [r.delegation.delegator]).map((t) => t.logIndex)];
    });
}

describe("S251: a redemption's Transfers are its own batch's", () => {
  it("two batches by one delegator in one tx (0x0101a20d…): each redemption gets only the Transfer before it", () => {
    expect(assigned("0x0101a20ddacb9612668044c72245fdd59892cee2fd12ec0a218ad74f3d8b6612")).toEqual([
      [8, [6]],
      [10, [9]],
    ]);
  });

  it("a Transfer after the last redemption (0x095f119b…, Transfer@10) belongs to none", () => {
    const a = assigned("0x095f119b66d188ae891cf081d14628340e58387691841681634d6f1d45c1f892");
    expect(a).toEqual([
      [3, [2]],
      [7, []],
    ]);
  });

  it("one batch, two hops (0x75b167e4…): consecutive RedeemedDelegation events share one window", () => {
    const logs = receipt("0x75b167e4ce66a4016256f81e70d71c31c4842d18a554b236ffde98974b8de894");
    expect(redemptionWindow(logs, DM, 5)).toEqual({ after: -1, before: 5 });
    expect(redemptionWindow(logs, DM, 6)).toEqual({ after: -1, before: 5 });
  });

  it("a Transfer logged after the redemption (0xf43b6dae…, Transfer@6 after RedeemedDelegation@3) is not its payment", () => {
    expect(assigned("0xf43b6dae76386f7b673e1041064c2841180c0c251dd9a99ae58aecca1b4ac711")).toEqual([[3, []]]);
  });
});
