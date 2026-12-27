// GET /read assembly (src/api/read.ts): controller (R-S189-4 AMENDED 2), self-dealing facts, exposure, notes
// (R-S189-6), and R-S189-5: the API never labels a payer "an agent".

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import { LABEL } from "../../src/labels";
import {
  FUNDING_BASIS,
  FUNDING_NOT_INDEXED,
  OUTSTANDING_AUTHORIZATIONS,
  SELF_DEALING_SENTENCE,
  controllerAt,
  emptySourceNotes,
  exposure,
  notDeterminableNotes,
  paymentFacts,
  permissionFacts,
  recordFacts,
  redemptionFacts,
  selfDealing,
  vaultPaymentFacts,
  type ControllerInput,
} from "../../src/api/read";
import { permissionExposure } from "../../src/api/permission-exposure";

const ACC: Address = "0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c";
const OTHER: Address = "0x1111111111111111111111111111111111111111";
const OWNER: Address = "0x2222222222222222222222222222222222222222";
const NEW_CTRL: Address = "0x3333333333333333333333333333333333333333";
const CLAIMED: Address = "0x4444444444444444444444444444444444444444";
const USDC: Address = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";

const ev = (block: number, logIndex = 0) => ({ chainId: 42161, blockNumber: BigInt(block), txHash: `0x${"aa".repeat(32)}`, logIndex });
const rotation = (block: number, writer: Address, counterparty: Address) => ({ ...ev(block), subject: ACC, writer, counterparty, kindName: "CONTROLLER_ROTATED" });

describe("controllerAt (R-S189-4 AMENDED 2)", () => {
  const base: ControllerInput = { rotations: [], factoryOwner: OWNER, canonicalImpl: true };
  it("falls back to the factory's own AccountCreated owner", () => {
    expect(controllerAt(ACC, 100n, base)).toMatchObject({ controller: OWNER, from: "AccountCreated" });
  });
  it("takes the latest self-written CONTROLLER_ROTATED at or before the block", () => {
    const x = { ...base, rotations: [rotation(10, ACC, NEW_CTRL)] };
    expect(controllerAt(ACC, 9n, x).controller).toBe(OWNER);
    expect(controllerAt(ACC, 10n, x)).toMatchObject({ controller: NEW_CTRL, from: "CONTROLLER_ROTATED" });
  });
  it("ignores a rotation another writer placed through writeWithConsent", () => {
    const x = { ...base, rotations: [rotation(10, ACC, NEW_CTRL), rotation(20, OTHER, CLAIMED)] };
    expect(controllerAt(ACC, 30n, x).controller).toBe(NEW_CTRL);
    expect(controllerAt(ACC, 30n, { ...base, rotations: [rotation(20, OTHER, CLAIMED)] }).controller).toBe(OWNER);
  });
  it("a latest rotation to a 32-byte key or set id names no address: not determinable, never the controller before it", () => {
    const x = { ...base, rotations: [rotation(10, ACC, NEW_CTRL), rotation(20, ACC, `0x${"5a".repeat(32)}`)] };
    expect(controllerAt(ACC, 15n, x).controller).toBe(NEW_CTRL);
    expect(controllerAt(ACC, 20n, x)).toMatchObject({ controller: null, reason: expect.stringContaining("32-byte id") });
  });
  it("non-canonical implementation → not determinable", () => {
    expect(controllerAt(ACC, 30n, { ...base, canonicalImpl: false })).toMatchObject({ controller: null });
  });
});

