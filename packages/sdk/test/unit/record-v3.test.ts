// NablaRecordV3 client: the contract-generated EIP-712 vectors (nablaz-protocol test/fixtures/record-v3/
// eip712-vectors.json at #381 head 94ff2c87, copied verbatim) reproduced by this sdk's builders and its pinned viem,
// plus the reader rules C6–C8 (record-v3.md §7). The vector file wins: if a builder drifts, these tests fail.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeFunctionData, domainSeparator, hashStruct, hashTypedData, keccak256, recoverTypedDataAddress, toFunctionSelector, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  RECORD_V3_TYPES,
  RecordV3ClientAbi,
  addressId,
  buildAdvanceEpoch,
  buildConsentV3,
  buildConsentedEntry,
  buildOpenerClose,
  buildRevokeConsent,
  buildSetChange,
  buildSignedEntry,
  kindId,
  kindsHash,
  recordV3Digest,
  recordV3Domain,
  recordV3EncodeType,
  recordV3Typehash,
  type EntryV3,
} from "../../src/record-v3.ts";
import {
  AUTHORITY_EPOCH_ADVANCED_MEANING,
  EPOCH_BOUND_TYPES,
  KIND_OBLIGATION_CLOSED,
  KIND_OBLIGATION_OPENED,
  KIND_REPAY,
  OPENER_CLOSE,
  authorityEpochFromLogs,
  obligationRefFor,
  obligationsFromV3Logs,
  type V3EntryLog,
} from "../../src/record-v3-rules.ts";

const V = JSON.parse(readFileSync(new URL("../fixtures/record-v3/eip712-vectors.json", import.meta.url), "utf8"));
const where = { chainId: BigInt(V.domain.chainId), record: V.domain.verifyingContract as Address };

/** A vector's EntryV3 message (decimal strings) as the builder's input. */
const entryOf = (m: { [K in keyof EntryV3]: string }): EntryV3 => ({
  subject: m.subject as Hex,
  kind: m.kind as Hex,
  writerAuth: m.writerAuth as Hex,
  counterparty: m.counterparty as Hex,
  counterpartyAuth: m.counterpartyAuth as Hex,
  policyHash: m.policyHash as Hex,
  policyVersion: Number(m.policyVersion),
  asset: m.asset as Address,
  amount: BigInt(m.amount),
  amountCommitment: m.amountCommitment as Hex,
  obligationRef: m.obligationRef as Hex,
  source: m.source as Hex,
  occurredAt: BigInt(m.occurredAt),
  digestAlg: Number(m.digestAlg),
  evidenceDigest: m.evidenceDigest as Hex,
  citesRecord: m.citesRecord as Address,
  citesSubject: m.citesSubject as Hex,
  citesSeq: BigInt(m.citesSeq),
});

const v = V.vectors;
const consent = (m = v.consentV3.message) => ({
  subject: m.subject,
  writer: m.writer,
  kinds: m.kinds,
  counterparty: m.counterparty,
  scope: m.scope,
  validAfter: BigInt(m.validAfter),
  validUntil: BigInt(m.validUntil),
  maxEntries: BigInt(m.maxEntries),
  consentId: m.consentId,
});

/** Each accepted vector, rebuilt from its message by this sdk's builder, with the counters the vector names. */
const built = {
  signedEntry: () => buildSignedEntry(where, entryOf(v.signedEntry.message.entry), { signerNonce: BigInt(v.signedEntry.message.nonce) }),
  setChange: () => buildSetChange(where, v.setChange.message.subject, v.setChange.message.newSetHash, { signerNonce: BigInt(v.setChange.message.nonce) }),
  consentV3: () => buildConsentV3(where, consent(), { subjectEpoch: BigInt(v.consentV3.message.authorityEpoch) }),
  consentedEntry: () =>
    buildConsentedEntry(where, entryOf(v.consentedEntry.message.entry), v.consentedEntry.message.consentId, {
      seq: BigInt(v.consentedEntry.message.seq),
      writerEpoch: BigInt(v.consentedEntry.message.writerEpoch),
    }),
  revokeConsent: () => buildRevokeConsent(where, v.revokeConsent.message.subject, v.revokeConsent.message.consentId, { subjectEpoch: BigInt(v.revokeConsent.message.authorityEpoch) }),
  openerClose: () => buildOpenerClose(where, entryOf(v.openerClose.message.entry), { seq: BigInt(v.openerClose.message.seq), openerEpoch: BigInt(v.openerClose.message.openerEpoch) }),
} as const;

