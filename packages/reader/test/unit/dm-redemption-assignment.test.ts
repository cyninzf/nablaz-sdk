// S251 (A1): each Transfer of a DelegationManager batch is stored against the redemption its decoded terms identify.
// Runs the real RedeemedDelegation handler (src/external.ts) over recorded Arbitrum One receipts
// (test/fixtures/s251-dm-redemption-receipts.json) and asserts the stored payment rows.

import { beforeAll, describe, expect, it, vi } from "vitest";
import type { Hex } from "viem";
import { handlers, memoryDb, ponder } from "./handler-harness";
import { REDEEMED_DELEGATION_TOPIC, decodeRedeemedDelegation, delegationHash, type ReceiptLogLike } from "../../src/delegation";
import * as schema from "../../ponder.schema";
import fx from "../fixtures/s251-dm-redemption-receipts.json" with { type: "json" };

vi.mock("ponder:registry", () => ({ ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema"));

type Fx = { chainId: number; blockNumber: string | number; logs: ReceiptLogLike[] };
const receipts = fx.receipts as unknown as Record<string, Fx>;

/** Every RedeemedDelegation in the tx through the handler, in log order; the rows stored. */
async function index(txHash: string) {
  const r = receipts[txHash]!;
  const { db, rows } = memoryDb();
  const context = { chain: { id: r.chainId }, client: { getTransactionReceipt: async () => ({ logs: r.logs }) }, db };
  const run = handlers.get("DelegationManager:RedeemedDelegation")!;
  for (const l of r.logs.filter((x) => x.topics[0] === REDEEMED_DELEGATION_TOPIC)) {
    const args = decodeRedeemedDelegation(l);
    await run({ event: { args, log: l, block: { number: BigInt(r.blockNumber), timestamp: 1_700_000_000n }, transaction: { hash: txHash as Hex } }, context });
  }
  return { payments: rows(schema.externalPayments), redemptions: rows(schema.externalRedemptions) };
}
const hashAt = (txHash: string, logIndex: number) => delegationHash(decodeRedeemedDelegation(receipts[txHash]!.logs.find((l) => l.logIndex === logIndex)!).delegation).toLowerCase();

const TWO_IN_ONE = "0x75b167e4ce66a4016256f81e70d71c31c4842d18a554b236ffde98974b8de894";

beforeAll(async () => {
  await import("../../src/external");
});

describe("S251 A1: a batch's Transfers go to the redemption their terms identify", () => {
  it("0x75b167e4…: RedeemedDelegation 5 and 6 share one window; Transfer 2 is log 5's delegation, Transfer 4 is log 6's", async () => {
    const { payments } = await index(TWO_IN_ONE);
    const byTransfer = Object.fromEntries(payments.map((p) => [p.logIndex, { permissionId: String(p.permissionId).toLowerCase(), redemptionLogIndex: p.redemptionLogIndex }]));
    expect(byTransfer).toEqual({
      2: { permissionId: hashAt(TWO_IN_ONE, 5), redemptionLogIndex: 5 },
      4: { permissionId: hashAt(TWO_IN_ONE, 6), redemptionLogIndex: 6 },
    });
  });

  it("each redemption of that batch says it had a Transfer", async () => {
    const { redemptions } = await index(TWO_IN_ONE);
    expect(Object.fromEntries(redemptions.map((r) => [r.logIndex, r.hadTransfer]))).toEqual({ 5: true, 6: true });
  });

  it("the other recorded receipts keep their assignment (one redemption per window)", async () => {
    const one = await index("0x0101a20ddacb9612668044c72245fdd59892cee2fd12ec0a218ad74f3d8b6612");
    expect(one.payments.map((p) => [p.logIndex, p.redemptionLogIndex]).sort()).toEqual([[6, 8], [9, 10]]);
    const after = await index("0xf43b6dae76386f7b673e1041064c2841180c0c251dd9a99ae58aecca1b4ac711");
    expect(after.payments).toEqual([]);
  });
});
