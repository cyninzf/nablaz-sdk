// S256 fixtures for GET /read at any size, shaped like the two production answers measured on read.nablaz.io (Dec 17
// 2026) and like the busiest subjects to come, off-chain writers:
// - BIG: an address on Base with 25 MetaMask delegations, their 25 first redemptions and 3,160 delegation payments,
//   $19,240.11 USDC to 3,090 accounts (3,210 facts, as GET /read/8453/0x3b71…2f35 served);
// - TX: one transaction anchoring 203 facts (a delegation first seen there, 101 redemptions, 101 payments), as GET
//   /read/8453/tx/0xe6d9…79da served;
// - ACCOUNT: a NablaZ account on Arbitrum, its own entries (a mandate change among them) and 30 vault payments, each
//   labelled at its own log (S251), so a page labels only its own rows;
// - WRITER: a support-agent business's passkey subject on NablaRecordV3: 45 statements of its agent (ACTION_STATEMENT,
//   evidence digests) under two policies and none, 10 of them written by a consented third party, no token and no
//   amount anywhere.
// Inserted through drizzle with Ponder's DDL (search-db.ts). Not a test file itself; used by read-page.test.ts and by
// the golden capture of main's answers (the hashes in read-page.test.ts).

import { getAddress, type Hex } from "viem";
import { CHAINS } from "../../src/chains.ts";
import { DEPENDENCY_FIELD_MANDATE } from "../../src/derive.ts";
import { CURRENT_ACCOUNT_IMPL_LINEAGE } from "../../src/labels.ts";
import * as s from "../../ponder.schema.ts";
import { addr, externalPaymentRow, hash, insert, recordRow, redemptionRow, vaultPaymentRow, type TestDb } from "./search-db.ts";
import { provider } from "./read-route-harness.ts";

export const AS_OF = 600_000_000;
export const BASE = 8453;
export const ARB = 42161;
export const BASE_USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const BIG = addr(0x3b711a0a);
export const DELEGATE = addr(0xd0000);
export const payee = (i: number) => (i === 0 ? DELEGATE : addr(0x5000000 + i));
export const delegation = (i: number) => hash(0xde1e9a7e00 + i);
export const TX = hash(0xe6d91298);
/** A 32-byte passkey subject id (its top 96 bits are not zero, so it is no address). */
export const WRITER = `0x${"5a".repeat(12)}${"0".repeat(38)}c1`;
export const CONSENTED = `0x${"7c".repeat(12)}${"0".repeat(38)}d2`;
export const POLICY = [hash(0x9011c1), hash(0x9011c2)];
export const V3 = Object.values(CHAINS).find((c) => c.chainId === ARB)!.nabla.NablaRecordV3!.toLowerCase();

const T0 = 1_797_000_000n; // 2026-12-12T…Z
const ev = (chainId: number, block: number, log: number, ts: bigint, tx = hash(0x7a000000 + block)) => ({ chainId, block: BigInt(block), ts, tx, log });
const evidence = (o: ReturnType<typeof ev>) => ({
  chainId: o.chainId,
  blockNumber: o.block,
  blockTimestamp: o.ts,
  txHash: o.tx,
  logIndex: o.log,
  reproduce: `cast logs ${o.tx}`,
  reproduceGetLogs: `{"tx":"${o.tx}"}`,
});

const permissionRow = (o: ReturnType<typeof ev>, id: string, subject: string, grantee: string) => ({
  id: `${o.chainId}-dm-${id}`,
  ...evidence(o),
  source: "delegation_manager",
  subject,
  grantee,
  permissionId: id,
  shape: "b",
  label: "(b) within stated terms, not enforced by the record",
  terms: { caveats: [] },
  status: "observed-by-use-only",
  firstSeen: "redemption",
  useCount: 1,
});

/** $19,240.11 in 3,160 payments: 3,159 of 6,088,642 units and one of 6,089,922 (USDC, 6 decimals). */
export const BIG_SUM = 19_240_110_000n;
const amountOf = (i: number) => (i === 3159 ? 6_089_922n : 6_088_642n);

export async function insertBig(t: TestDb) {
  const perms: Record<string, unknown>[] = [];
  const reds: Record<string, unknown>[] = [];
  for (let i = 0; i < 25; i++) {
    // A delegation is first seen at its first redemption: the permission row and the redemption cite the same log.
    const o = ev(BASE, 30_000_000 + i * 100, 3, T0 + BigInt(i * 6000));
    perms.push(permissionRow(o, delegation(i), BIG, DELEGATE));
    reds.push(redemptionRow(o, { rootDelegator: BIG, delegator: BIG, delegate: DELEGATE, redeemer: DELEGATE, delegationHash: delegation(i), shape: "b", label: "(b) within stated terms, not enforced by the record", hadTransfer: true }));
  }
  const pays: Record<string, unknown>[] = [];
  for (let i = 0; i < 3160; i++) {
    const block = 30_000_000 + Math.floor(i / 2) * 2 + 1;
    const o = ev(BASE, block, i % 2, T0 + BigInt(Math.floor(i / 2) * 120));
    // 60 payments the reader could not tie to one redemption: (c), no permission.
    const loose = i % 53 === 7;
    pays.push(
      externalPaymentRow(o, {
        payer: BIG,
        payee: payee(i % 3090),
        token: BASE_USDC,
        amount: amountOf(i),
        permissionId: loose ? null : delegation(i % 25),
        ...(loose ? { assignment: "ambiguous", candidateRedemptions: [1, 2] } : { assignment: "terms" }),
      }),
    );
  }
  await t.db.insert(s.externalPermissions).values(perms);
  await insert(t, "external_redemptions", reds);
  await insert(t, "external_payments", pays);
}

