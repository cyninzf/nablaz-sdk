// S251 (A1): each Transfer of a DelegationManager batch is stored against the redemption its decoded terms identify.
// Runs the real RedeemedDelegation handler (src/external.ts) over recorded Arbitrum One receipts
// (test/fixtures/s251-dm-redemption-receipts.json) and asserts the stored payment rows.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { encodeAbiParameters, getAbiItem, keccak256, toHex, type Hex } from "viem";
import { handlers, memoryDb, ponder } from "./handler-harness";
import { DelegationManagerAbi, REDEEMED_DELEGATION_TOPIC, decodeRedeemedDelegation, delegationHash, type ReceiptLogLike } from "../../src/delegation";
import * as schema from "../../ponder.schema";

import { NO_TRANSFER, TRANSFER_NOT_THIS_REDEMPTION, ambiguousPayment, paymentFacts, redemptionFacts } from "../../src/api/read";
import { bannedHits } from "../../lib/wording";
import fx from "../fixtures/s251-dm-redemption-receipts.json" with { type: "json" };
import redelegation from "../fixtures/s251-dm-redelegation-receipt.json" with { type: "json" };
import tokenEvidence from "../fixtures/s252-token-evidence.json" with { type: "json" };
import rootEvidence from "../fixtures/s253-root-evidence.json" with { type: "json" };
import { replaying } from "../../scripts/r11-evidence";
import { resetR11 } from "../../src/verified-root";