describe("record V3 vectors: domain and types (C1, C2)", () => {
  it("covers exactly the six accepted vectors and six negatives in the file", () => {
    expect(Object.keys(v).sort()).toEqual(Object.keys(built).sort());
    expect(Object.keys(V.negative)).toHaveLength(6);
  });

  it("domain separator: {NablaRecord, 3, 42161, test address}", () => {
    expect(V.domain.name).toBe("NablaRecord");
    expect(V.domain.version).toBe("3");
    expect(domainSeparator({ domain: recordV3Domain(where.chainId, where.record) })).toBe(V.domainSeparator);
  });

  it("chainId is emitted as a number whatever the caller passes (C4 viem trap)", () => {
    expect(typeof recordV3Domain(42161n, where.record).chainId).toBe("number");
    expect(recordV3Domain(42161n, where.record)).toEqual(recordV3Domain(42161, where.record));
    expect(() => recordV3Domain(2n ** 60n, where.record)).toThrow(/bad chainId/);
  });

  it("MEASURED on the pinned viem: a bigint chainId reproduces the digest too (PE's trap was viem 2.21.0)", () => {
    // If a viem bump brings the 2.21.0 behaviour back, this fails and recordV3Domain's number form is what protects.
    const td = built.consentV3();
    expect(hashTypedData({ ...td, domain: { ...td.domain, chainId: 42161n } } as unknown as Parameters<typeof hashTypedData>[0])).toBe(v.consentV3.digest);
  });

  it.each(Object.keys(RECORD_V3_TYPES))("%s: encodeType and typehash equal the contract's", (t) => {
    const name = t as keyof typeof RECORD_V3_TYPES;
    expect(recordV3EncodeType(name)).toBe(V.typeStrings[name]);
    expect(recordV3Typehash(name)).toBe(V.typehashes[name]);
  });
});

describe("record V3 vectors: every accepted digest (C5)", () => {
  it.each(Object.keys(built))("%s: struct hash, digest and signer reproduce", async (name) => {
    const vec = v[name];
    const td = built[name as keyof typeof built]();
    expect(td.primaryType).toBe(vec.primaryType);
    expect(hashStruct({ data: td.message, primaryType: td.primaryType, types: td.types } as Parameters<typeof hashStruct>[0])).toBe(vec.structHash);
    expect(recordV3Digest(td)).toBe(vec.digest);
    expect(hashTypedData(td as Parameters<typeof hashTypedData>[0])).toBe(vec.digest);
    if (vec.entryHash) {
      expect(hashStruct({ data: (td.message as { entry: EntryV3 }).entry, primaryType: "EntryV3", types: RECORD_V3_TYPES } as Parameters<typeof hashStruct>[0])).toBe(vec.entryHash);
    }
    const sigs: Hex[] = vec.signatures ?? [vec.signature];
    const signers: string[] = vec.setMembers ?? [vec.signer];
    for (const [i, sig] of sigs.entries()) {
      const got = await recoverTypedDataAddress({ ...(td as Parameters<typeof hashTypedData>[0]), signature: sig });
      expect(got.toLowerCase()).toBe(signers[i]!.toLowerCase());
    }
  });

  it("a test key signs each EOA vector to the file's own signature bytes", async () => {
    const keyOf = (addr: string) => Object.values(V.keys as Record<string, { address: string; privateKey: Hex }>).find((k) => k.address.toLowerCase() === addr.toLowerCase())!.privateKey;
    for (const name of ["signedEntry", "consentV3", "consentedEntry", "revokeConsent", "openerClose"] as const) {
      const td = built[name]();
      const sig = await privateKeyToAccount(keyOf(v[name].signer)).signTypedData(td as Parameters<typeof hashTypedData>[0]);
      expect(sig, name).toBe(v[name].signature);
    }
  });

  it("ConsentV3.kinds hash: keccak256 of the concatenated kind ids, in order (C4)", () => {
    expect(v.consentV3.message.kinds).toEqual([kindId("OBLIGATION_OPENED"), kindId("REPAY"), kindId("OBLIGATION_CLOSED")]);
    expect(kindsHash(v.consentV3.message.kinds)).toBe(v.consentV3.kindsHash);
  });

  it("the subject's epoch (1) and the writer's (2) differ, as the file intends", () => {
    expect(v.consentV3.message.authorityEpoch).toBe("1");
    expect(v.revokeConsent.message.authorityEpoch).toBe("1");
    expect(v.consentedEntry.message.writerEpoch).toBe("2");
    expect(v.openerClose.message.openerEpoch).toBe("2");
  });

  it("ids: an address id is left-padded lower-case (C4)", () => {
    for (const k of Object.values(V.keys as Record<string, { address: Address; subjectId: Hex }>)) expect(addressId(k.address)).toBe(k.subjectId);
  });
});