export async function insertTx(t: TestDb) {
  const o = (log: number) => ev(BASE, 31_000_000, log, T0 + 900_000n, TX);
  const root = addr(0x7700);
  await t.db.insert(s.externalPermissions).values(permissionRow(o(0), hash(0x7a7a), root, addr(0x7701)));
  const reds: Record<string, unknown>[] = [];
  const pays: Record<string, unknown>[] = [];
  for (let k = 0; k < 101; k++) {
    reds.push(redemptionRow(o(2 * k), { rootDelegator: root, delegator: root, delegate: addr(0x7701), redeemer: addr(0x7701), delegationHash: hash(0x7a7a), shape: "b", label: "(b) within stated terms, not enforced by the record", hadTransfer: true }));
    pays.push(externalPaymentRow(o(2 * k + 1), { payer: root, payee: addr(0x8800 + k), token: BASE_USDC, amount: 10_000n + BigInt(k), permissionId: hash(0x7a7a), assignment: "terms" }));
  }
  await insert(t, "external_redemptions", reds);
  await insert(t, "external_payments", pays);
}

export async function insertWriter(t: TestDb) {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < 45; i++) {
    // Ten of the 45 are written by a consented third party (Q3): (e), writer named.
    const third = i % 9 === 4 || i % 9 === 8;
    const o = ev(ARB, 533_000_000 + i * 1000, i % 3, T0 + BigInt(i * 7200));
    rows.push(
      recordRow(o, {
        emitter: V3,
        subject: WRITER,
        writer: third ? CONSENTED : WRITER,
        kindName: "ACTION_STATEMENT",
        kind: hash(0xac7),
        counterparty: i % 4 === 0 ? hash(0) : `0x${"c0".repeat(12)}${(1000 + (i % 12)).toString(16).padStart(40, "0")}`,
        policyHash: i % 9 === 0 ? hash(0) : POLICY[i % 2]!,
        policyVersion: 1n,
        asset: addr(0),
        amount: 0n,
        seq: BigInt(i),
        digestAlg: -16,
        evidenceDigest: hash(0xe00 + i),
        occurredAt: T0 + BigInt(i * 7200) - 30n,
        submitter: addr(0x50b),
      }),
    );
  }
  await insert(t, "record_entries", rows);
}

// ── ACCOUNT ─────────────────────────────────────────────────────────

const ARB_CHAIN = Object.values(CHAINS).find((c) => c.chainId === ARB)!;
export const ACCOUNT = addr(0xacc7);
const M2 = addr(0x3a2d);

export async function insertAccount(t: TestDb) {
  const V4 = ARB_CHAIN.nabla.ConsumerAIMandateV4!.toLowerCase();
  const V5 = ARB_CHAIN.nabla.ConsumerAIMandateV5!.toLowerCase();
  for (const [a, c] of Object.entries({ [V4]: "0x6004", [V5]: "0x6005", [M2]: "0x60aa" })) provider.codes.set(a, c as Hex);
  provider.mandate = getAddress(V4);
  const at = (block: number, log: number) => ({ chainId: ARB, blockNumber: BigInt(block), blockTimestamp: T0 - 50_000n + BigInt(block - 520_000_000), txHash: hash(0x9000 + block), logIndex: log, reproduce: "x", reproduceGetLogs: "x" });
  await t.db.insert(s.accounts).values({ id: `${ARB}-${ACCOUNT}`, ...at(520_000_010, 0), account: ACCOUNT, accountId: hash(1), owner: addr(9), viaFactory: true, viaRegistry: false });
  await t.db.insert(s.implementationHistory).values({
    id: `${ARB}-${ACCOUNT}-up`,
    ...at(520_000_011, 0),
    account: ACCOUNT,
    source: "Upgraded",
    implementation: CURRENT_ACCOUNT_IMPL_LINEAGE[CURRENT_ACCOUNT_IMPL_LINEAGE.length - 1]!.toLowerCase(),
  });
  const e = (block: number, log: number) => ({ chainId: ARB, block: BigInt(block), ts: T0 - 50_000n + BigInt(block - 520_000_000), tx: hash(0x9000 + block), log });
  await insert(t, "record_entries", [
    recordRow(e(520_001_000, 0), { subject: ACCOUNT, writer: ACCOUNT, counterparty: addr(0x51) }),
    recordRow(e(520_002_000, 5), { subject: ACCOUNT, writer: ACCOUNT, kindName: "DEPENDENCY_SET", writerAuth: DEPENDENCY_FIELD_MANDATE, counterparty: M2 }),
    recordRow(e(520_003_000, 0), { subject: ACCOUNT, writer: addr(0x77), counterparty: addr(0x52) }),
  ]);
  await insert(t, "vault_payments", Array.from({ length: 30 }, (_, i) => vaultPaymentRow(e(520_001_500 + i * 100, 2), { account: ACCOUNT, payee: addr(0x600 + (i % 4)), value: 1_000n + BigInt(i), grantIdFromLogs: hash(0x6a + (i % 2)) })));
}
