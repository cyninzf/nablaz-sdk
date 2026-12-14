// S254 relay 4, item 6: the three cases of the third outside check of #65, through R11-R15 together, against the
// behaviour of 39de61f (S252, before R11-R15). The binding rule: a change may only LOWER a result. No movement flag
// (hadTransfer, possiblyMoved) or permission ID may be set where 39de61f set none.
//
// The 39de61f column was produced by running 39de61f's own src/delegation.ts assignBatchTransfers on these receipts,
// with the flags and the permission ID as 39de61f's src/external.ts sets them (hadTransfer: some "terms";
// possiblyMoved: some "possible"; permissionId on a "terms" payment only), from a detached worktree of 39de61f.

import { describe, expect, it } from "vitest";
import { pad, type Address, type Hex } from "viem";
import { assignBatchTransfers, redemptionFlags, type AssignEvidence, type ReceiptLogLike } from "../../src/delegation";
import { AUTHORIZATION_USED_TOPIC } from "../../src/derive";
import { A, B, C, DM, USDC, delegation, exactExecution, rd, transfer, transferAmount } from "./dm-builders";

const authUsed = (logIndex: number, authorizer: Address): ReceiptLogLike => ({ address: USDC, topics: [AUTHORIZATION_USED_TOPIC, pad(authorizer, { size: 32 }), pad("0x01", { size: 32 })] as Hex[], data: "0x", logIndex });
const isUsdc = (t: Address) => t.toLowerCase() === USDC.toLowerCase();

type Row = { assignment: string; redemptionLogIndex: number | null; permissionId: string | null; hadTransfer: boolean; possiblyMoved: boolean };
const CASES: { name: string; logs: ReceiptLogLike[]; at: number; now: Partial<AssignEvidence>; at39de61f: Row }[] = [
  {
    name: "R14: a self-transfer its terms name exactly",
    logs: [transfer(0, USDC, A, A, 100n), rd(1, A, B, delegation(A, B, [exactExecution(USDC, A, 100n)]))],
    at: 1,
    now: { standard: isUsdc, standardBeforeR13: isUsdc },
    at39de61f: { assignment: "terms", redemptionLogIndex: 1, permissionId: "hash", hadTransfer: true, possiblyMoved: false },
  },
  {
    name: "R12: a Transfer paired with an EIP-3009 AuthorizationUsed, its terms naming it exactly",
    logs: [authUsed(0, A), transfer(1, USDC, A, C, 100n), rd(2, A, B, delegation(A, B, [exactExecution(USDC, C, 100n)]))],
    at: 2,
    now: { standard: isUsdc, standardBeforeR13: isUsdc },
    at39de61f: { assignment: "terms", redemptionLogIndex: 2, permissionId: "hash", hadTransfer: true, possiblyMoved: false },
  },
  {
    name: "R13: USDC taken off the list by an upgrade in the block; its one chain's amount cap excluded the Transfer",
    logs: [transfer(0, USDC, A, C, 100n), rd(1, A, B, delegation(A, B, [transferAmount(USDC, 50n)]))],
    at: 1,
    now: { standard: () => false, standardBeforeR13: isUsdc },
    at39de61f: { assignment: "ambiguous", redemptionLogIndex: null, permissionId: null, hadTransfer: false, possiblyMoved: false },
  },
];

const RANK: Record<string, number> = { "unverified-root": 0, ambiguous: 0, possible: 1, terms: 2 };

function now(c: (typeof CASES)[number], r11 = true): Row {
  const { assignments } = assignBatchTransfers(c.logs, DM, c.at, undefined, undefined, { ...c.now, rootCheck: () => (r11 ? { pass: true } : { pass: false, reason: "unlisted-code", detail: "" }) });
  expect(assignments.length).toBe(1);
  const a = assignments[0]!;
  const mine = assignments.filter((x) => x.redemptionLogIndex === c.at);
  return { assignment: a.assignment, redemptionLogIndex: a.redemptionLogIndex, permissionId: a.assignment === "terms" ? "hash" : null, ...redemptionFlags(mine) };
}

describe("S254 relay 4, item 6: R11-R15 together never raise a result above 39de61f's", () => {
  for (const c of CASES)
    for (const r11 of [true, false])
      it(`${c.name} (R11 ${r11 ? "passes" : "fails"})`, () => {
        const got = now(c, r11);
        const was = c.at39de61f;
        expect(RANK[got.assignment]!).toBeLessThanOrEqual(RANK[was.assignment]!);
        if (got.redemptionLogIndex !== null) expect(got.redemptionLogIndex).toBe(was.redemptionLogIndex);
        if (!was.hadTransfer) expect(got.hadTransfer).toBe(false);
        if (!was.possiblyMoved) expect(got.possiblyMoved).toBe(false);
        if (was.permissionId === null) expect(got.permissionId).toBeNull();
      });

  it("what each case reads now, R11 passing", () => {
    expect(CASES.map((c) => [c.name.slice(0, 3), now(c)])).toEqual([
      ["R14", { assignment: "possible", redemptionLogIndex: 1, permissionId: null, hadTransfer: false, possiblyMoved: false }],
      ["R12", { assignment: "possible", redemptionLogIndex: 2, permissionId: null, hadTransfer: false, possiblyMoved: false }],
      ["R13", { assignment: "ambiguous", redemptionLogIndex: null, permissionId: null, hadTransfer: false, possiblyMoved: false }],
    ]);
  });

  it("without the list before R13, the R13 case would rise from ambiguous to possible with possiblyMoved: what item 6 closes", () => {
    const c = CASES[2]!;
    const { assignments } = assignBatchTransfers(c.logs, DM, c.at, undefined, undefined, { standard: () => false, rootCheck: () => ({ pass: true }) });
    expect(assignments.map((a) => a.assignment)).toEqual(["possible"]);
    expect(redemptionFlags(assignments).possiblyMoved).toBe(true);
  });

  it("R13 with two chains: before R13 the cap excludes one and the other is 'possible'; with R13 the Transfer is ambiguous, never 'possible' against the excluded one", () => {
    const logs = [transfer(0, USDC, A, C, 100n), rd(1, A, B, delegation(A, B, [transferAmount(USDC, 50n)])), rd(2, A, B, delegation(A, B, []))];
    const run = (e: Partial<AssignEvidence>) => assignBatchTransfers(logs, DM, 1, undefined, undefined, { ...e, rootCheck: () => ({ pass: true }) }).assignments.map((a) => [a.assignment, a.redemptionLogIndex]);
    expect(run({ standard: isUsdc })).toEqual([["possible", 2]]); // as 39de61f: chain 1 excluded, chain 2 the one left
    expect(run({ standard: () => false, standardBeforeR13: isUsdc })).toEqual([["ambiguous", null]]); // R13: the lower of the two
    expect(run({ standard: () => false })).toEqual([["ambiguous", null]]); // R13 alone, both chains open: lower
  });
});
