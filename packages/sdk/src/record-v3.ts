// NablaRecordV3 client builders (nablaz-protocol docs/architecture/record-v3.md §7 "Client handoff (S249, for SE)",
// C1–C9, at #381 head 94ff2c87). Pure: no I/O. Every builder returns EIP-712 typed data that viem's `signTypedData` /
// `hashTypedData` take as is, and the counters it binds are explicit, named arguments the caller must read from the
// record immediately before signing (C9.2). The vector test (test/unit/record-v3.test.ts) reproduces every digest of
// the contract-generated vector file; the contract wins on any conflict, and that test fails if the two drift.
//
// Which counter binds which type (C3), and the trap this module's argument names exist to prevent (C9.3):
//   SignedEntry    : subject's signerNonce          SetChange    : subject's signerNonce
//   ConsentV3      : SUBJECT's authorityEpoch       RevokeConsent: SUBJECT's authorityEpoch
//   ConsentedEntry : subject's seq + WRITER's epoch OpenerClose  : subject's seq + OPENER's epoch
//
// viem trap (C4), measured on 2.21.0 by PE: a bigint chainId in the domain is dropped silently. On this sdk's pinned
// viem (2.57.4) a bigint reproduces the vectors too (measured S249, pinned in the test). recordV3Domain emits a JS
// number anyway, so the trap cannot reach a builder's output if a viem change brings it back.

import {
  concat,
  encodeFunctionData,
  hashTypedData,
  keccak256,
  parseAbi,
  stringToHex,
  type Address,
  type Hex,
  type TypedDataDomain,
} from "viem";

export const RECORD_V3_NAME = "NablaRecord";
export const RECORD_V3_VERSION = "3";

/** C1. The V3 record's EIP-712 domain. chainId is always emitted as a JS number (C4). */
export function recordV3Domain(chainId: number | bigint, verifyingContract: Address): TypedDataDomain & { chainId: number } {
  const id = typeof chainId === "bigint" ? Number(chainId) : chainId;
  if (!Number.isSafeInteger(id) || id <= 0 || BigInt(id) !== BigInt(chainId)) throw new Error(`recordV3Domain: bad chainId ${chainId}`);
  return { name: RECORD_V3_NAME, version: RECORD_V3_VERSION, chainId: id, verifyingContract };
}

const ENTRY_V3_FIELDS = [
  { name: "subject", type: "bytes32" },
  { name: "kind", type: "bytes32" },
  { name: "writerAuth", type: "bytes32" },
  { name: "counterparty", type: "bytes32" },
  { name: "counterpartyAuth", type: "bytes32" },
  { name: "policyHash", type: "bytes32" },
  { name: "policyVersion", type: "uint32" },
  { name: "asset", type: "address" },
  { name: "amount", type: "uint256" },
  { name: "amountCommitment", type: "bytes32" },
  { name: "obligationRef", type: "bytes32" },
  { name: "source", type: "bytes32" },
  { name: "occurredAt", type: "uint64" },
  { name: "digestAlg", type: "int32" },
  { name: "evidenceDigest", type: "bytes32" },
  { name: "citesRecord", type: "address" },
  { name: "citesSubject", type: "bytes32" },
  { name: "citesSeq", type: "uint64" },
] as const;

/** C2. The seven types, as viem typed-data `types`. */
export const RECORD_V3_TYPES = {
  EntryV3: ENTRY_V3_FIELDS,
  SignedEntry: [
    { name: "entry", type: "EntryV3" },
    { name: "nonce", type: "uint64" },
  ],
  SetChange: [
    { name: "subject", type: "bytes32" },
    { name: "newSetHash", type: "bytes32" },
    { name: "nonce", type: "uint64" },
  ],
  ConsentV3: [
    { name: "subject", type: "bytes32" },
    { name: "writer", type: "bytes32" },
    { name: "kinds", type: "bytes32[]" },
    { name: "counterparty", type: "bytes32" },
    { name: "scope", type: "bytes32" },
    { name: "validAfter", type: "uint64" },
    { name: "validUntil", type: "uint64" },
    { name: "maxEntries", type: "uint64" },
    { name: "consentId", type: "bytes32" },
    { name: "authorityEpoch", type: "uint64" },
  ],
  ConsentedEntry: [
    { name: "entry", type: "EntryV3" },
    { name: "seq", type: "uint64" },
    { name: "consentId", type: "bytes32" },
    { name: "writerEpoch", type: "uint64" },
  ],
  RevokeConsent: [
    { name: "subject", type: "bytes32" },
    { name: "consentId", type: "bytes32" },
    { name: "authorityEpoch", type: "uint64" },
  ],
  OpenerClose: [
    { name: "entry", type: "EntryV3" },
    { name: "seq", type: "uint64" },
    { name: "openerEpoch", type: "uint64" },
  ],
} as const;

export type RecordV3PrimaryType = Exclude<keyof typeof RECORD_V3_TYPES, "EntryV3">;

