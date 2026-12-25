// NablaRecordV3, the second emitter (nablaz-protocol docs/architecture/record-v3.md §7 R1–R10). Its ABI and the pure
// rules the reader applies to it. No I/O. Written at b459c309; reconciled S250 with proto b537f8b (#381 review fixes,
// #385 initialize lock and RESERVED_CONSENT_ID) and with the sdk's V3 client rules (#66): every event the reader
// decodes is byte-identical at b537f8b (test/unit/record-v3.test.ts checks each topic0 against the compiled ABI), plus
// AuthorityEpochAdvanced (#381). OPENER_CLOSE and the authority-epoch rule come from @nablaz/sdk/record-v3-rules, one
// implementation for client and reader.
//
// Ids. A V3 subject (and writer, counterparty, cited subject) is bytes32 in one of three forms (§2):
// - an address: bytes32(uint256(uint160(addr))), top 96 bits zero; byte-identical to V2's topic1 for the address;
// - an ERC-7913 key: keccak256(verifier ‖ key), the key's bytes as its verifier takes them (64 bytes qx ‖ qy for
//   P-256 WebAuthn);
// - a signer set: keccak256(abi.encode(SET_DOMAIN, threshold, members)), at least 2 members.
// The reader stores an address-form id as the 20-byte address, so V2 and V3 rows about one address join on the
// existing (chain_id, subject) key, and stores a key or set id as the 32-byte id.

import { concat, encodeAbiParameters, keccak256, parseAbi, size, slice, stringToHex, type Hex } from "viem";
import { OPENER_CLOSE } from "@nablaz/sdk/record-v3-rules";
import { kindName, v3CounterpartyIsAddressKind } from "./derive";

export { AUTHORITY_EPOCH_ADVANCED_MEANING, authorityEpochFromLogs, OPENER_CLOSE } from "@nablaz/sdk/record-v3-rules";

/**
 * R9 (S249 second pass, S250): the writerAuth the dedicated close functions emit. Since S250 no consent can carry this
 * id (RESERVED_CONSENT_ID), so the marker is not reachable through a consent; a direct writer may still choose it.
 * Shown as what it is, never as evidence of the path an entry took.
 */
export const OPENER_CLOSE_NOTE =
  "writerAuth is OPENER_CLOSE: the marker the record's own close functions emit (no consent used; no consent can carry this id). A direct writer may also choose it, so it is not evidence of the path";

/** True when a V3 row's writerAuth is the OPENER_CLOSE marker. */
export const isOpenerCloseMarker = (writerAuth: Hex): boolean => writerAuth.toLowerCase() === OPENER_CLOSE.toLowerCase();

export const NablaRecordV3Abi = parseAbi([
  "event RecordEntryV3(bytes32 indexed subject, bytes32 indexed kind, bytes32 indexed writer, bytes32 writerAuth, bytes32 counterparty, bytes32 counterpartyAuth, bytes32 policyHash, uint32 policyVersion, address asset, uint256 amount, bytes32 amountCommitment, bytes32 obligationRef, bytes32 source, uint64 occurredAt, int32 digestAlg, bytes32 evidenceDigest, address citesRecord, bytes32 citesSubject, uint64 citesSeq, uint64 time, uint64 seq)",
  "event SubjectGenesis(bytes32 indexed subject, uint64 threshold, bytes[] members)",
  "event SignerSetChanged(bytes32 indexed subject, uint64 indexed seq, uint64 threshold, bytes[] members)",
  "event AuthorityEpochAdvanced(bytes32 indexed subject, uint64 epoch)",
  "event VerifierAdded(address indexed verifier, bytes32 indexed keyType, uint16 keyLength, bytes32 codehash)",
  // S251 A2 (#69 ruling 5): a verifier's timelocked proposal and its cancellation (NablaRecordV3 at b537f8b).
  "event VerifierProposed(address indexed verifier, bytes32 indexed keyType, uint16 keyLength, bytes32 codehash, uint64 eta)",
  "event VerifierCancelled(address indexed verifier, bytes32 indexed keyType)",
  "event ConsentRegistered(bytes32 indexed subject, bytes32 indexed consentId, bytes32 indexed writer, bytes32[] kinds, bytes32 counterparty, bytes32 scope, uint64 validAfter, uint64 validUntil, uint64 maxEntries)",
  "event ConsentRevoked(bytes32 indexed subject, bytes32 indexed consentId, bytes32 indexed writer, uint64 used)",
]);