describe("record V3 vectors: the six negatives (C5) reproduce, and differ from what the record binds", () => {
  const neg = V.negative;
  const cases: Record<string, () => { primaryType: string } & object> = {
    consentV3_staleEpoch: () => buildConsentV3(where, consent(), { subjectEpoch: 0n }),
    consentV3_wrongDomain_chainId1: () => buildConsentV3({ ...where, chainId: 1 }, consent(), { subjectEpoch: 1n }),
    consentV3_wrongDomain_version2: () => {
      const td = buildConsentV3(where, consent(), { subjectEpoch: 1n });
      return { ...td, domain: { ...td.domain, version: "2" } };
    },
    consentedEntry_subjectEpochInsteadOfWriterEpoch: () =>
      buildConsentedEntry(where, entryOf(v.consentedEntry.message.entry), v.consentedEntry.message.consentId, { seq: BigInt(v.consentedEntry.message.seq), writerEpoch: 1n }),
    openerClose_subjectEpochInsteadOfOpenerEpoch: () => buildOpenerClose(where, entryOf(v.openerClose.message.entry), { seq: BigInt(v.openerClose.message.seq), openerEpoch: 1n }),
    revokeConsent_writerEpochInsteadOfSubjectEpoch: () => buildRevokeConsent(where, v.revokeConsent.message.subject, v.revokeConsent.message.consentId, { subjectEpoch: 2n }),
  };
  const accepted: Record<string, keyof typeof built> = {
    consentV3_staleEpoch: "consentV3",
    consentV3_wrongDomain_chainId1: "consentV3",
    consentV3_wrongDomain_version2: "consentV3",
    consentedEntry_subjectEpochInsteadOfWriterEpoch: "consentedEntry",
    openerClose_subjectEpochInsteadOfOpenerEpoch: "openerClose",
    revokeConsent_writerEpochInsteadOfSubjectEpoch: "revokeConsent",
  };

  it("names exactly the six negatives in the file", () => expect(Object.keys(cases).sort()).toEqual(Object.keys(neg).sort()));

  it.each(Object.keys(neg))("%s", async (name) => {
    const n = neg[name];
    const td = cases[name]!() as Parameters<typeof hashTypedData>[0];
    expect(hashTypedData(td)).toBe(n.digest);
    expect(hashStruct({ data: td.message, primaryType: td.primaryType, types: td.types } as Parameters<typeof hashStruct>[0])).toBe(n.structHash);
    // The signer did sign the wrong digest...
    expect((await recoverTypedDataAddress({ ...td, signature: n.signature })).toLowerCase()).toBe(n.signer.toLowerCase());
    // ...which is not the digest the record checks, so the record's recovery yields someone else: BELOW_THRESHOLD.
    const good = v[accepted[name]!];
    expect(n.digest).not.toBe(good.digest);
    const asRecordSees = await recoverTypedDataAddress({ ...(built[accepted[name]!]() as Parameters<typeof hashTypedData>[0]), signature: n.signature });
    expect(asRecordSees.toLowerCase()).not.toBe(n.signer.toLowerCase());
    expect(n.errorSelector).toBe(toFunctionSelector("BELOW_THRESHOLD()"));
  });
});

