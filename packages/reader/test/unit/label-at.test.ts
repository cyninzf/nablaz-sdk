// S251: an own entry or vault payment takes the account's NablaZ label as it stood at its own log, not the label at
// the read block. An account opened within its mandate, then moved to a mandate whose code is not a canonical CAM's:
// the entries before the move keep (a), the ones after read (c).
import type { Address, Hex } from "viem";
import { describe, expect, it } from "vitest";
import { CURRENT_ACCOUNT_IMPL_LINEAGE, LABEL, NABLA_ACCOUNT_BOOTSTRAP } from "../../src/labels";
import { nablaLabelAt, type LabelHistory } from "../../src/api/nabla-label";
import { recordFacts, vaultPaymentFacts } from "../../src/api/read";
import { CHAINS } from "../../src/chains";

const ACCOUNT = "0x00000000000000000000000000000000005251e1" as Address;
const CAM_V4 = "0x00000000000000000000000000000000000000c4" as Address;
const CAM_V5 = "0x00000000000000000000000000000000000000c5" as Address;
const OTHER = "0x00000000000000000000000000000000000000dd" as Address;
const V3_2 = "0x0000000000000000000000000000000000000032" as Address;
const CANON = "0x1111111111111111111111111111111111111111111111111111111111111111" as Hex;
const NOT_CANON = "0x2222222222222222222222222222222222222222222222222222222222222222" as Hex;

const history: LabelHistory = {
  upgrades: [
    { block: 100n, logIndex: 0, implementation: NABLA_ACCOUNT_BOOTSTRAP },
    { block: 100n, logIndex: 2, implementation: CURRENT_ACCOUNT_IMPL_LINEAGE[1]! },
  ],
  mandates: [{ block: 200n, logIndex: 1, mandate: OTHER }],
  initial: { accountV3_2: V3_2, camV4: CAM_V4, camV5: CAM_V5 },
  codeHashOf: (m) => (m === CAM_V4 || m === CAM_V5 ? CANON : NOT_CANON),
  canonicalMandateCodeHashes: [CANON],
};
const row = (kindName: string, block: bigint, logIndex: number) => ({
  id: `42161-${block}-${logIndex}`, chainId: 42161, blockNumber: block, txHash: `0x${"ab".repeat(32)}`, logIndex,
  emitter: CHAINS[42161]!.nabla.NablaRecordV2!, subject: ACCOUNT, writer: ACCOUNT, kindName, kind: "0x00", authorityIgnored: false,
});

describe("S251: the NablaZ label at a fact's own log", () => {
  it("before any upgrade the account is not canonical; after the lineage upgrade, within mandate; after the move to another mandate, (c)", () => {
    expect(nablaLabelAt(history, { block: 100n, logIndex: 1 }).shape).toBe("c"); // only the bootstrap so far
    expect(nablaLabelAt(history, { block: 100n, logIndex: 3 })).toEqual({ shape: "a", label: LABEL.withinMandate, canonicalImpl: true });
    expect(nablaLabelAt(history, { block: 300n, logIndex: 0 }).shape).toBe("c");
  });

  it("GET /read's facts: ACCOUNT_OPENED keeps (a) within mandate, the later VAULT_SWEPT and vault payment read (c)", () => {
    const at = (r: Record<string, unknown>) => nablaLabelAt(history, { block: BigInt(r.blockNumber as bigint), logIndex: Number(r.logIndex) });
    const [opened, swept] = recordFacts([row("ACCOUNT_OPENED", 100n, 3), row("VAULT_SWEPT", 300n, 0)], at);
    expect(opened!.label).toBe(LABEL.withinMandate);
    expect(swept!.label).toBe(LABEL.c);
    const [pay] = vaultPaymentFacts([{ ...row("x", 300n, 5), vault: ACCOUNT, payee: OTHER, value: 1n, token: OTHER, nonce: "0x01", submitter: OTHER, transferLogIndex: 6 }], at);
    expect(pay!.label).toBe(LABEL.c);
  });
});
