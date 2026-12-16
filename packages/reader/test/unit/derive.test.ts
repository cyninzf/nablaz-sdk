import { describe, expect, it } from "vitest";
import { encodeAbiParameters, keccak256, pad, stringToHex, type Address, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import {
  AUTHORIZATION_USED_TOPIC,
  ENVELOPE_CHANGED,
  KIND,
  TRANSFER_TOPIC,
  callsForSettlement,
  castEnvelopeOf,
  castLogs,
  granteeKeyOf,
  kindName,
  pairTransfer,
  predictVault,
  resolveEnvelope,
  vaultSettlementsInReceipt,
  type ReceiptLog,
} from "../../src/derive";
import { CHAINS, enabledChains, externalStart, hasExternal, hasNabla, startBlockOf } from "../../src/chains";
import { ARBITRUM_ONE, PROTO_SHA } from "@nablaz/sdk/addresses";
import { ABI_PROTO_SHA } from "@nablaz/sdk/abis";

const USDC: Address = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const topicOf = (a: Address) => pad(a, { size: 32 }).toLowerCase() as Hex;

describe("kinds", () => {
  it("hashes kind names", () => {
    expect(KIND.PAY_AUTHORIZED).toBe(keccak256(stringToHex("PAY_AUTHORIZED")));
    expect(kindName(keccak256(stringToHex("VAULT_SWEPT")))).toBe("VAULT_SWEPT");
    expect(kindName(KIND.OBLIGATION_OPENED)).toBe("OBLIGATION_OPENED");
    expect(kindName(keccak256(stringToHex("NOT_A_KIND")))).toBeNull();
  });

  it("labels the G1-A / G1-E kinds and kind 0 as UNPRICEABLE (R-S221-4)", () => {
    for (const n of ["CONSENT_GRANTED", "CONSENT_REVOKED", "HOOK_SURFACE_SET", "GUARDIAN_SET", "RECOVERY_INITIATED", "RECOVERY_CANCELLED", "RISK_TIER_SET", "DESCRIPTOR_SET"] as const)
      expect(kindName(keccak256(stringToHex(n))), n).toBe(n);
    expect(kindName(pad("0x0", { size: 32 }))).toBe("UNPRICEABLE");
    expect(KIND.UNPRICEABLE).toBe(pad("0x0", { size: 32 }));
    // UNPRICEABLE is the zero word, not the hash of its label.
    expect(kindName(keccak256(stringToHex("UNPRICEABLE")))).toBeNull();
  });
});

describe("vault address from logs (P0-4)", () => {
  // The vault implementation is the account's own VAULT_IMPL(), never a table constant (Finding 1).
  it("predicts a V3_1 account's vault from GranteeVaultV2", () => {
    // Known answer, eth_call at Arbitrum block 517955000: TEST account 0x8E65…b11c (NablaAccountV3_1,
    // VAULT_IMPL = GranteeVaultV2) answers granteeVault(granteeKeyOf(0xCc88…0243, 0)) = 0x4641…d001.
    const key = granteeKeyOf("0xCc885831ef9B284E7D5F199A6f4f72D290CC0243", 0n);
    expect(key).toBe(keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "address" }], [0, "0xCc885831ef9B284E7D5F199A6f4f72D290CC0243"])));
    expect(predictVault(ARBITRUM_ONE.contracts.GranteeVaultV2.address, "0x8E65fa412e14c1859a9a278fdEFDE89A3c15b11c", key)).toBe(
      "0x46414CFb3F27735F2a9824abfb63699bF80ed001",
    );
  });

  it("predicts a V3 account's vault from its own implementation, GranteeVault (v1)", () => {
    // Known answer from the S184 fork run at block 517348000, when new accounts were NablaAccountV3 and
    // VAULT_IMPL was the v1 GranteeVault: agent key 0xB0A6E47's vault on account 0xF7C3…41b8 is 0x6F30…343b.
    const agent = privateKeyToAddress(pad("0xB0A6E47", { size: 32 }));
    const key = granteeKeyOf(agent, 0n);
    expect(predictVault(ARBITRUM_ONE.contracts.GranteeVault.address, "0xF7C3E8dBC88c98c6D2E4700cA2996dA8adE441b8", key)).toBe(
      "0x6F30607A57d9671d0323d95E6DBbB32c46C5343b",
    );
  });

  it("keys agentId grants by agentId", () => {
    expect(granteeKeyOf("0x0000000000000000000000000000000000000001", 7n)).toBe(
      keccak256(encodeAbiParameters([{ type: "uint8" }, { type: "uint256" }], [1, 7n])),
    );
  });
});