/** topic0 of RecordEntryV3: the string NablaRecordV3.sol hashes (RECORD_ENTRY_V3_TOPIC), not a derived one. */
export const RECORD_ENTRY_V3_TOPIC = keccak256(
  stringToHex(
    "RecordEntryV3(bytes32,bytes32,bytes32,bytes32,bytes32,bytes32,bytes32,uint32,address,uint256,bytes32,bytes32,bytes32,uint64,int32,bytes32,address,bytes32,uint64,uint64,uint64)",
  ),
);

/** NablaRecordV3.SET_DOMAIN. */
export const SET_DOMAIN = keccak256(stringToHex("NablaZ.RecordV3.SignerSet"));

/** keyType of the one verifier the deploy lists (§3): OZ v5.6.1 ERC7913WebAuthnVerifier, key length 64. */
export const P256_WEBAUTHN_KEY_TYPE = keccak256(stringToHex("P-256/WebAuthn"));

/** Rule 5: an address id has its top 96 bits zero. */
export function isAddressId(id: Hex): boolean {
  return size(id) === 32 && /^0x0{24}/i.test(id);
}

/** The reader's form of a bytes32 id: the 20-byte address for an address id, else the 32-byte id; lowercase. */
export function idRef(id: Hex): Hex {
  const v = id.toLowerCase() as Hex;
  return isAddressId(v) ? (`0x${v.slice(26)}` as Hex) : v;
}

/** A path or query value as an id: a 20-byte address, or a 32-byte id (normalised by idRef). Null if neither. */
export function parseSubject(raw: string): Hex | null {
  if (/^0x[0-9a-fA-F]{40}$/.test(raw)) return raw.toLowerCase() as Hex;
  if (/^0x[0-9a-fA-F]{64}$/.test(raw)) return idRef(raw as Hex);
  return null;
}

/**
 * GET /read/:chainId/:subject's path value (S248 CTO ruling 1 on #65): a 20-byte address, or its 32-byte padded form
 * (topic1 as V2 and V3 emit it), both normalised to the one stored row key (the lowercase address); or a 32-byte key
 * or set id. Null for anything else (the route answers 400).
 */
export function subjectParam(raw: string): { form: "address"; address: Hex } | { form: "key-or-set"; id: Hex } | null {
  const ref = parseSubject(raw);
  if (ref === null) return null;
  return size(ref) === 20 ? { form: "address", address: ref } : { form: "key-or-set", id: ref };
}

/** "address" | "key-or-set" for a stored id (idRef form). The two non-address forms share one hash shape. */
export const formOf = (ref: Hex): "address" | "key-or-set" => (size(ref) === 20 ? "address" : "key-or-set");

/** The 32-byte form of a stored id: what topic1 carries for it. */
export function topicOf(ref: Hex): Hex {
  return size(ref) === 20 ? (`0x${"0".repeat(24)}${ref.slice(2).toLowerCase()}` as Hex) : (ref.toLowerCase() as Hex);
}

/**
 * subjectOf(signer) (NablaRecordV3.sol): an address names itself (left-padded); a non-address signer `verifier ‖ key`
 * names keccak256(verifier ‖ key), the id OZ SignatureChecker uses. Unchanged at b537f8b.
 */
export function signerId(member: Hex): Hex {
  if (size(member) === 20) return topicOf(member);
  return keccak256(member);
}