describe("record V3 builders refuse what the record refuses (C4)", () => {
  const e = () => entryOf(v.signedEntry.message.entry);
  it("amountCommitment / source non-zero", () => {
    expect(() => buildSignedEntry(where, { ...e(), amountCommitment: `0x${"1".padStart(64, "0")}` }, { signerNonce: 0n })).toThrow(/amountCommitment/);
    expect(() => buildSignedEntry(where, { ...e(), source: `0x${"1".padStart(64, "0")}` }, { signerNonce: 0n })).toThrow(/source/);
  });
  it("digestAlg and evidenceDigest both zero or both set", () => {
    const base = { ...e(), digestAlg: 0, evidenceDigest: `0x${"0".repeat(64)}` as Hex };
    expect(() => buildSignedEntry(where, { ...base, digestAlg: -16 }, { signerNonce: 0n })).toThrow(/digestAlg and evidenceDigest/);
    expect(() => buildSignedEntry(where, { ...base, evidenceDigest: keccak256("0x01") }, { signerNonce: 0n })).toThrow(/digestAlg and evidenceDigest/);
    expect(() => buildSignedEntry(where, { ...base, digestAlg: -16, evidenceDigest: keccak256("0x01") }, { signerNonce: 0n })).not.toThrow();
  });
  it("no cite target without citesRecord", () => {
    const base = { ...e(), citesRecord: "0x0000000000000000000000000000000000000000" as Address, citesSubject: `0x${"0".repeat(64)}` as Hex, citesSeq: 0n };
    expect(() => buildSignedEntry(where, { ...base, citesSeq: 3n }, { signerNonce: 0n })).toThrow(/citesRecord/);
  });
  it("counters are uint64 bigints", () => {
    expect(() => buildRevokeConsent(where, v.revokeConsent.message.subject, v.revokeConsent.message.consentId, { subjectEpoch: -1n })).toThrow(/uint64/);
    expect(() => buildRevokeConsent(where, v.revokeConsent.message.subject, v.revokeConsent.message.consentId, { subjectEpoch: 1n << 64n })).toThrow(/uint64/);
  });
  it("an OpenerClose names its obligation: ref 0 is not a close", () => {
    expect(() => buildOpenerClose(where, { ...entryOf(v.openerClose.message.entry), obligationRef: `0x${"0".repeat(64)}` }, { seq: 4n, openerEpoch: 2n })).toThrow(/ref-0/);
  });
  it("digestAlg encodes sign-extended (-16 hashes as int32, not uint32)", () => {
    const ev = keccak256("0x01");
    const a = recordV3Digest(buildSignedEntry(where, { ...e(), digestAlg: -16, evidenceDigest: ev }, { signerNonce: 0n }));
    const b = recordV3Digest(buildSignedEntry(where, { ...e(), digestAlg: 16, evidenceDigest: ev }, { signerNonce: 0n }));
    expect(a).not.toBe(b);
  });
});

describe("advanceEpoch (R10, C8, C9.6)", () => {
  it("is a plain call to the record, no arguments, no signature", () => {
    const tx = buildAdvanceEpoch(where.record);
    expect(tx.to).toBe(where.record);
    expect(tx.data).toBe(toFunctionSelector("advanceEpoch()"));
    expect(decodeFunctionData({ abi: RecordV3ClientAbi, data: tx.data }).functionName).toBe("advanceEpoch");
  });
});