describe("selfDealing", () => {
  const pay = (payee: Address, value: bigint, block = 50) => ({ payee, token: USDC, value, block: BigInt(block), cite: { chainId: 42161, block: String(block), tx: `0x${"bb".repeat(32)}` as const, logIndex: 1 } });
  it("four facts and the fixed sentence, verbatim", () => {
    const r = selfDealing({
      subject: ACC,
      subjectController: { rotations: [], factoryOwner: OWNER, canonicalImpl: true },
      payments: [pay(OTHER, 30n), pay(NEW_CTRL, 70n), pay(OTHER, 0n)],
      // NEW_CTRL is a NablaZ account under the same owner; OTHER is not a NablaZ account and has no record.
      payeeControllers: new Map([[NEW_CTRL.toLowerCase(), { rotations: [], factoryOwner: OWNER, canonicalImpl: true }]]),
      payeesWithRecord: new Set([NEW_CTRL.toLowerCase()]),
    });
    expect(r.result.sentence).toBe("A payee controlled by the same person under another key cannot be detected from chain data.");
    expect(r.result.sentence).toBe(SELF_DEALING_SENTENCE);
    expect(r.result.distinctCounterparties).toBe(2);
    expect(r.result.settlements).toBe(3); // batch-aware: one per authorization, R-D2B-6
    expect((r.result.shareToSameController as any)[USDC.toLowerCase()]).toMatchObject({ value: "70", total: "100", share: 0.7 });
    expect((r.result.shareToCounterpartiesWithoutRecord as any)[USDC.toLowerCase()]).toMatchObject({ value: "30", share: 0.3 });
  });
  it("non-canonical: controller not determinable and shares omitted, with a note", () => {
    const r = selfDealing({
      subject: ACC,
      subjectController: { rotations: [], factoryOwner: OWNER, canonicalImpl: false },
      payments: [pay(OTHER, 1n)],
      payeeControllers: new Map(),
      payeesWithRecord: new Set(),
    });
    expect(r.result).toMatchObject({ controller: "not determinable", shareToSameController: null, shareToCounterpartiesWithoutRecord: null });
    expect(r.notes.join(" ")).toMatch(/not determinable/);
  });
});

describe("exposure (s3 §6.4a reader note)", () => {
  it("remaining as of the read block plus vault balance, with the outstanding-authorization limit disclosed (S261: remaining from permission-exposure)", () => {
    const facts = permissionExposure({
      permission: { kind: "nablaz-grant", id: `0x${"01".repeat(32)}`, setBy: null },
      measure: { unit: "token", chainId: 42161, token: USDC },
      limits: [{ field: "allowances[0]", cap: 50n, periodSeconds: 0n, start: 0n }, { field: "allowances[0].secondWindow", cap: 20n, periodSeconds: 0n, start: 0n }],
      end: 100n,
      status: { state: "active", basis: "x" },
      uses: [],
      asOf: { block: 10n, time: 5n },
    });
    const r = exposure(true, [{ grantId: `0x${"01".repeat(32)}`, token: USDC, facts, vault: OTHER, vaultBalance: 7n }], 10n);
    expect((r.result as any).grants[0]).toMatchObject({ remaining: { units: "20", limit: "allowances[0].secondWindow" }, vaultBalance: "7", exposure: "27" });
    expect(r.result.outstandingAuthorizations).toBe(OUTSTANDING_AUTHORIZATIONS);
  });
  it("not computable off CAM V4", () => {
    const r = exposure(false, [], 10n);
    expect(r.result.computable).toBe(false);
    expect(r.notes[0]).toMatch(/not determinable/);
  });
});