describe("settlement pairing (P0-1) and batch-aware counts (R-D2B-6)", () => {
  const v1: Address = "0x00000000000000000000000000000000000000a1";
  const v2: Address = "0x00000000000000000000000000000000000000a2";
  const payee: Address = "0x00000000000000000000000000000000000000b0";
  const auth = (vault: Address, i: number): ReceiptLog => ({
    address: USDC,
    topics: [AUTHORIZATION_USED_TOPIC, topicOf(vault), pad("0x01", { size: 32 })],
    data: "0x",
    logIndex: i,
  });
  const xfer = (from: Address, value: bigint, i: number): ReceiptLog => ({
    address: USDC,
    topics: [TRANSFER_TOPIC, topicOf(from), topicOf(payee)],
    data: pad(`0x${value.toString(16)}`, { size: 32 }),
    logIndex: i,
  });
  // Two vault settlements and one foreign authorization in one tx.
  const logs = [auth(v1, 3), xfer(v1, 5n, 4), auth(v2, 5), xfer(v2, 7n, 6), auth("0x00000000000000000000000000000000000000ff", 7)];

  it("pairs each AuthorizationUsed with the next Transfer from its vault", () => {
    expect(pairTransfer(logs, USDC, v1, 3)).toMatchObject({ logIndex: 4, value: 5n });
    expect(pairTransfer(logs, USDC, v2, 5)).toMatchObject({ logIndex: 6, value: 7n });
    expect(pairTransfer(logs, USDC, v1, 4)).toBeNull();
  });

  // S254 relay 4, item 5.
  it("a malformed paired Transfer (data '0x', a short word, four topics) is skipped: null, never a throw, never the next Transfer", () => {
    const good = xfer(v1, 9n, 6);
    for (const bad of [{ ...xfer(v1, 5n, 4), data: "0x" as Hex }, { ...xfer(v1, 5n, 4), data: "0x05" as Hex }, { ...xfer(v1, 5n, 4), topics: [...xfer(v1, 5n, 4).topics, pad("0x01", { size: 32 })] }]) {
      expect(() => pairTransfer([auth(v1, 3), bad, good], USDC, v1, 3)).not.toThrow();
      expect(pairTransfer([auth(v1, 3), bad, good], USDC, v1, 3)).toBeNull();
    }
  });

  it("counts settlements per log, only for known vaults", () => {
    const isVault = (a: Address) => [v1, v2].map((x) => x.toLowerCase()).includes(a.toLowerCase());
    expect(vaultSettlementsInReceipt(logs, USDC, isVault)).toEqual([3, 5]);
  });

  it("reports calls as not determinable", () => {
    expect(callsForSettlement(0).calls).toBeNull();
    expect(callsForSettlement(0).callsStatus).toMatch(/^not determinable/);
    expect(callsForSettlement(2).callsStatus).toMatch(/^not determinable/);
  });
});

describe("envelope (R-S184-2)", () => {
  const g = pad("0x01", { size: 32 });
  it("stores the value when N−1 and N agree", () => {
    expect(resolveEnvelope({ grantId: g, expiry: 10n }, { grantId: g, expiry: 10n })).toEqual({
      envelopeStatus: "determinate",
      envelopeGrantId: g,
      envelopeExpiry: 10n,
    });
  });
  it("is not determinable when the envelope changed within block N", () => {
    const r = resolveEnvelope({ grantId: g, expiry: 10n }, { grantId: g, expiry: 11n });
    expect(r.envelopeStatus).toBe(ENVELOPE_CHANGED);
    expect(r.envelopeExpiry).toBeNull();
  });
  it("cites the archive call", () => {
    expect(castEnvelopeOf(5n, USDC, USDC, g, USDC)).toMatch(/^cast call --block 5 /);
    expect(castLogs(5n, USDC, [TRANSFER_TOPIC])).toContain("--from-block 5 --to-block 5");
  });
});