vi.mock("ponder:registry", () => ({ ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema"));

type Fx = { chainId: number; blockNumber: string | number; logs: ReceiptLogLike[] };
const receipts = { ...(fx.receipts as unknown as Record<string, Fx>), ...(redelegation.receipts as unknown as Record<string, Fx>) };

/** Every RedeemedDelegation in the tx through the handler, in log order; the rows stored. */
async function index(
  txHash: string,
  logsOf: (logs: ReceiptLogLike[]) => ReceiptLogLike[] = (l) => l,
  txOverrides: { from?: string; client?: Record<string, unknown> } = {},
) {
  const r = { ...receipts[txHash]!, logs: logsOf(receipts[txHash]!.logs) };
  const { db, rows } = memoryDb();
  // S252 R6, R7: the recorded reads (test/fixtures/s252-token-evidence.json): the USDC implementation slot at the
  // receipt's block, that implementation's code, and the tx's sender.
  const ev = tokenEvidence as { txFrom: Record<string, string>; storage: Record<string, string>; code: Record<string, string> };
  // R11 (S253): the root reads recorded by scripts/r11-evidence.ts (test/fixtures/s253-root-evidence.json) answer
  // first; a read they do not hold falls through to the R6/R13 token reads below.
  resetR11();
  const r11 = replaying(r.chainId, (rootEvidence as { reads: Record<string, unknown> }).reads);
  const first = <A,>(f: (a: A) => Promise<unknown>, g: (a: A) => Promise<unknown>) => async (a: A) => {
    try {
      return await f(a);
    } catch (e) {
      if (!String((e as Error).message).startsWith("not recorded")) throw e;
      return g(a);
    }
  };
  const client = {
    getTransactionReceipt: async () => ({ logs: r.logs }),
    getStorageAt: first(r11.getStorageAt as any, async (a: { address: string; slot: string; blockNumber: bigint }) => {
      const v = ev.storage[`${r.chainId}:${a.address.toLowerCase()}:${a.blockNumber}:${a.slot}`];
      if (v === undefined) throw new Error(`no recorded storage for ${a.address} at ${a.blockNumber}`);
      return v;
    }),
    getCode: first(r11.getCode as any, async (a: { address: string }) => {
      const v = ev.code[`${r.chainId}:${a.address.toLowerCase()}`];
      if (v === undefined) throw new Error(`no recorded code for ${a.address}`);
      return v;
    }),
    // R13: USDC's Upgraded logs in the receipt's block: none at any fixture block (eth_getLogs, read 2026-12-13).
    request: first(r11.request as any, async (a: { method: string }) => {
      if (a.method !== "eth_getLogs") throw new Error(`unexpected ${a.method}`);
      return [];
    }),
    ...(txOverrides.client ?? {}),
  };
  const context = { chain: { id: r.chainId }, client, db };
  const run = handlers.get("DelegationManager:RedeemedDelegation")!;
  for (const l of r.logs.filter((x) => x.topics[0] === REDEEMED_DELEGATION_TOPIC)) {
    const args = decodeRedeemedDelegation(l);
    await run({ event: { args, log: l, block: { number: BigInt(r.blockNumber), hash: (rootEvidence as { txs: Record<string, { blockHash?: Hex }> }).txs[txHash]?.blockHash ?? keccak256(toHex(BigInt(r.blockNumber))), timestamp: 1_700_000_000n }, transaction: { hash: txHash as Hex, ...(rootEvidence as { txs: Record<string, object> }).txs[txHash], from: (txOverrides.from ?? (tokenEvidence as { txFrom: Record<string, string> }).txFrom[txHash]) as Hex } }, context });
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

  it("the other recorded receipts: 0x0101a20d (two runs) is ambiguous; 0xf43b6dae has no Transfer in its window", async () => {
    const one = await index("0x0101a20ddacb9612668044c72245fdd59892cee2fd12ec0a218ad74f3d8b6612");
    // S252: 0x0101a20d holds two runs of RedeemedDelegation (8, 10), and its redemption at 8 has the root as redeemer:
    // the logs cannot place either Transfer in one call, so neither is credited (was [[6, 8], [9, 10]]).
    expect(one.payments.map((p) => [p.logIndex, p.redemptionLogIndex, p.assignment]).sort()).toEqual([
      [6, null, "ambiguous"],
      [9, null, "ambiguous"],
    ]);
    const after = await index("0xf43b6dae76386f7b673e1041064c2841180c0c251dd9a99ae58aecca1b4ac711");
    expect(after.payments).toEqual([]);
  });
});

// The same receipt with every RedeemedDelegation's caveats filtered: the batch, its window and its Transfers unchanged.
const RD_DATA = getAbiItem({ abi: DelegationManagerAbi, name: "RedeemedDelegation" }).inputs.filter((i) => !("indexed" in i && i.indexed));
const withCaveats = (keep: (enforcer: string) => boolean) => (logs: ReceiptLogLike[]) =>
  logs.map((l) => {
    if (l.topics[0] !== REDEEMED_DELEGATION_TOPIC) return l;
    const d = decodeRedeemedDelegation(l).delegation;
    return { ...l, data: encodeAbiParameters(RD_DATA, [{ ...d, caveats: d.caveats.filter((c) => keep(c.enforcer)) }]) };
  });
const EXACT_EXECUTION = "0x146713078d39ecc1f5338309c28405ccf85abfbb";

describe("S251 A1: where the evidence does not identify exactly one redemption", () => {
  it("no exact-call term: both Transfers are stored once, ambiguous, with no permission guessed", async () => {
    const { payments, redemptions } = await index(TWO_IN_ONE, withCaveats((e) => e.toLowerCase() !== EXACT_EXECUTION));
    expect(payments.map((p) => [p.logIndex, p.permissionId, p.redemptionLogIndex, p.assignment, p.candidateRedemptions]).sort()).toEqual([
      [2, null, null, "ambiguous", [5, 6]],
      [4, null, null, "ambiguous", [5, 6]],
    ]);
    expect(Object.fromEntries(redemptions.map((r) => [r.logIndex, [r.hadTransfer, r.windowTransfers]]))).toEqual({ 5: [false, 2], 6: [false, 2] });
  });

  it("the read says so: the payment is (c) with the candidate redemptions, and each redemption points to the payments", async () => {
    const { payments, redemptions } = await index(TWO_IN_ONE, withCaveats((e) => e.toLowerCase() !== EXACT_EXECUTION));
    const [f] = paymentFacts([payments[0]!], new Map());
    expect(f!.shape).toBe("c");
    expect(f!.terms).toMatchObject({ assignment: "ambiguous", permission: ambiguousPayment([5, 6]), permissionId: null });
    expect(ambiguousPayment([5, 6])).toBe(
      "not determinable: the evidence does not identify which redemption made this Transfer (RedeemedDelegation logs 5, 6 in this tx); no permission is assigned",
    );
    expect(redemptionFacts(redemptions).map((x) => (x.terms as { payment: string }).payment)).toEqual([TRANSFER_NOT_THIS_REDEMPTION, TRANSFER_NOT_THIS_REDEMPTION]);
    expect(bannedHits(ambiguousPayment([5, 6]) + TRANSFER_NOT_THIS_REDEMPTION + NO_TRANSFER)).toEqual([]);
  });

  it("a redemption whose own window is empty says its executions, not the tx, had no Transfer (0xf43b6dae…: Transfer@6 is after it)", async () => {
    const { redemptions } = await index("0xf43b6dae76386f7b673e1041064c2841180c0c251dd9a99ae58aecca1b4ac711");
    expect(redemptionFacts(redemptions).map((x) => (x.terms as { payment: string }).payment)).toEqual([NO_TRANSFER]);
    expect(NO_TRANSFER).toBe("no ERC-20 Transfer from the delegator in this redemption's executions, save any to the zero address (tokens destroyed, as when WETH is withdrawn); not a payment (R-S189-5)");
  });

  it("assigned by terms, the payment says how it was assigned", async () => {
    const { payments } = await index(TWO_IN_ONE);
    expect(payments.map((p) => [p.logIndex, p.assignment, p.candidateRedemptions]).sort()).toEqual([
      [2, "terms", [5]],
      [4, "terms", [6]],
    ]);
  });
});

describe("S251 A1 exclusion rules: a Transfer one open chain does not name is stored as possible, with no permission", () => {
  const BASE_TX = "0xc2f54ca56065dadb8fea91aec0cd97086a8d20d67b1490bb6090d7fcb53fbe0a";

  it("Base 0xc2f54ca5…: Transfer 42 against chain 2's root link (56), possible, no permission; Transfer 40 ambiguous (53, 56)", async () => {
    const { payments } = await index(BASE_TX);
    expect(payments.map((p) => [p.logIndex, p.permissionId, p.redemptionLogIndex, p.assignment, p.candidateRedemptions]).sort()).toEqual([
      [40, null, null, "ambiguous", [53, 56]],
      [42, null, 56, "possible", [56]],
    ]);
  });

  it("the read: the possible payment is (c) and says which redemption is left and that its terms do not name it", async () => {
    const { payments } = await index(BASE_TX);
    const [f] = paymentFacts(payments.filter((p) => p.logIndex === 42), new Map());
    const permission =
      "not determinable: RedeemedDelegation log 56 is the one redemption in this batch whose terms do not rule this Transfer out, but its terms do not name it; no permission is assigned";
    expect(f!.shape).toBe("c");
    expect(f!.terms).toMatchObject({ assignment: "possible", permissionId: null, redemptionLogIndex: 56, permission });
    expect(bannedHits(permission)).toEqual([]);
  });
});

// R5 (S251 A1 exclusion rules): a "possible" assignment never makes a served statement say or imply that the
// redemption moved tokens. hadTransfer (served as terms.hadTransfer, and choosing terms.payment) is set only by a
// "terms" assignment; possiblyMoved carries "possible".
describe("S251 A1 R5: a possible payment does not mark its redemption as having moved tokens", () => {
  const BASE_TX = "0xc2f54ca56065dadb8fea91aec0cd97086a8d20d67b1490bb6090d7fcb53fbe0a";
  const POSSIBLY_MOVED =
    // R15 (#65 second re-check): the line no longer says the terms do not name it (an exact match can be unproven).
    "a Transfer in this redemption's executions is stored against it as possible: no other redemption of the batch is left for it, but its attribution to this redemption is unproven, so it is not shown that this redemption moved tokens; the delegation_payment facts in this tx say why";

  it("Base 0xc2f54ca5…: the redemption at 56 has hadTransfer false and possiblyMoved true; 53 has neither", async () => {
    const { redemptions } = await index(BASE_TX);
    const at = (l: number) => redemptions.find((r) => r.logIndex === l)!;
    expect([at(56).hadTransfer, at(56).possiblyMoved]).toEqual([false, true]);
    expect([at(53).hadTransfer, at(53).possiblyMoved]).toEqual([false, false]);
  });

  it("the read: 56 serves hadTransfer false, possiblyMoved true and a payment line that does not say it moved tokens", async () => {
    const { redemptions } = await index(BASE_TX);
    const [f] = redemptionFacts(redemptions.filter((r) => r.logIndex === 56));
    expect(f!.terms).toMatchObject({ hadTransfer: false, possiblyMoved: true, payment: POSSIBLY_MOVED });
    expect(bannedHits(POSSIBLY_MOVED)).toEqual([]);
  });

  it("a terms assignment still sets hadTransfer, and possiblyMoved stays false (0x75b167e4…)", async () => {
    const { redemptions } = await index(TWO_IN_ONE);
    expect(Object.fromEntries(redemptions.map((r) => [r.logIndex, [r.hadTransfer, r.possiblyMoved]]))).toEqual({ 5: [true, false], 6: [true, false] });
  });
});

describe("S252 R6, R7 through the handler (recorded receipts, recorded reads)", () => {
  it("0x75b167e4…: USDC runs its listed implementation at the block, the tx is not the root's: Transfers 2 and 4 stay terms", async () => {
    const { payments, redemptions } = await index(TWO_IN_ONE);
    expect(payments.map((p) => [p.logIndex, p.assignment]).sort()).toEqual([
      [2, "terms"],
      [4, "terms"],
    ]);
    expect(redemptions.map((r) => r.hadTransfer)).toEqual([true, true]);
  });
  it("R6: the same receipt with USDC's proxy on other code at that block: no terms, no permission, hadTransfer false", async () => {
    const { payments, redemptions } = await index(TWO_IN_ONE, undefined, { client: { getCode: async () => "0x6080604052" } });
    expect(payments.length).toBeGreaterThan(0);
    for (const p of payments) {
      expect(p.assignment).not.toBe("terms");
      expect(p.permissionId).toBeNull();
    }
    expect(redemptions.map((r) => r.hadTransfer)).toEqual([false, false]);
  });
  it("R7: the same receipt sent by its root delegator: every Transfer from the root is ambiguous, hadTransfer false", async () => {
    const root = decodeRedeemedDelegation(receipts[TWO_IN_ONE]!.logs.find((l) => l.topics[0] === REDEEMED_DELEGATION_TOPIC)!).rootDelegator;
    const { payments, redemptions } = await index(TWO_IN_ONE, undefined, { from: root });
    expect(payments.map((p) => [p.logIndex, p.assignment, p.redemptionLogIndex]).sort()).toEqual([
      [2, "ambiguous", null],
      [4, "ambiguous", null],
    ]);
    expect(redemptions.map((r) => [r.hadTransfer, r.possiblyMoved])).toEqual([
      [false, false],
      [false, false],
    ]);
  });
});