describe("notes (R-S189-6, R-S190-5, R-S190-6)", () => {
  const ranges = { record: { from: 1, to: 10n }, vault_payment: { from: 2, to: 10n }, spm: { from: 3, to: 10n }, dm: { from: 4, to: 10n }, credit: { from: 5, to: 10n } };
  it("states every source with nothing indexed, with its range, and the absent lender, never omitting one", () => {
    const n = emptySourceNotes({ chainId: 8453, hasNabla: false, indexed: new Set(["nabla", "external"]), lenders: 0, counts: {}, ranges });
    expect(n).toEqual([
      "no NablaZ source on chain 8453 (R-S189-1)",
      "SpendPermissionManager permissions and spends for this address: nothing indexed (blocks 3..10)",
      "DelegationManager redemptions naming this address: nothing indexed (blocks 4..10)",
      "no Agent Credit Lines lender registered on this chain",
      "ERC-8004 agentIds whose agentWallet or owner this address has been: nothing indexed (blocks ?..0)",
      "EIP-3009 authorized transfers by this address (USDC AuthorizationUsed): nothing indexed (blocks ?..0)",
    ]);
  });
  it("the EIP-3009 rail note names the source and its range like every other source; absent off Base (S243, R-S242-2)", () => {
    const base = emptySourceNotes({ chainId: 8453, hasNabla: false, indexed: new Set(["external"]), lenders: 0, counts: {}, ranges: { rail: { from: 66158097, to: 66200000n } } });
    expect(base).toContain("EIP-3009 authorized transfers by this address (USDC AuthorizationUsed): nothing indexed (blocks 66158097..66200000)");
    const withRow = emptySourceNotes({ chainId: 8453, hasNabla: false, indexed: new Set(["external"]), lenders: 0, counts: { rail: 1 }, ranges: {} });
    expect(withRow.some((x) => x.startsWith("EIP-3009"))).toBe(false);
    const arb = emptySourceNotes({ chainId: 42161, hasNabla: true, indexed: new Set(["nabla", "external"]), lenders: 0, counts: {}, ranges, absent: new Set(["rail"]) });
    expect(arb).toContain("EIP-3009 authorized transfers by this address (USDC AuthorizationUsed): not a source on chain 42161, so nothing is reported");
    expect([...base, ...arb].join("\n")).not.toMatch(/x402|not served/i);
  });
  it("a source the chain does not carry is said so, never \"nothing indexed\" (Polygon, R-S221-8)", () => {
    const n = emptySourceNotes({
      chainId: 137,
      hasNabla: false,
      indexed: new Set(["nabla", "external"]),
      lenders: 0,
      counts: {},
      ranges: { dm: { from: 69623266, to: 97000000n } },
      absent: new Set(["spm", "agent_wallet", "feedback"]),
    });
    expect(n).toContain("SpendPermissionManager permissions and spends for this address: not a source on chain 137, so nothing is reported");
    expect(n).toContain("DelegationManager redemptions naming this address: nothing indexed (blocks 69623266..97000000)");
    expect(n.some((x) => x.startsWith("ERC-8004 agentIds") && x.includes("not a source on chain 137"))).toBe(true);
  });
  it("never a backwards range: below a source's start block the note says how far the index has got", () => {
    const n = emptySourceNotes({ chainId: 8453, hasNabla: false, indexed: new Set(["external"]), lenders: 0, counts: {}, ranges: { spm: { from: 518780000, to: 516668399n }, dm: { from: 4, to: 10n } } });
    expect(n).toContain("SpendPermissionManager permissions and spends for this address: indexed up to 516668399; source starts at 518780000");
    for (const line of n) {
      const m = /blocks (\d+)\.\.(\d+)/.exec(line);
      if (m) expect(BigInt(m[1]!)).toBeLessThanOrEqual(BigInt(m[2]!));
    }
  });
  it("never says empty or none", () => {
    const n = emptySourceNotes({ chainId: 42161, hasNabla: true, indexed: new Set(["nabla", "external"]), lenders: 1, counts: { agent_wallet: 1 }, ranges });
    expect(n.join("\n")).not.toMatch(/\b(empty|none)\b/i);
    expect(n.join("\n")).toContain("ERC-8004 feedback about those agentIds: nothing indexed");
  });
  it("a source group this instance does not index is said so, never reported as nothing indexed", () => {
    const n = emptySourceNotes({ chainId: 42161, hasNabla: true, indexed: new Set(["nabla"]), lenders: 0, counts: { record: 1, vault_payment: 1 }, ranges });
    expect(n.join("\n")).toMatch(/third-party sources: not indexed by this instance/);
    expect(n.join("\n")).not.toMatch(/nothing indexed/);
  });
  it("every (c) fact becomes a note with its citation", () => {
    const f = redemptionFacts([
      { ...ev(5, 2), reproduce: "x", rootDelegator: OTHER, redeemer: OTHER, delegate: OTHER, delegator: OTHER, authority: "0x", hop: "root", delegationHash: "0x", hadTransfer: false, shape: "c", label: LABEL.c, enforcers: [{ enforcer: "0x29fcBBa852439616c4D614A2fa6411E42b760153", name: null }] },
    ]);
    expect(notDeterminableNotes(f)[0]).toMatch(/block 5 .* log 2: \(c\) not determinable \(enforcer not in the table: 0x29fc/);
    expect((f[0]!.terms as any).payment).toBe("no ERC-20 Transfer from the delegator in this redemption's executions, save any to the zero address (tokens destroyed, as when WETH is withdrawn); not a payment (R-S189-5)");
  });
});

describe("facts", () => {
  it("own record entries carry the NablaZ label; another writer's are (e) with the writer named", () => {
    const nabla = { shape: "a" as const, label: LABEL.withinMandate, canonicalImpl: true };
    const f = recordFacts([{ ...ev(1), subject: ACC, writer: ACC, kindName: "PAY" }, { ...ev(2), subject: ACC, writer: OTHER, kindName: "EXTERNAL_ATTESTATION" }], nabla);
    expect(f[0]!.label).toBe("(a) within mandate by construction");
    expect(f[1]!.label).toBe(`(e) third-party attestation, writer named: ${OTHER}`);
    expect(f[0]!.reproduce).toContain(ACC);
    expect(f[0]!.cite).toEqual({ chainId: 42161, block: "1", tx: `0x${"aa".repeat(32)}`, logIndex: 0 });
  });
  describe("(f) self-statement (S248)", () => {
    const SELF_BYTES = (w: Address) => `(f) self-statement — written by ${w} about itself`;
    const UNKNOWN_KIND = `0x${"5a".repeat(32)}`;
    const nabla = { shape: "a" as const, label: LABEL.withinMandate, canonicalImpl: true };
    it("an EOA writing about itself is (f), with the ruled bytes and the writer named", () => {
      const f = recordFacts([{ ...ev(1), subject: OTHER, writer: OTHER, kindName: "PAY" }], null);
      expect(f[0]!.label).toBe(`(f) self-statement — written by ${OTHER} about itself`);
      expect(f[0]!.shape).toBe("f");
      expect(f[0]!.label).not.toMatch(/third-party|attestation/);
    });
    it("EXTERNAL_ATTESTATION and an unknown bytes32 kind are (f) when self-written: the label is who wrote it, not the kind", () => {
      const f = recordFacts(
        [
          { ...ev(1), subject: OTHER, writer: OTHER, kindName: "EXTERNAL_ATTESTATION" },
          { ...ev(2), subject: OTHER, writer: OTHER, kind: UNKNOWN_KIND, kindName: null },
        ],
        null,
      );
      expect(f.map((x) => [x.label, x.shape])).toEqual([
        [SELF_BYTES(OTHER), "f"],
        [SELF_BYTES(OTHER), "f"],
      ]);
    });
    it("subject and writer compare case-insensitively; the writer is named as the row holds it", () => {
      const f = recordFacts([{ ...ev(1), subject: ACC.toLowerCase(), writer: ACC, kindName: "PAY" }], null);
      expect(f[0]!.label).toBe(SELF_BYTES(ACC));
    });
    it("a NablaZ account writing about itself keeps its NablaZ label, (c) included", () => {
      const c = { shape: "c" as const, label: LABEL.c, canonicalImpl: false, reason: "x" };
      expect(recordFacts([{ ...ev(1), subject: ACC, writer: ACC, kindName: "EXTERNAL_ATTESTATION" }], nabla).map((x) => [x.label, x.shape])).toEqual([[LABEL.withinMandate, "a"]]);
      expect(recordFacts([{ ...ev(1), subject: ACC, writer: ACC, kindName: "PAY" }], c).map((x) => [x.label, x.shape])).toEqual([[LABEL.c, "c"]]);
    });
    it("another writer's entry stays (e), NablaZ subject or not, whatever the kind", () => {
      for (const n of [nabla, null])
        for (const k of [{ kindName: "EXTERNAL_ATTESTATION" }, { kind: UNKNOWN_KIND, kindName: null }]) {
          const f = recordFacts([{ ...ev(1), subject: ACC, writer: OTHER, ...k }], n);
          expect([f[0]!.label, f[0]!.shape]).toEqual([`(e) third-party attestation, writer named: ${OTHER}`, "e"]);
        }
    });
    it("LABEL.f is the ruled bytes (em dash U+2014)", () => {
      expect(LABEL.f(OTHER)).toBe(`(f) self-statement \u2014 written by ${OTHER} about itself`);
      expect(LABEL.e).toBe("(e) third-party attestation, writer named");
    });
  });
  it("a vault payment cites both one-liners of the pair", () => {
    const f = vaultPaymentFacts([{ ...ev(3), vault: OTHER, token: USDC, settlements: 1, settlementOrdinalInTx: 0, settlementsInTx: 1, calls: null, callsStatus: "not determinable: x" }], null);
    expect(f[0]!.reproduce.split("\n")).toHaveLength(2);
    expect(f[0]!.label).toBe(LABEL.c);
  });
  it("a payment takes its permission's label; a missing permission is (c) and says why", () => {
    const perms = new Map([["8453-dm-0xab", { label: LABEL.bOnce, shape: "b" }]]);
    const f = paymentFacts(
      [
        { ...ev(4), chainId: 8453, source: "delegation_manager", permissionId: "0xAB", reproduce: "r" },
        { ...ev(5), chainId: 8453, source: "delegation_manager", permissionId: "0xcd", reproduce: "r" },
      ],
      perms as any,
    );
    expect(f[0]!.label).toBe(LABEL.bOnce);
    expect(f[1]!.label).toBe(LABEL.c);
  });
});

describe("R-S189-5: no payer is labelled an agent", () => {
  it("the API modules never use the word outside the Agent Credit Lines name and the agentId field", () => {
    for (const p of ["../../src/api/read.ts", "../../src/api/index.ts", "../../src/api/search.ts", "../../src/labels.ts", "../../src/api/nabla-label.ts", "../../src/external.ts"]) {
      const src = readFileSync(new URL(p, import.meta.url), "utf8")
        .replaceAll("Agent Credit Lines", "")
        .replaceAll("AgentCreditLine", "")
        .replaceAll("agentId", "")
        .replaceAll("AGENT_ID", "");
      expect(src, p).not.toMatch(/agents?\b/i);
    }
  });
});

describe("vault payment funding, envelope reproduce lines and block time (S251)", () => {
  const ev = { chainId: 42161, blockNumber: 500n, blockTimestamp: 1_765_000_500n, txHash: "0x" + "50".repeat(32), logIndex: 9 };
  const base = {
    ...ev,
    vault: "0x00000000000000000000000000000000000000b1",
    account: "0x00000000000000000000000000000000000000a1",
    payee: "0x00000000000000000000000000000000000000c1",
    value: 5n,
    token: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
    nonce: "0x01",
    submitter: "0x00000000000000000000000000000000000000d1",
    transferLogIndex: 10,
    grantIdFromLogs: "0x" + "11".repeat(32),
    policyHash: "0x" + "22".repeat(32),
    policyVersion: 1n,
    envelopeStatus: "determinate",
    envelopeGrantId: "0x" + "11".repeat(32),
    envelopeExpiry: 9n,
    grantMatchesEnvelope: true,
    settlements: 1,
    settlementOrdinalInTx: 0,
    settlementsInTx: 1,
    calls: null,
    callsStatus: "x",
  };
  const funded = {
    ...base,
    fundingEntryId: "42161-0xfund-3",
    fundingBlockNumber: 400n,
    fundingBlockTimestamp: 1_765_000_400n,
    fundingTxHash: "0x" + "40".repeat(32),
    fundingLogIndex: 3,
    fundingCount: 2,
    reproduceEnvelopeAtPrev: "cast call --block 499 0xMANDATE ...",
    reproduceEnvelopeAtBlock: "cast call --block 500 0xMANDATE ...",
  };

  it("finding 22: both envelopeOf lines are in reproduce, and the funding entry is cited at its own log", () => {
    const [f] = vaultPaymentFacts([funded], null);
    const lines = f!.reproduce.split("\n");
    expect(lines.slice(-2)).toEqual(["cast call --block 499 0xMANDATE ...", "cast call --block 500 0xMANDATE ..."]);
    expect(lines).toHaveLength(4);
    expect((f!.terms.authorization as { funding: { cite: unknown } }).funding.cite).toEqual({
      chainId: 42161,
      block: "400",
      time: "1765000400",
      tx: "0x" + "40".repeat(32),
      logIndex: 3,
    });
    // No envelope read (grantee key never seen): the two settlement lines only.
    const [g] = vaultPaymentFacts([{ ...funded, reproduceEnvelopeAtPrev: null, reproduceEnvelopeAtBlock: null }], null);
    expect(g!.reproduce.split("\n")).toEqual(lines.slice(0, 2));
  });

  it("finding 4: the funding is named as the latest of this vault+token before the settlement, with its count", () => {
    const [f] = vaultPaymentFacts([funded], null);
    expect((f!.terms.authorization as { funding: unknown }).funding).toMatchObject({
      basis: "latest funding of this vault+token before the settlement",
      fundingEntryId: "42161-0xfund-3",
      fundingCount: 2,
    });
    expect(FUNDING_BASIS).toBe("latest funding of this vault+token before the settlement");
    const [none] = vaultPaymentFacts([{ ...base, fundingEntryId: null }], null);
    expect((none!.terms.authorization as { funding: unknown }).funding).toEqual({ basis: FUNDING_BASIS, status: FUNDING_NOT_INDEXED });
    expect(JSON.stringify(none)).not.toMatch(/authorized this settlement|its authorization/);
  });

  it("finding 26: a citation carries its log's block time; a row without one has no time key", () => {
    const [f] = vaultPaymentFacts([funded], null);
    expect(f!.cite).toEqual({ chainId: 42161, block: "500", time: "1765000500", tx: "0x" + "50".repeat(32), logIndex: 9 });
    const [r] = permissionFacts([{ ...ev, id: "x", source: "spm", subject: "0xB", grantee: "0xC", permissionId: "0x01", status: "approved", useCount: 0, terms: {}, label: "l", shape: "a", reproduce: "cast" }]);
    expect(r!.cite.time).toBe("1765000500");
    const [u] = vaultPaymentFacts([{ ...funded, blockTimestamp: undefined }], null);
    expect(u!.cite).not.toHaveProperty("time");
  });
});