/** setHash(threshold, members): a set subject's id and the value `authority` stores. */
export function setHash(threshold: bigint, members: readonly Hex[]): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint64" }, { type: "bytes[]" }], [SET_DOMAIN, threshold, [...members]]));
}

/**
 * The id a SubjectGenesis preimage names (§2, _authorize): one member at threshold 1 is a key subject, its signer id;
 * anything else is a set subject, its set hash. R5: a subject whose recomputed id differs is not displayed.
 */
export function genesisId(threshold: bigint, members: readonly Hex[]): Hex {
  return members.length === 1 && threshold === 1n ? signerId(members[0]!) : setHash(threshold, members);
}

/**
 * The web sign-in's passkey id for a key member, keccak256(0x04 ‖ qx ‖ qy), when the member is a 64-byte key
 * (`verifier ‖ qx ‖ qy`, 84 bytes); else null. Only meaningful when the member's verifier is the P-256 WebAuthn one:
 * the caller checks that against the listed verifiers.
 */
export function webPublicKeyId(member: Hex): Hex | null {
  if (size(member) !== 84) return null;
  return keccak256(concat(["0x04", slice(member, 20)]));
}

/** The verifier address of a key member, or null for an address member. */
export function verifierOf(member: Hex): Hex | null {
  return size(member) > 20 ? (slice(member, 0, 20).toLowerCase() as Hex) : null;
}

/** R1: the fields V3 adds, null (not zero) on a v1 or V2 entry. */
export type EvidenceFields = {
  occurredAt: bigint | null;
  digestAlg: number | null;
  evidenceDigest: Hex | null;
  citesRecord: Hex | null;
  citesSubject: Hex | null;
  citesSeq: bigint | null;
};

export const NO_V3_FIELDS: EvidenceFields = { occurredAt: null, digestAlg: null, evidenceDigest: null, citesRecord: null, citesSubject: null, citesSeq: null };

/**
 * G18 (S261): a V3 counterparty in the reader's form. Whole (32 bytes, lowercase) unless the kind makes it an address
 * (src/derive.ts v3CounterpartyIsAddressKind), and then the 20-byte address only when its top 96 bits are zero. A
 * non-zero high part is never cut.
 */
export function counterpartyRef(kind: Hex, counterparty: Hex): Hex {
  return v3CounterpartyIsAddressKind(kindName(kind, { v3: true })) ? idRef(counterparty) : (counterparty.toLowerCase() as Hex);
}

/** A decoded RecordEntryV3's ids in the reader's form, plus its evidence fields: what record_entries stores for it. */
export function v3Entry<A extends { subject: Hex; kind: Hex; writer: Hex; counterparty: Hex; occurredAt: bigint; digestAlg: number; evidenceDigest: Hex; citesRecord: Hex; citesSubject: Hex; citesSeq: bigint }>(a: A) {
  return { ...a, subject: idRef(a.subject), writer: idRef(a.writer), counterparty: counterpartyRef(a.kind, a.counterparty), ...evidenceFieldsOf(a) };
}

/** The stored evidence fields of a decoded RecordEntryV3. A zero cite emitter is "no cite" (BAD_CITE refuses the rest). */
export function evidenceFieldsOf(a: { occurredAt: bigint; digestAlg: number; evidenceDigest: Hex; citesRecord: Hex; citesSubject: Hex; citesSeq: bigint }): EvidenceFields {
  const cites = !/^0x0{40}$/i.test(a.citesRecord);
  return {
    occurredAt: a.occurredAt,
    digestAlg: a.digestAlg,
    evidenceDigest: a.evidenceDigest.toLowerCase() as Hex,
    citesRecord: cites ? (a.citesRecord.toLowerCase() as Hex) : null,
    citesSubject: cites ? idRef(a.citesSubject) : null,
    citesSeq: cites ? a.citesSeq : null,
  };
}