/** EIP-712 encodeType for one of the seven types: the primary type, then its referenced types sorted by name. */
export function recordV3EncodeType(primary: keyof typeof RECORD_V3_TYPES): string {
  const one = (t: keyof typeof RECORD_V3_TYPES) => `${t}(${RECORD_V3_TYPES[t].map((f) => `${f.type} ${f.name}`).join(",")})`;
  const deps = RECORD_V3_TYPES[primary].some((f) => f.type === "EntryV3") ? ["EntryV3" as const] : [];
  return one(primary) + deps.map(one).join("");
}

/** The `*_TYPEHASH` of a type: keccak256 of its encodeType. */
export const recordV3Typehash = (t: keyof typeof RECORD_V3_TYPES): Hex => keccak256(stringToHex(recordV3EncodeType(t)));

/** EntryV3 as signed (C2, C4). Integers are bigint; ids are bytes32 (an address id is left-padded). */
export type EntryV3 = {
  subject: Hex;
  kind: Hex;
  writerAuth: Hex;
  counterparty: Hex;
  counterpartyAuth: Hex;
  policyHash: Hex;
  policyVersion: number;
  asset: Address;
  amount: bigint;
  amountCommitment: Hex;
  obligationRef: Hex;
  source: Hex;
  occurredAt: bigint;
  digestAlg: number;
  evidenceDigest: Hex;
  citesRecord: Address;
  citesSubject: Hex;
  citesSeq: bigint;
};

export type ConsentV3 = {
  subject: Hex;
  writer: Hex;
  kinds: readonly Hex[];
  counterparty: Hex;
  scope: Hex;
  validAfter: bigint;
  validUntil: bigint;
  maxEntries: bigint;
  consentId: Hex;
};

const ZERO32: Hex = `0x${"0".repeat(64)}`;
const ZERO_ADDRESS: Address = "0x0000000000000000000000000000000000000000";
const U64_MAX = (1n << 64n) - 1n;

function u64(name: string, v: bigint): bigint {
  if (typeof v !== "bigint" || v < 0n || v > U64_MAX) throw new Error(`${name} must be a uint64 bigint, got ${String(v)}`);
  return v;
}

/**
 * C4's refusals, checked before anything is signed: amountCommitment and source are refused non-zero by the record;
 * digestAlg and evidenceDigest are both zero or both non-zero; with citesRecord = 0, citesSubject and citesSeq are 0.
 * A digest for an entry the record would refuse is never built.
 */
export function assertEntryV3(e: EntryV3): EntryV3 {
  const z = (h: Hex) => /^0x0*$/i.test(h);
  if (!z(e.amountCommitment)) throw new Error("EntryV3: amountCommitment must be 0 (the record refuses it)");
  if (!z(e.source)) throw new Error("EntryV3: source must be 0 (the record refuses it)");
  if ((e.digestAlg === 0) !== z(e.evidenceDigest)) throw new Error("EntryV3: digestAlg and evidenceDigest must be both 0 or both non-zero");
  if (z(e.citesRecord) && (!z(e.citesSubject) || e.citesSeq !== 0n)) throw new Error("EntryV3: without citesRecord, citesSubject and citesSeq must be 0");
  if (!Number.isInteger(e.digestAlg) || e.digestAlg < -(2 ** 31) || e.digestAlg >= 2 ** 31) throw new Error("EntryV3: digestAlg must be an int32");
  return e;
}

type Built<P extends RecordV3PrimaryType, M> = {
  domain: TypedDataDomain & { chainId: number };
  types: typeof RECORD_V3_TYPES;
  primaryType: P;
  message: M;
};

/** A builder's typed data as a digest: 0x1901 ‖ domainSeparator ‖ structHash (what the record's digest views return). */
export function recordV3Digest(td: Built<RecordV3PrimaryType, Record<string, unknown>>): Hex {
  return hashTypedData(td as Parameters<typeof hashTypedData>[0]);
}

type Where = { chainId: number | bigint; record: Address };

/** SignedEntry: the subject's own entry. `signerNonce` = signerNonce(subject), never seq, never the epoch (C9.4). */
export function buildSignedEntry(w: Where, entry: EntryV3, c: { signerNonce: bigint }): Built<"SignedEntry", { entry: EntryV3; nonce: bigint }> {
  return { domain: recordV3Domain(w.chainId, w.record), types: RECORD_V3_TYPES, primaryType: "SignedEntry", message: { entry: assertEntryV3(entry), nonce: u64("signerNonce", c.signerNonce) } };
}

/** SetChange: signed by the subject's CURRENT set. `signerNonce` = signerNonce(subject) (C9.4). */
export function buildSetChange(w: Where, subject: Hex, newSetHash: Hex, c: { signerNonce: bigint }): Built<"SetChange", { subject: Hex; newSetHash: Hex; nonce: bigint }> {
  return { domain: recordV3Domain(w.chainId, w.record), types: RECORD_V3_TYPES, primaryType: "SetChange", message: { subject, newSetHash, nonce: u64("signerNonce", c.signerNonce) } };
}