// ── Reader rules (C6, C7, C8) ────────────────────────────────────────

const EMITTER = where.record;
const SUBJ = v.consentedEntry.message.entry.subject as Hex;
const OPENER = V.keys.writer.subjectId as Hex;
const OTHER = V.keys.setMemberA.subjectId as Hex;
const Z = `0x${"0".repeat(64)}` as Hex;

let li = 0;
const log = (p: Partial<V3EntryLog> & Pick<V3EntryLog, "kind">): V3EntryLog => ({
  blockNumber: 100n,
  logIndex: li++,
  subject: SUBJ,
  writer: OPENER,
  writerAuth: Z,
  obligationRef: Z,
  amount: 0n,
  seq: 0n,
  ...p,
});

describe("C6/C7 obligation status from logs alone", () => {
  const seq = 2n;
  const ref = obligationRefFor(EMITTER, SUBJ, seq);
  const opened = () => log({ kind: KIND_OBLIGATION_OPENED, obligationRef: ref, seq, amount: 500_000_000n });

  it("obligationRefFor reproduces the ref the record assigned in the vector run", () => {
    expect(v.consentedEntry.obligationRefAssigned).toBe(obligationRefFor(EMITTER, SUBJ, BigInt(v.consentedEntry.message.seq)));
    expect(v.openerClose.message.entry.obligationRef).toBe(v.consentedEntry.obligationRefAssigned);
  });

  it("OPENER_CLOSE is keccak256('OPENER_CLOSE'), the file's constant", () => expect(OPENER_CLOSE).toBe(V.constants.OPENER_CLOSE));

  it("OPENED alone: OPEN, opener = topic3", () => {
    const r = obligationsFromV3Logs([opened()], { emitter: EMITTER });
    expect(r.ok && r.obligations.get(ref)).toMatchObject({ status: "OPEN", opener: OPENER, subject: SUBJ, closed: null });
  });

  it("REPAY never closes, even when repayments reach the opened amount", () => {
    const r = obligationsFromV3Logs([opened(), log({ kind: KIND_REPAY, obligationRef: ref, writer: OTHER, amount: 300_000_000n }), log({ kind: KIND_REPAY, obligationRef: ref, amount: 200_000_000n })], { emitter: EMITTER });
    expect(r.ok).toBe(true);
    const o = r.ok ? r.obligations.get(ref)! : null;
    expect(o!.status).toBe("OPEN");
    expect(o!.repayments.map((x) => x.amount)).toEqual([300_000_000n, 200_000_000n]);
  });

  it("a linked CLOSE by the opener closes; the OPENER_CLOSE marker is read as 'no consent used', nothing more", () => {
    for (const writerAuth of [OPENER_CLOSE, keccak256("0x1234")]) {
      const r = obligationsFromV3Logs([opened(), log({ kind: KIND_OBLIGATION_CLOSED, obligationRef: ref, writerAuth, seq: 4n })], { emitter: EMITTER });
      const o = r.ok ? r.obligations.get(ref)! : null;
      expect(o!.status).toBe("CLOSED");
      expect(o!.closed).toMatchObject({ seq: 4n, writer: OPENER, openerCloseMarker: writerAuth === OPENER_CLOSE });
    }
  });

  it("a ref-0 CLOSE or REPAY is an unlinked statement: it closes nothing", () => {
    const r = obligationsFromV3Logs([opened(), log({ kind: KIND_OBLIGATION_CLOSED }), log({ kind: KIND_REPAY, writer: OTHER, amount: 7n })], { emitter: EMITTER });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.obligations.get(ref)!.status).toBe("OPEN");
    expect(r.unlinked.map((u) => u.kind)).toEqual(["OBLIGATION_CLOSED", "REPAY"]);
  });

  it("orders by (block, logIndex), not by input order or seq", () => {
    const close = log({ kind: KIND_OBLIGATION_CLOSED, obligationRef: ref, blockNumber: 101n, logIndex: 0 });
    const repay = log({ kind: KIND_REPAY, obligationRef: ref, blockNumber: 100n, logIndex: 50 });
    const r = obligationsFromV3Logs([close, repay, opened()], { emitter: EMITTER });
    expect(r.ok && r.obligations.get(ref)!.status).toBe("CLOSED");
    expect(r.ok && r.obligations.get(ref)!.repayments).toHaveLength(1);
  });

  it("other kinds and AuthorityEpochAdvanced-adjacent history never close (C7.6)", () => {
    const r = obligationsFromV3Logs([opened(), log({ kind: kindId("ACTION_STATEMENT") }), log({ kind: kindId("KEY_SET_CHANGED") })], { emitter: EMITTER });
    expect(r.ok && r.obligations.get(ref)!.status).toBe("OPEN");
  });

  it.each([
    ["a linked CLOSE not by the opener", () => [opened(), log({ kind: KIND_OBLIGATION_CLOSED, obligationRef: ref, writer: OTHER })], /not the opener/],
    ["a second linked CLOSE", () => [opened(), log({ kind: KIND_OBLIGATION_CLOSED, obligationRef: ref }), log({ kind: KIND_OBLIGATION_CLOSED, obligationRef: ref })], /after the obligation closed/],
    ["a linked REPAY after the close", () => [opened(), log({ kind: KIND_OBLIGATION_CLOSED, obligationRef: ref }), log({ kind: KIND_REPAY, obligationRef: ref })], /after the obligation closed/],
    ["a link to a ref never opened", () => [log({ kind: KIND_REPAY, obligationRef: keccak256("0xdead") })], /never opened/],
    ["a link about another subject", () => [opened(), log({ kind: KIND_OBLIGATION_CLOSED, obligationRef: ref, subject: OTHER })], /different subject/],
    ["an OPENED ref that does not recompute", () => [log({ kind: KIND_OBLIGATION_OPENED, obligationRef: keccak256("0xbeef"), seq })], /does not recompute/],
  ])("refuses to render: %s", (_n, logs, why) => {
    const r = obligationsFromV3Logs((logs as () => V3EntryLog[])(), { emitter: EMITTER });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.refused).toMatch(why as RegExp);
  });
});

