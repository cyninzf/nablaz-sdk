// S251: SpendPermissionManager approvals and revocations, each its own row and its own citation. The permission row
// keeps the first log that named it (firstSeen says which kind); a revocation of an approved permission is cited by
// its own fact on GET /read.
import type { Hex } from "viem";
import { describe, expect, it } from "vitest";
import { spmApprovalOrRevocation } from "../../src/derive";
import { permissionEventFacts } from "../../src/api/read";

const TX_A = "0x00000000000000000000000000000000000000000000000000000000000000aa" as Hex;
const TX_R = "0x00000000000000000000000000000000000000000000000000000000000000bb" as Hex;
const terms = { allowance: "100", period: 86400, start: 1, end: 2, token: "0x0000000000000000000000000000000000000001" };
const perm = { id: "8453-spm-0x01", chainId: 8453, blockNumber: 10n, txHash: TX_A, logIndex: 3, label: "(a) allowance, per period", shape: "a" };
const ev = (event: string, txHash: Hex, blockNumber: bigint, logIndex: number) => ({
  id: `8453-${txHash}-${logIndex}`,
  chainId: 8453,
  blockNumber,
  txHash,
  logIndex,
  permissionRowId: perm.id,
  permissionId: "0x01",
  subject: "0x00000000000000000000000000000000000000a1",
  grantee: "0x00000000000000000000000000000000000000b2",
  event,
  terms,
  reproduce: "cast logs …",
});

describe("S251 finding 2: SPM approvals and revocations", () => {
  it("a new permission is inserted with the kind of log that named it; every log is its own event row", () => {
    expect(spmApprovalOrRevocation(false, "approved", terms)).toEqual({ permission: { insert: { status: "approved", firstSeen: "approval", terms } }, event: { event: "approved", terms } });
    expect(spmApprovalOrRevocation(false, "revoked", terms)).toEqual({ permission: { insert: { status: "revoked", firstSeen: "revocation", terms } }, event: { event: "revoked", terms } });
  });

  it("a revocation of a known permission moves only its status and terms, never its evidence, and still writes its own event row", () => {
    const w = spmApprovalOrRevocation(true, "revoked", terms);
    expect(w.permission).toEqual({ update: { status: "revoked", terms } });
    expect(Object.keys((w.permission as { update: object }).update)).not.toContain("txHash");
    expect(w.event.event).toBe("revoked");
  });

  it("GET /read: the revocation is a fact citing its own log; the approval the permission row already cites is not repeated", () => {
    const facts = permissionEventFacts([ev("approved", TX_A, 10n, 3), ev("revoked", TX_R, 20n, 7)], new Map([[perm.id, perm]]));
    expect(facts).toHaveLength(1);
    expect(facts[0]!.source).toBe("coinbase:spend_permission_revocation");
    expect(facts[0]!.cite).toEqual({ chainId: 8453, block: "20", tx: TX_R, logIndex: 7 });
    expect(facts[0]!.label).toBe(perm.label);
  });
});
