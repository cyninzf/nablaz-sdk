// S251 finding 8: an unpaired vault settlement is not a zero payment; self-dealing leaves it out and says so.

import { describe, expect, it } from "vitest";
import { unpairedNote, vaultSettlementPayments } from "../../src/api/self-dealing-input";
import { bannedHits } from "../../lib/wording";

const row = (l: number, paired: boolean) => ({
  chainId: 42161, blockNumber: 10n + BigInt(l), txHash: `0x${String(l).padStart(64, "0")}`, logIndex: l, token: "0x03",
  payee: paired ? "0x00000000000000000000000000000000000000b1" : null, value: paired ? 7n : null,
});

describe("S251 finding 8: unpaired vault settlements", () => {
  it("only paired settlements are self-dealing payments; none is counted as a zero payment", () => {
    const { payments } = vaultSettlementPayments(42161, [row(1, true), row(2, false), row(3, true)]);
    expect(payments.map((p) => [p.cite.logIndex, p.value])).toEqual([[1, 7n], [3, 7n]]);
    expect(payments.some((p) => p.value === 0n)).toBe(false);
  });

  it("the read names how many were left out, and says nothing when every settlement is paired", () => {
    expect(vaultSettlementPayments(42161, [row(1, true), row(2, false), row(3, false)]).notes).toEqual([
      "self-dealing: 2 vault settlements with no paired Transfer are not counted (payee and amount not determinable)",
    ]);
    expect(vaultSettlementPayments(42161, [row(2, false)]).notes).toEqual([unpairedNote(1)]);
    expect(unpairedNote(1)).toBe("self-dealing: 1 vault settlement with no paired Transfer is not counted (payee and amount not determinable)");
    expect(vaultSettlementPayments(42161, [row(1, true)]).notes).toEqual([]);
    expect(bannedHits(unpairedNote(2))).toEqual([]);
  });

  it("GET /read takes its self-dealing payments and the note from here (source)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../../src/api/index.ts", import.meta.url), "utf8");
    expect(src).toMatch(/const vaultSettled = vaultSettlementPayments\(chainId, vpay\);\n\s*notes\.push\(\.\.\.vaultSettled\.notes\);/);
  });
});
