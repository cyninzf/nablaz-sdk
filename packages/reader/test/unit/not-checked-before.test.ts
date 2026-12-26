// Polygon's past is not checked: a redemption below the stated block reads "not checked before block N", names no
// permission and costs no chain read. Runs the real handler (counted-match-harness.ts).

import { beforeAll, describe, expect, it, vi } from "vitest";
import { ponder } from "./handler-harness";
import { bannedHits } from "../../lib/wording";
import { R11_REASON, paymentFacts, permissionFacts, redemptionFacts } from "../../src/api/read";
import { tokenMeta } from "../../src/api/read-page";
import { A, C, USDC, X, delegation, exactExecutionBatchCalls, rd, transfer, transferCall } from "./dm-builders";
import { redeem, runTx } from "./counted-match-harness";

vi.mock("ponder:registry", () => ({ ponder }));
vi.mock("ponder:schema", async () => await import("../../ponder.schema"));
beforeAll(async () => void (await import("../../src/external")));

const N = 94_537_903n;
const calls = [{ target: USDC, callData: transferCall(X, 5n) }];
const at = (block: bigint, chainId = 137, seen: string[] = []) => {
  const d = delegation(A, C, [exactExecutionBatchCalls(calls)]);
  return runTx({ chainId, block, seen, logs: [transfer(0, USDC, A, X, 5n), rd(1, A, C, d)], input: redeem([{ context: [d], calls }]) });
};

describe("not checked before block N", () => {
  it("one block below: the rows are kept, name nothing, and nothing is read from the chain", async () => {
    const seen: string[] = [];
    const r = await at(N - 1n, 137, seen);
    expect(seen).toEqual([]);
    expect(r.payments.map((p) => [p.permissionId, p.assignment, p.rootCheck])).toEqual([[null, "unverified-root", "not-checked"]]);
    expect(r.redemptions.map((p) => [p.rootCheck, p.shape, p.hadTransfer, p.possiblyMoved])).toEqual([["not-checked", "c", false, false]]);
  });

  it("the read says so, with the block, on the payment, the redemption and the permission", async () => {
    const r = await at(N - 1n);
    const words = [
      (paymentFacts(r.payments, new Map())[0]!.terms as { permission: string }).permission,
      (redemptionFacts(r.redemptions)[0]!.terms as { reason: string }).reason,
      (redemptionFacts(r.redemptions)[0]!.terms as { payment: string }).payment,
      JSON.stringify(permissionFacts(r.permissions)),
    ];
    for (const w of words) {
      expect(w).toContain("not checked before block 94537903");
      expect(w).not.toContain("did not pass");
      expect(bannedHits(w)).toEqual([]);
    }
  });

  it("from block N, and on another chain below it, the checks run as before", async () => {
    expect((await at(N)).payments.map((p) => p.rootCheck)).toEqual(["unlisted-code"]);
    expect((await at(N - 1n, 42161)).payments.map((p) => [p.assignment, p.rootCheck])).toEqual([["terms", null]]);
    expect(R11_REASON["not-checked"]).toBeUndefined(); // worded with its block, never as a failed check
  });
});

describe("a listed token's amounts carry its own symbol", () => {
  it("USDT and mUSD are not called USDC", () => {
    expect(tokenMeta(137, "0xc2132d05d31c914a87c6611c10748aeb04b58e8f")).toEqual({ decimals: 6, symbol: "USDT0" });
    expect(tokenMeta(10, "0x94b008aa00579c1307b0ef2c499ad98a8ce58e58")).toEqual({ decimals: 6, symbol: "USDT" });
    expect(tokenMeta(59144, "0xaca92e438df0b2401ff60da7e4337b687a2435da")).toEqual({ decimals: 6, symbol: "mUSD" });
    expect(tokenMeta(42161, USDC)).toEqual({ decimals: 6, symbol: "USDC" });
  });
});
