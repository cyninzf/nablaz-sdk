// S251 finding 6: a rater's payments are labelled from the rater's own permission rows, and an SPM payment matches
// its Transfer by token too (src/api/rater-payments.ts).

import { describe, expect, it } from "vitest";
import { labelRaterPayments, raterPermissionIds } from "../../src/api/rater-payments";
import type { RaterTransfer } from "../../src/read";

const TX = `0x${"11".repeat(32)}` as const;
const RATER = "0x00000000000000000000000000000000000000r1".replace("r1", "a1");
const PAYEE = "0x00000000000000000000000000000000000000b2";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const OTHER = "0x00000000000000000000000000000000000000c3";
const ev = { chainId: 8453, blockNumber: 10n, blockTimestamp: 1n, txHash: TX, reproduce: "cast", reproduceGetLogs: "{}" };
const spmPay = (logIndex: number, token: string) => ({ id: `p-${logIndex}`, ...ev, logIndex, source: "spm", payer: RATER, payee: PAYEE, token, amount: 5n, permissionId: "0xAA", redemptionTx: null, redemptionLogIndex: null });
const transfer = (logIndex: number, token: string): RaterTransfer => ({ chainId: 8453, token: token as never, from: RATER as never, to: PAYEE as never, amount: 5n, block: 10n, tx: TX, logIndex });
const raterPerm = { id: "8453-spm-0xaa", ...ev, logIndex: 1, label: "(a) allowance, per period", shape: "a" };

describe("S251 finding 6: rater payments", () => {
  it("the permission ids to load are the rater's payments' own", () => {
    expect(raterPermissionIds([spmPay(3, USDC), spmPay(4, USDC), { ...spmPay(5, USDC), permissionId: null }])).toEqual(["8453-spm-0xaa"]);
  });

  it("the label comes from the permission rows it is given for the rater; a map without them leaves the payment (c)", () => {
    const [withRater] = labelRaterPayments([spmPay(3, USDC)], [transfer(2, USDC)], new Map([[raterPerm.id, raterPerm]]));
    expect(withRater).toMatchObject({ tx: TX, transferLogIndex: 2 });
    expect(withRater!.fact.shape).toBe("a");
    const [withSubjects] = labelRaterPayments([spmPay(3, USDC)], [transfer(2, USDC)], new Map());
    expect(withSubjects!.fact.shape).toBe("c");
  });

  it("an SPM payment matches a Transfer in its own token only: same tx, payee and amount in another token is not it", () => {
    expect(labelRaterPayments([spmPay(3, USDC)], [transfer(2, OTHER)], new Map([[raterPerm.id, raterPerm]]))).toEqual([]);
    const both = labelRaterPayments([spmPay(3, USDC)], [transfer(1, OTHER), transfer(2, USDC)], new Map([[raterPerm.id, raterPerm]]));
    expect(both.map((x) => x.transferLogIndex)).toEqual([2]);
  });

  it("GET /read loads the rater's permission rows for them, never the subject's map (source)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/paymentFacts\(out, permById\)/);
    expect(src).toMatch(/labelRaterPayments\(out, transfers, new Map\(raterPerms\.map/);
  });
});