describe("C8 / R5 authority epoch", () => {
  it("a key or set subject's epoch is its SignerSetChanged count", () => {
    expect(authorityEpochFromLogs({ form: "key-or-set", signerSetChanges: 0 })).toBe(0n);
    expect(authorityEpochFromLogs({ form: "key-or-set", signerSetChanges: 3 })).toBe(3n);
  });
  it("an address subject's epoch is the last AuthorityEpochAdvanced, by (block, logIndex); 0 if none", () => {
    expect(authorityEpochFromLogs({ form: "address", epochAdvances: [] })).toBe(0n);
    expect(
      authorityEpochFromLogs({
        form: "address",
        epochAdvances: [
          { blockNumber: 9n, logIndex: 3, epoch: 2n },
          { blockNumber: 9n, logIndex: 1, epoch: 1n },
        ],
      }),
    ).toBe(2n);
  });
  it("epoch-bound types are exactly the four; SignedEntry and SetChange are nonce-bound", () => {
    expect([...EPOCH_BOUND_TYPES].sort()).toEqual(["ConsentV3", "ConsentedEntry", "OpenerClose", "RevokeConsent"]);
    expect(EPOCH_BOUND_TYPES).not.toContain("SignedEntry" as never);
  });
  it("its display meaning is an authority event, not a revocation or a record entry", () => {
    expect(AUTHORITY_EPOCH_ADVANCED_MEANING).toMatch(/no longer work/);
    expect(AUTHORITY_EPOCH_ADVANCED_MEANING).toMatch(/Nothing on the record changed/);
    expect(AUTHORITY_EPOCH_ADVANCED_MEANING).not.toMatch(/revoked/i);
  });
});