/** ConsentV3: signed by the subject. `subjectEpoch` = authorityEpoch(consent.subject) (C3, C9.3). Sign only to submit (C9.1). */
export function buildConsentV3(w: Where, consent: ConsentV3, c: { subjectEpoch: bigint }): Built<"ConsentV3", ConsentV3 & { authorityEpoch: bigint }> {
  return {
    domain: recordV3Domain(w.chainId, w.record),
    types: RECORD_V3_TYPES,
    primaryType: "ConsentV3",
    message: { ...consent, kinds: [...consent.kinds], validAfter: u64("validAfter", consent.validAfter), validUntil: u64("validUntil", consent.validUntil), maxEntries: u64("maxEntries", consent.maxEntries), authorityEpoch: u64("subjectEpoch", c.subjectEpoch) },
  };
}

/** RevokeConsent: signed by the subject. `subjectEpoch` = authorityEpoch(subject), never the writer's (C9.3). */
export function buildRevokeConsent(w: Where, subject: Hex, consentId: Hex, c: { subjectEpoch: bigint }): Built<"RevokeConsent", { subject: Hex; consentId: Hex; authorityEpoch: bigint }> {
  return { domain: recordV3Domain(w.chainId, w.record), types: RECORD_V3_TYPES, primaryType: "RevokeConsent", message: { subject, consentId, authorityEpoch: u64("subjectEpoch", c.subjectEpoch) } };
}

/**
 * ConsentedEntry: signed by the consent's WRITER. `seq` = seq(entry.subject); `writerEpoch` =
 * authorityEpoch(consentOf(subject, consentId).writer), the WRITER's, never the subject's (C9.3). Any write about the
 * subject landing first stales it: on BELOW_THRESHOLD, re-read and re-sign (C9.5). Pass writerAuth = 0 (C4).
 */
export function buildConsentedEntry(w: Where, entry: EntryV3, consentId: Hex, c: { seq: bigint; writerEpoch: bigint }): Built<"ConsentedEntry", { entry: EntryV3; seq: bigint; consentId: Hex; writerEpoch: bigint }> {
  return { domain: recordV3Domain(w.chainId, w.record), types: RECORD_V3_TYPES, primaryType: "ConsentedEntry", message: { entry: assertEntryV3(entry), seq: u64("seq", c.seq), consentId, writerEpoch: u64("writerEpoch", c.writerEpoch) } };
}

/**
 * OpenerClose, for closeObligationSigned: signed by the obligation's OPENER. `seq` = seq(entry.subject); `openerEpoch`
 * = authorityEpoch(obligationOpener(entry.obligationRef)), the OPENER's, never the subject's (C9.3). Stales like
 * ConsentedEntry (C9.5); an address opener can use closeObligation (no signature) instead. Pass writerAuth = 0: the
 * record emits OPENER_CLOSE there (C4).
 */
export function buildOpenerClose(w: Where, entry: EntryV3, c: { seq: bigint; openerEpoch: bigint }): Built<"OpenerClose", { entry: EntryV3; seq: bigint; openerEpoch: bigint }> {
  if (/^0x0*$/i.test(entry.obligationRef)) throw new Error("OpenerClose: obligationRef must name the obligation (a ref-0 close is an unlinked statement, not a close)");
  return { domain: recordV3Domain(w.chainId, w.record), types: RECORD_V3_TYPES, primaryType: "OpenerClose", message: { entry: assertEntryV3(entry), seq: u64("seq", c.seq), openerEpoch: u64("openerEpoch", c.openerEpoch) } };
}

export const RecordV3ClientAbi = parseAbi(["function advanceEpoch()"]);

/**
 * advanceEpoch(): a plain transaction from an address subject, no signature (R10, C8). Offer it in the same act as a
 * Safe owner change, a 1271 owner change or a 7702 delegate change (C9.6). It kills every unsubmitted epoch-bound
 * signature the address gave; it changes nothing on the record.
 */
export function buildAdvanceEpoch(record: Address): { to: Address; data: Hex } {
  return { to: record, data: encodeFunctionData({ abi: RecordV3ClientAbi, functionName: "advanceEpoch" }) };
}

/** The bytes32 id of an address (C4): left-padded, lower-case. */
export const addressId = (a: Address): Hex => `0x${"0".repeat(24)}${a.slice(2).toLowerCase()}` as Hex;

/** A kind's id: keccak256 of its name (C4). */
export const kindId = (name: string): Hex => keccak256(stringToHex(name));

/** ConsentV3.kinds as EIP-712 hashes it: keccak256 of the concatenated words, in the order given (C4). */
export const kindsHash = (kinds: readonly Hex[]): Hex => keccak256(kinds.length ? concat([...kinds]) : "0x");

export { ZERO32 as RECORD_V3_ZERO32, ZERO_ADDRESS as RECORD_V3_ZERO_ADDRESS };