describe("chains", () => {
  it("has OP Mainnet, Polygon, Base, Arbitrum and Linea enabled; NablaZ sources on Arbitrum only (R-S189-1)", () => {
    expect(enabledChains(CHAINS, "").map((c) => c.chainId)).toEqual([10, 137, 8453, 42161, 59144]);
    expect(hasNabla(CHAINS[42161]!)).toBe(true);
    for (const id of [8453, 137, 10, 59144]) {
      expect(hasNabla(CHAINS[id]!)).toBe(false);
      expect(Object.values(CHAINS[id]!.nabla).every((v) => v === null)).toBe(true);
    }
  });
  it("S230 join: OP Mainnet carries SPM and DM, Linea DM only, from their measured deployment blocks", () => {
    expect(CHAINS[10]!.external.startBlocks).toEqual({ SpendPermissionManager: 129095661, DelegationManager: 133803172, creditLineLenders: null, ReputationRegistry: null, IdentityRegistry: null, Eip3009Rail: null });
    expect(startBlockOf(CHAINS[10]!)).toBe(129095661);
    expect(CHAINS[59144]!.external.SpendPermissionManager).toBeNull();
    expect(CHAINS[59144]!.external.startBlocks).toEqual({ SpendPermissionManager: null, DelegationManager: 17474505, creditLineLenders: null, ReputationRegistry: null, IdentityRegistry: null, Eip3009Rail: null });
  });
  it("Base starts at the earliest external deployment block", () => {
    expect(startBlockOf(CHAINS[8453]!)).toBe(23499060);
  });
  it("refuses an external source whose address and start block disagree", () => {
    const base = CHAINS[8453]!;
    expect(() =>
      enabledChains({ 8453: { ...base, external: { ...base.external, DelegationManager: null } } }, ""),
    ).toThrow(/external DelegationManager has an address without a start block/);
    const poly = CHAINS[137]!;
    expect(() =>
      enabledChains({ 137: { ...poly, external: { ...poly.external, SpendPermissionManager: base.external.SpendPermissionManager } } }, ""),
    ).toThrow(/external SpendPermissionManager/);
  });
  it("refuses an enabled chain that carries no source", () => {
    const poly = CHAINS[137]!;
    const none = { ...poly.external, DelegationManager: null, startBlocks: { ...poly.external.startBlocks, DelegationManager: null } };
    expect(() => enabledChains({ 137: { ...poly, external: none } }, "")).toThrow(/carries no source/);
  });
  it("Polygon carries the MetaMask DelegationManager v1.3.0 only, from its deployment block (R-S221-8)", () => {
    const poly = CHAINS[137]!;
    expect(poly.external.DelegationManager).toBe(CHAINS[42161]!.external.DelegationManager);
    expect(poly.external.startBlocks.DelegationManager).toBe(69623266);
    expect(hasExternal(poly, "DelegationManager")).toBe(true);
    for (const s of ["SpendPermissionManager", "ReputationRegistry", "IdentityRegistry", "creditLineLenders"] as const) {
      expect(hasExternal(poly, s)).toBe(false);
      expect(externalStart(poly, s, {})).toBeNull();
    }
    expect(hasNabla(poly)).toBe(false);
    expect(startBlockOf(poly)).toBe(69623266);
    // The names are written out only in src/chains.ts (env-names guard); same pattern as Base's.
    const base = CHAINS[8453]!;
    expect([poly.rpcEnv, poly.groundingRpcEnv]).toEqual([base.rpcEnv.replace("BASE", "POLYGON"), base.groundingRpcEnv.replace("BASE", "POLYGON")]);
  });
  it("refuses a partial NablaZ source set", () => {
    const base = CHAINS[8453]!;
    expect(() => enabledChains({ 8453: { ...base, nabla: { ...base.nabla, NablaRecord: CHAINS[42161]!.nabla.NablaRecord } } }, "")).toThrow(
      /partial NablaZ source set/,
    );
  });
  it("READER_CHAINS narrows the set", () => {
    expect(enabledChains(CHAINS, "42161").map((c) => c.chainId)).toEqual([42161]);
  });
  it("external addresses are the same on both chains, except the EIP-3009 rail (Base only, S243)", () => {
    const { startBlocks: _a, Eip3009Rail: arbRail, ...arb } = CHAINS[42161]!.external;
    const { startBlocks: _b, Eip3009Rail: baseRail, ...base } = CHAINS[8453]!.external;
    expect(base).toEqual(arb);
    expect(arbRail).toBeNull();
    expect(baseRail).toBe(CHAINS[8453]!.usdc);
  });
  it("the EIP-3009 rail is Base's USDC from 66,158,097, at or before PAY_TX's block 66,159,019 (S243 rulings 2–3)", () => {
    const base = CHAINS[8453]!;
    expect(base.external.startBlocks.Eip3009Rail).toBe(66_158_097);
    expect(base.external.startBlocks.Eip3009Rail!).toBeLessThanOrEqual(66_159_019);
    expect(hasExternal(base, "Eip3009Rail")).toBe(true);
    for (const id of [42161, 137, 10, 59144]) expect(hasExternal(CHAINS[id]!, "Eip3009Rail")).toBe(false);
    // Base's earliest source is still the SpendPermissionManager.
    expect(startBlockOf(base)).toBe(23499060);
  });
  it("addresses and ABIs come from the same protocol commit", () => {
    expect(PROTO_SHA).toBe(ABI_PROTO_SHA);
  });
});
